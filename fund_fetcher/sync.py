"""同步调度：全量 / 增量、并发抓取、错误隔离、状态汇总。"""

from __future__ import annotations

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Callable, Sequence

from .config import AppConfig, ConfigError
from .http import HttpClient
from .models import NavPoint
from .sources import Source, create_source, resolve_source_names
from .storage import SourceStore
from .utils import add_days, expected_latest_trading_date, now_iso

log = logging.getLogger(__name__)

MODES = ("full", "incremental")


@dataclass(slots=True)
class SyncResult:
    source: str
    code: str
    mode: str
    status: str  # ok | failed
    fetched: int = 0
    inserted: int = 0
    updated: int = 0
    pages: int = 0
    latest_date: str | None = None
    note: str | None = None
    error: str | None = None
    elapsed: float = 0.0


@dataclass(slots=True)
class InfoResult:
    source: str
    code: str
    status: str
    name: str | None = None
    error: str | None = None


# --------------------------------------------------------------------- window
def validate_window(since: str | None, until: str | None) -> None:
    parsed: dict[str, date] = {}
    for label, value in (("since", since), ("until", until)):
        if value is None:
            continue
        try:
            parsed[label] = date.fromisoformat(value)
        except ValueError as exc:
            raise ConfigError(f"--{label} 需要 YYYY-MM-DD 格式，收到 {value!r}") from exc
    if len(parsed) == 2 and parsed["since"] > parsed["until"]:
        raise ConfigError("--since 不能晚于 --until")


def compute_boundary(
    mode: str,
    latest_local: str | None,
    overlap_days: int,
    since: str | None,
) -> str | None:
    """计算本次拉取的"终点"（最早需要覆盖到哪一天）。

    - 全量或本地无数据：使用用户给的 ``since``（可为 None 表示拉到底）；
    - 增量：默认回退 ``overlap_days`` 天，吸收分红/拆分导致的历史净值修正；
    - 用户显式给了 ``since`` 时以用户为准。
    """
    if mode not in MODES:
        raise ConfigError(f"未知模式：{mode}")
    if mode == "full" or not latest_local:
        return since
    if since:
        return since
    if overlap_days > 0:
        return add_days(latest_local, -overlap_days)
    return latest_local


def make_stop_when(boundary: str | None) -> Callable[[Sequence[NavPoint]], bool] | None:
    """构造翻页终止判断：某页已覆盖到 boundary 就不再往前翻。"""
    if boundary is None:
        return None

    def stop_when(points: Sequence[NavPoint]) -> bool:
        return any(point.date <= boundary for point in points)

    return stop_when


def pending_note(latest: str | None, now: datetime | None = None) -> str | None:
    """当日净值未发布只做提示，不算失败。"""
    if not latest:
        return None
    expected = expected_latest_trading_date(now).isoformat()
    if latest < expected:
        return f"预期最新交易日 {expected} 尚未更新（本地最新 {latest}）"
    return None


# ---------------------------------------------------------------------- runners
def sync_one(
    cfg: AppConfig,
    source: Source,
    store: SourceStore,
    code: str,
    mode: str,
    since: str | None,
    until: str | None,
    fill_info: bool = True,
) -> SyncResult:
    started_at = now_iso()
    started = time.monotonic()
    latest_local = store.latest_date(code)
    boundary = compute_boundary(mode, latest_local, cfg.incremental.overlap_days, since)
    stop_when = make_stop_when(boundary)

    fetched = inserted = updated = pages = 0
    try:
        for page in source.iter_nav(
            code, since=boundary, until=until, stop_when=stop_when
        ):
            pages += 1
            fetched += len(page)
            if boundary is not None:
                # 只写入 boundary 之后的数据，避免整页重复覆盖
                page = [point for point in page if point.date >= boundary]
            ins, upd = store.upsert_nav(page)
            inserted += ins
            updated += upd
            if pages >= cfg.incremental.max_pages:
                log.warning(
                    "[%s] %s 达到 max_pages=%d 上限，已停止翻页（数据可能不完整）",
                    source.name,
                    code,
                    cfg.incremental.max_pages,
                )
                break

        if pages == 0:
            raise RuntimeError("接口未返回任何净值数据（基金代码可能不存在或已清盘）")

        if fill_info and store.get_fund(code) is None:
            # 只在新基金第一次同步时补一次基础信息，失败不影响净值结果
            try:
                store.upsert_fund(source.fetch_info(code))
                log.info("[%s] %s 已自动补充基础信息", source.name, code)
            except Exception as exc:  # noqa: BLE001
                log.debug("[%s] %s 自动补基础信息失败：%s", source.name, code, exc)

        if not source.supports_change_pct:
            filled = store.fill_missing_change_pct(code)
            if filled:
                log.debug("[%s] %s 补算日增长率 %d 条", source.name, code, filled)

        latest_after = store.latest_date(code)
        note = pending_note(latest_after)
        store.set_state(
            code,
            latest_date=latest_after,
            mode=mode,
            status="ok",
            row_count=store.nav_count(code),
            error=None,
            note=note,
        )
        store.log_run(
            code=code,
            mode=mode,
            started_at=started_at,
            fetched=fetched,
            inserted=inserted,
            updated=updated,
            status="ok",
            message=note,
        )
        return SyncResult(
            source=source.name,
            code=code,
            mode=mode,
            status="ok",
            fetched=fetched,
            inserted=inserted,
            updated=updated,
            pages=pages,
            latest_date=latest_after,
            note=note,
            elapsed=time.monotonic() - started,
        )
    except Exception as exc:  # noqa: BLE001 - 单任务失败不能拖垮整体
        message = str(exc)
        log.error("[%s] %s 同步失败：%s", source.name, code, message)
        try:
            store.set_state(
                code,
                latest_date=store.latest_date(code),
                mode=mode,
                status="failed",
                row_count=store.nav_count(code),
                error=message,
                note=None,
            )
            store.log_run(
                code=code,
                mode=mode,
                started_at=started_at,
                fetched=fetched,
                inserted=inserted,
                updated=updated,
                status="failed",
                message=message,
            )
        except Exception:  # pragma: no cover - 状态写入失败时仅记录日志
            log.exception("[%s] %s 写入状态失败", source.name, code)
        return SyncResult(
            source=source.name,
            code=code,
            mode=mode,
            status="failed",
            fetched=fetched,
            inserted=inserted,
            updated=updated,
            pages=pages,
            latest_date=latest_local,
            error=message,
            elapsed=time.monotonic() - started,
        )


def _open_stores(cfg: AppConfig, names: Sequence[str], data_dir: Path | None = None):
    base = Path(data_dir) if data_dir else Path(cfg.data_dir)
    stores: dict[str, SourceStore] = {}
    clients: dict[str, HttpClient] = {}
    for name in names:
        stores[name] = SourceStore(base / f"{name}.db", name)
        clients[name] = HttpClient(cfg.http)
    return stores, clients


def _close(clients: dict[str, HttpClient], stores: dict[str, SourceStore]) -> None:
    for client in clients.values():
        client.close()
    for store in stores.values():
        store.close()


def run_sync(
    cfg: AppConfig,
    codes: Sequence[str],
    source_names: Sequence[str],
    mode: str = "incremental",
    since: str | None = None,
    until: str | None = None,
    *,
    workers: int | None = None,
    dry_run: bool = False,
    fill_info: bool = True,
    on_start: Callable[[str, str], None] | None = None,
    on_result: Callable[[SyncResult], None] | None = None,
    should_cancel: Callable[[], bool] | None = None,
) -> list[SyncResult]:
    if mode not in MODES:
        raise ConfigError(f"未知模式：{mode}")
    validate_window(since, until)
    names = resolve_source_names(list(source_names))
    if not names:
        raise ConfigError("没有可用的数据源")
    if not codes:
        raise ConfigError("没有指定任何基金代码")

    if dry_run:
        for name in names:
            for code in codes:
                latest = _peek_latest(cfg, name, code)
                boundary = compute_boundary(
                    mode, latest, cfg.incremental.overlap_days, since
                )
                log.info(
                    "[dry-run] %s / %s：mode=%s, since=%s, until=%s, 本地最新=%s",
                    name,
                    code,
                    mode,
                    boundary or "-",
                    until or "-",
                    latest or "-",
                )
        return []

    stores, clients = _open_stores(cfg, names)
    tasks = [(name, code) for name in names for code in codes]
    max_workers = max(1, min(workers or cfg.http.workers, len(tasks)))

    results: list[SyncResult] = []
    try:
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            def run_task(name: str, code: str, source: Source) -> SyncResult:
                if should_cancel is not None and should_cancel():
                    return SyncResult(
                        source=name, code=code, mode=mode, status="cancelled"
                    )
                if on_start is not None:
                    on_start(name, code)
                return sync_one(
                    cfg,
                    source,
                    stores[name],
                    code,
                    mode,
                    since,
                    until,
                    fill_info,
                )

            futures = {}
            for name, code in tasks:
                source = create_source(
                    name,
                    clients[name],
                    page_size=cfg.incremental.page_size.get(name),
                )
                futures[pool.submit(run_task, name, code, source)] = (name, code)

            for future in futures:
                name, code = futures[future]
                try:
                    result = future.result()
                except Exception as exc:  # pragma: no cover - 兜底
                    log.exception("[%s] %s 未捕获异常", name, code)
                    result = SyncResult(
                        source=name,
                        code=code,
                        mode=mode,
                        status="failed",
                        error=str(exc),
                    )
                results.append(result)
                if on_result is not None:
                    on_result(result)
                log.info(
                    "[%s] %s -> %s，新增 %d 条，更新 %d 条，最新 %s",
                    result.source,
                    result.code,
                    result.status,
                    result.inserted,
                    result.updated,
                    result.latest_date or "-",
                )
    finally:
        _close(clients, stores)

    return sorted(results, key=lambda item: (item.source, item.code))


def _peek_latest(cfg: AppConfig, source: str, code: str) -> str | None:
    path = Path(cfg.data_dir) / f"{source}.db"
    if not path.exists():
        return None
    store = SourceStore(path, source)
    try:
        return store.latest_date(code)
    finally:
        store.close()


def run_info(
    cfg: AppConfig,
    codes: Sequence[str],
    source_names: Sequence[str],
    *,
    workers: int | None = None,
) -> list[InfoResult]:
    names = resolve_source_names(list(source_names))
    if not names:
        raise ConfigError("没有可用的数据源")
    if not codes:
        raise ConfigError("没有指定任何基金代码")

    stores, clients = _open_stores(cfg, names)
    tasks = [(name, code) for name in names for code in codes]
    max_workers = max(1, min(workers or cfg.http.workers, len(tasks)))
    results: list[InfoResult] = []

    def fetch(source: Source, store: SourceStore, code: str) -> InfoResult:
        try:
            info = source.fetch_info(code)
            store.upsert_fund(info)
            return InfoResult(
                source=source.name, code=code, status="ok", name=info.name
            )
        except Exception as exc:  # noqa: BLE001
            log.error("[%s] %s 拉取基础信息失败：%s", source.name, code, exc)
            return InfoResult(
                source=source.name, code=code, status="failed", error=str(exc)
            )

    try:
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futures = []
            for name, code in tasks:
                source = create_source(
                    name,
                    clients[name],
                    page_size=cfg.incremental.page_size.get(name),
                )
                futures.append(pool.submit(fetch, source, stores[name], code))
            for future in futures:
                results.append(future.result())
    finally:
        _close(clients, stores)

    return sorted(results, key=lambda item: (item.source, item.code))
