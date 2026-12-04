"""数据浏览网站：把 data/<source>.db 渲染成可视化页面。

启动：``python -m fund_fetcher web``
"""

from __future__ import annotations

import atexit
import csv
import io
import logging
import os
import tempfile
import threading
import webbrowser
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from flask import Flask, Response, abort, jsonify, render_template, request
from werkzeug.exceptions import HTTPException

from .. import __version__
from ..config import (
    CODE_RE,
    AppConfig,
    ConfigError,
    load_env_file,
    parse_code_list,
    update_config_funds,
)
from ..ocr import OcrUnavailable, extract_transactions
from ..http import HttpClient, HttpError
from ..portfolio import PortfolioStore, compute_holdings, parse_trade_time
from ..sources import REGISTRY, available_sources, resolve_source_names
from ..sources.base import SourceError
from ..sources.eastmoney import EastmoneySource, normalize_fund_name, pick_fund_candidate
from ..storage import SourceStore
from ..utils import expected_latest_trading_date, now_iso, status_label
from .jobs import JobManager
from .settings import SettingsStore

log = logging.getLogger(__name__)


class StoreHub:
    """按数据源缓存 SQLite 连接（SourceStore 内部已有锁）。"""

    def __init__(self, cfg: AppConfig):
        self.cfg = cfg
        self._stores: dict[str, SourceStore] = {}
        self._lock = threading.Lock()

    def path(self, source: str) -> Path:
        return Path(self.cfg.data_dir) / f"{source}.db"

    def get(self, source: str) -> SourceStore | None:
        if source not in REGISTRY or not self.path(source).exists():
            return None
        with self._lock:
            store = self._stores.get(source)
            if store is None:
                store = SourceStore(self.path(source), source)
                self._stores[source] = store
            return store

    def close_all(self) -> None:
        with self._lock:
            for store in self._stores.values():
                store.close()
            self._stores.clear()


def _label(source: str) -> str:
    cls = REGISTRY.get(source)
    return cls.display_name if cls else source


def _company_key(name: str | None) -> str:
    """公司名称归一化，用于判断是否同一家基金公司（普通转换 vs 超级转换）。"""
    text = str(name or "")
    for token in (
        "基金管理股份有限公司",
        "基金管理有限公司",
        "基金管理",
        "基金",
        "股份有限公司",
        "有限公司",
        "股份",
    ):
        text = text.replace(token, "")
    return text.strip()


def _fund_rows(store: SourceStore, expected: str) -> list[dict[str, Any]]:
    funds = {row["code"]: row for row in store.funds()}
    stats = store.nav_stats()
    states = {row["code"]: row for row in store.states()}
    quotes = store.fund_quotes()

    rows: list[dict[str, Any]] = []
    for code in sorted(set(funds) | set(stats) | set(states)):
        stat = stats.get(code, {})
        state = states.get(code, {})
        fund = funds.get(code, {})
        quote = quotes.get(code, {})
        latest = stat.get("end") or state.get("latest_date")
        rows.append(
            {
                "code": code,
                "name": fund.get("name"),
                "latest": latest,
                "start": stat.get("start"),
                "rows": stat.get("rows", 0),
                "status": status_label(state, latest, expected),
                "last_sync": state.get("last_sync_at"),
                "note": state.get("pending_note") or state.get("last_error") or "",
                "latest_nav": quote.get("latest_nav"),
                "change_pct": quote.get("change_pct"),
                "spark": quote.get("spark", []),
            }
        )
    return rows


def _diff_pct(left: str | None, right: str | None) -> Decimal | None:
    if not left or not right:
        return None
    try:
        base = Decimal(str(left))
        other = Decimal(str(right))
    except (InvalidOperation, ValueError):
        return None
    if base == 0:
        return None
    return abs(other - base) / base * 100


def supabase_public_config() -> dict[str, str] | None:
    """本地 / 静态站共用的 Supabase 公开配置（只包含 anon key）。"""
    url = os.environ.get("FUND_SUPABASE_URL") or os.environ.get("SUPABASE_URL")
    anon_key = os.environ.get("FUND_SUPABASE_ANON_KEY") or os.environ.get(
        "SUPABASE_ANON_KEY"
    )
    if not url or not anon_key:
        return None
    return {"url": url.rstrip("/"), "anonKey": anon_key}


def create_app(cfg: AppConfig) -> Flask:
    if cfg.config_path is not None:
        load_env_file(Path(cfg.config_path).parent / ".env")
    supabase = supabase_public_config()

    app = Flask(__name__)
    app.json.ensure_ascii = False
    app.json.sort_keys = False
    # 本地开发时修改模板/静态文件后无需重启 Flask 进程。
    app.jinja_env.auto_reload = True
    app.config["TEMPLATES_AUTO_RELOAD"] = True

    def asset_version() -> str:
        root = Path(app.static_folder or "")
        stamps: list[int] = []
        for name in (
            "style.css",
            "app.js",
            "portfolio-calc.js",
            "cloud.js",
            "supabase-config.js",
            "vendor/echarts.min.js",
            "vendor/gsap.min.js",
            "vendor/supabase.js",
        ):
            try:
                stamps.append(int((root / name).stat().st_mtime))
            except OSError:
                continue
        return str(max(stamps)) if stamps else __version__

    hub = StoreHub(cfg)
    atexit.register(hub.close_all)
    app.extensions["fund_hub"] = hub
    jobs = JobManager()
    app.extensions["fund_jobs"] = jobs
    settings = SettingsStore(Path(cfg.data_dir) / "settings.json")
    app.extensions["fund_settings"] = settings
    portfolio = PortfolioStore(Path(cfg.data_dir) / "portfolio.db")
    app.extensions["fund_portfolio"] = portfolio
    atexit.register(portfolio.close)

    def default_source() -> str:
        names = available_sources()
        for name in names:
            if hub.path(name).exists():
                return name
        for name in cfg.sources:
            if name in names:
                return name
        return names[0] if names else ""

    def active_source() -> str:
        value = settings.get("active_source")
        if isinstance(value, str) and value in REGISTRY:
            return value
        return default_source()

    def source_order() -> list[str]:
        names = [active_source()]
        for name in available_sources():
            if name not in names:
                names.append(name)
        return names

    def nav_series_for(code: str) -> tuple[str | None, list[tuple[str, float]]]:
        for name in source_order():
            store = hub.get(name)
            if store is None:
                continue
            rows = store.fetch_nav(code)
            series = [(row["date"], float(row["nav"])) for row in rows if row["nav"]]
            if series:
                return name, series
        return None, []

    def fund_name_for(code: str) -> str | None:
        for name in source_order():
            store = hub.get(name)
            if store is None:
                continue
            fund = store.get_fund(code)
            if fund and fund.get("name"):
                return fund["name"]
        return None

    def fund_company_for(code: str) -> str | None:
        for name in source_order():
            store = hub.get(name)
            if store is None:
                continue
            fund = store.get_fund(code)
            if fund and fund.get("company"):
                return fund["company"]
        return None

    def match_fund_codes(text: str | None) -> list[dict[str, Any]]:
        target = (text or "").strip()
        if not target:
            return []
        normalized = normalize_fund_name(target)
        found: dict[str, dict[str, Any]] = {}
        for name in source_order():
            store = hub.get(name)
            if store is None:
                continue
            for fund in store.funds():
                fund_name = fund.get("name") or ""
                if not fund_name:
                    continue
                matched = fund_name == target or target in fund_name or fund_name in target
                if not matched and len(normalized) >= 4:
                    candidate = normalize_fund_name(fund_name)
                    matched = (
                        candidate == normalized
                        or normalized in candidate
                        or candidate in normalized
                    )
                if matched:
                    found.setdefault(
                        fund["code"],
                        {"code": fund["code"], "name": fund_name, "source": name},
                    )
        if found:
            return list(found.values())[:10]
        if not normalized:
            return []
        # 本地基金池没有这只基金时，再按截图里的名称去天天基金搜索，
        # 避免截图导入还要手动输入代码。网络失败不影响原本的导入流程。
        client = EastmoneySource(HttpClient(cfg.http))
        try:
            results = client.search_funds(target)
        except (SourceError, HttpError) as exc:
            log.debug("截图基金名称搜索失败：%s", exc)
            return []
        finally:
            client.http.close()
        best = pick_fund_candidate(target, results)
        if best is None:
            return []
        ordered = [best, *(item for item in results if item.get("code") != best.get("code"))]
        return [
            {"code": item["code"], "name": item["name"], "source": "eastmoney"}
            for item in ordered[:10]
            if item.get("code") and item.get("name")
        ]

    def require_code(value: str | None) -> str:
        if not value or not CODE_RE.match(value):
            abort(400, description=f"非法基金代码：{value!r}，应为 6 位数字")
        return value

    def require_store(source: str) -> SourceStore:
        store = hub.get(source)
        if store is None:
            abort(404, description=f"数据源 {source} 暂无本地数据，请先运行同步")
        return store

    # ------------------------------------------------------------------ pages
    @app.get("/")
    def index() -> str:
        return render_template(
            "index.html",
            version=__version__,
            asset_version=asset_version(),
            supabase=supabase,
        )

    # -------------------------------------------------------------------- api
    @app.get("/api/overview")
    def api_overview() -> Any:
        expected = expected_latest_trading_date().isoformat()
        sources: list[dict[str, Any]] = []
        all_codes: set[str] = set()
        total_rows = 0
        last_sync: str | None = None

        for name in available_sources():
            store = hub.get(name)
            if store is None:
                sources.append(
                    {
                        "name": name,
                        "label": _label(name),
                        "available": False,
                        "funds": [],
                        "row_count": 0,
                    }
                )
                continue
            rows = _fund_rows(store, expected)
            row_count = sum(item["rows"] for item in rows)
            total_rows += row_count
            all_codes.update(item["code"] for item in rows)
            for item in rows:
                if item["last_sync"] and (last_sync is None or item["last_sync"] > last_sync):
                    last_sync = item["last_sync"]
            sources.append(
                {
                    "name": name,
                    "label": _label(name),
                    "available": True,
                    "funds": rows,
                    "row_count": row_count,
                }
            )

        return jsonify(
            {
                "generated_at": now_iso(),
                "expected_date": expected,
                "data_dir": str(cfg.data_dir),
                "pool": list(cfg.funds),
                "totals": {
                    "sources": sum(1 for item in sources if item["available"]),
                    "funds": len(all_codes),
                    "rows": total_rows,
                    "last_sync": last_sync,
                },
                "sources": sources,
            }
        )

    @app.get("/api/fund/<source>/<code>")
    def api_fund(source: str, code: str) -> Any:
        code = require_code(code)
        store = require_store(source)
        info = store.get_fund(code)
        stats = store.nav_stats().get(code)
        state = store.get_state(code)
        if not info and not stats:
            abort(404, description=f"数据源 {source} 中没有基金 {code}")

        latest = None
        if stats:
            rows = store.fetch_nav(code)
            if rows:
                last = rows[-1]
                latest = {
                    "date": last["date"],
                    "nav": last["nav"],
                    "acc_nav": last["acc_nav"],
                    "change_pct": last["change_pct"],
                }

        info_payload = None
        if info:
            info_payload = {
                key: info.get(key)
                for key in (
                    "code",
                    "name",
                    "full_name",
                    "fund_type",
                    "company",
                    "manager",
                    "risk_level",
                    "found_date",
                    "scale",
                    "scale_date",
                    "status",
                    "updated_at",
                )
            }

        return jsonify(
            {
                "source": source,
                "label": _label(source),
                "code": code,
                "info": info_payload,
                "state": state or {},
                "stats": stats or {"rows": 0, "start": None, "end": None},
                "latest": latest,
                "expected_date": expected_latest_trading_date().isoformat(),
            }
        )

    @app.get("/api/nav/<source>/<code>")
    def api_nav(source: str, code: str) -> Any:
        code = require_code(code)
        store = require_store(source)
        start = request.args.get("start") or None
        end = request.args.get("end") or None
        rows = store.fetch_nav(code, start, end)
        return jsonify(
            {
                "source": source,
                "code": code,
                "start": rows[0]["date"] if rows else None,
                "end": rows[-1]["date"] if rows else None,
                "count": len(rows),
                "rows": [
                    [row["date"], row["nav"], row["acc_nav"], row["change_pct"]]
                    for row in rows
                ],
            }
        )

    def compare_payload(code: str) -> dict[str, Any]:
        series: list[dict[str, Any]] = []

        for name in available_sources():
            store = hub.get(name)
            if store is None:
                continue
            rows = store.fetch_nav(code)
            if not rows:
                continue
            fund = store.get_fund(code) or {}
            series.append(
                {
                    "source": name,
                    "label": _label(name),
                    "name": fund.get("name"),
                    "rows": [[row["date"], row["nav"]] for row in rows],
                    "stats": {
                        "count": len(rows),
                        "start": rows[0]["date"],
                        "end": rows[-1]["date"],
                        "latest_nav": rows[-1]["nav"],
                    },
                }
            )

        baseline = next(
            (item for item in series if item["source"] == "eastmoney"),
            series[0] if series else None,
        )
        if baseline:
            base_map = {date: nav for date, nav in baseline["rows"]}
            for item in series:
                item["vs_baseline"] = None
                if item is baseline:
                    continue
                worst: tuple[Decimal, str] | None = None
                compared = 0
                for date, nav in item["rows"]:
                    if date not in base_map:
                        continue
                    diff = _diff_pct(base_map[date], nav)
                    if diff is None:
                        continue
                    compared += 1
                    if worst is None or diff > worst[0]:
                        worst = (diff, date)
                item["vs_baseline"] = {
                    "baseline": baseline["source"],
                    "compared": compared,
                    "max_diff_pct": float(worst[0]) if worst else None,
                    "max_diff_date": worst[1] if worst else None,
                }

        return {
            "code": code,
            "baseline": baseline["source"] if baseline else None,
            "sources": series,
        }

    @app.get("/api/compare")
    def api_compare() -> Any:
        return jsonify(compare_payload(require_code(request.args.get("code"))))

    @app.get("/api/compare/<code>")
    def api_compare_code(code: str) -> Any:
        return jsonify(compare_payload(require_code(code)))

    @app.get("/api/status")
    def api_status() -> Any:
        expected = expected_latest_trading_date().isoformat()
        payload: list[dict[str, Any]] = []
        for name in available_sources():
            store = hub.get(name)
            if store is None:
                payload.append(
                    {"name": name, "label": _label(name), "available": False, "states": [], "logs": []}
                )
                continue
            funds = {row["code"]: row for row in store.funds()}
            states = []
            for state in store.states():
                latest = state.get("latest_date")
                states.append(
                    {
                        **state,
                        "name": (funds.get(state["code"]) or {}).get("name"),
                        "status": status_label(state, latest, expected),
                    }
                )
            payload.append(
                {
                    "name": name,
                    "label": _label(name),
                    "available": True,
                    "states": states,
                    "logs": store.recent_logs(20),
                }
            )
        return jsonify({"expected_date": expected, "sources": payload})

    @app.get("/api/search")
    def api_search() -> Any:
        query = (request.args.get("q") or "").strip().lower()
        if not query:
            return jsonify({"results": []})
        expected = expected_latest_trading_date().isoformat()
        results: list[dict[str, Any]] = []
        for name in available_sources():
            store = hub.get(name)
            if store is None:
                continue
            for item in _fund_rows(store, expected):
                name = item["name"] or ""
                if query in item["code"] or query in name.lower():
                    results.append({"source": name, "label": _label(name), **item})
                    if len(results) >= 40:
                        return jsonify({"results": results})
        return jsonify({"results": results})

    @app.get("/api/export/<source>/<code>.csv")
    def api_export(source: str, code: str) -> Response:
        code = require_code(code)
        store = require_store(source)
        rows = store.fetch_nav(code)
        if not rows:
            abort(404, description=f"没有 {code} 的净值数据")

        buffer = io.StringIO()
        writer = csv.writer(buffer)
        writer.writerow(["代码", "日期", "单位净值", "累计净值", "日增长率(%)"])
        for row in rows:
            writer.writerow(
                [code, row["date"], row["nav"] or "", row["acc_nav"] or "", row["change_pct"] or ""]
            )
        # 加 BOM，Excel 直接打开不乱码
        data = "\ufeff" + buffer.getvalue()
        return Response(
            data,
            mimetype="text/csv; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="{source}_{code}.csv"'
            },
        )

    @app.get("/api/config")
    def api_config() -> Any:
        storage: list[dict[str, Any]] = []
        for name in available_sources():
            path = hub.path(name)
            store = hub.get(name)
            rows = sum(item["rows"] for item in store.nav_stats().values()) if store else 0
            funds = len(store.funds()) if store else 0
            storage.append(
                {
                    "name": name,
                    "label": _label(name),
                    "exists": path.exists(),
                    "size": path.stat().st_size if path.exists() else 0,
                    "funds": funds,
                    "rows": rows,
                }
            )

        return jsonify(
            {
                "config_path": str(cfg.config_path) if cfg.config_path else None,
                "data_dir": str(cfg.data_dir),
                "version": __version__,
                "funds": list(cfg.funds),
                "sources": list(cfg.sources),
                "available_sources": [
                    {
                        "name": name,
                        "label": _label(name),
                        "change_pct": REGISTRY[name].supports_change_pct,
                    }
                    for name in available_sources()
                ],
                "http": {
                    "timeout": cfg.http.timeout,
                    "retries": cfg.http.retries,
                    "backoff": cfg.http.backoff,
                    "rate_limit": cfg.http.rate_limit,
                    "workers": cfg.http.workers,
                },
                "incremental": {
                    "overlap_days": cfg.incremental.overlap_days,
                    "max_pages": cfg.incremental.max_pages,
                    "page_size": dict(cfg.incremental.page_size),
                },
                "storage": storage,
                "active_source": active_source(),
                "job": jobs.snapshot(),
            }
        )

    @app.get("/api/settings")
    def api_settings() -> Any:
        return jsonify({"active_source": active_source()})

    @app.put("/api/settings")
    def api_settings_update() -> Any:
        payload = request.get_json(silent=True) or {}
        value = payload.get("active_source")
        if value not in REGISTRY:
            abort(400, description=f"未知数据源：{value!r}")
        settings.set("active_source", value)
        log.info("当前数据源切换为：%s", value)
        return jsonify({"active_source": value})

    @app.put("/api/config/funds")
    def api_config_funds() -> Any:
        if jobs.is_running():
            abort(409, description="同步任务进行中，暂不能修改配置")
        payload = request.get_json(silent=True) or {}
        try:
            funds = parse_code_list(payload.get("funds"), field_name="funds")
        except ConfigError as exc:
            abort(400, description=str(exc))
        if cfg.config_path is None:
            abort(400, description="当前实例没有关联配置文件，无法保存")
        try:
            update_config_funds(cfg.config_path, funds)
        except OSError as exc:
            abort(500, description=f"写入配置文件失败：{exc}")
        cfg.funds = funds
        log.info("基金池已更新：%s", ",".join(funds) or "(空)")
        return jsonify({"funds": funds, "config_path": str(cfg.config_path)})

    @app.post("/api/sync")
    def api_sync() -> Any:
        payload = request.get_json(silent=True) or {}
        mode = payload.get("mode") or "incremental"
        if mode not in {"full", "incremental"}:
            abort(400, description="mode 只能是 full 或 incremental")

        raw_codes = payload.get("codes")
        try:
            codes = (
                parse_code_list(raw_codes, field_name="codes")
                if raw_codes
                else list(cfg.funds)
            )
        except ConfigError as exc:
            abort(400, description=str(exc))
        if not codes:
            abort(400, description="没有可同步的基金，请先添加基金代码")

        raw_sources = payload.get("sources") or list(cfg.sources) or ["all"]
        try:
            sources = resolve_source_names(list(raw_sources))
        except ValueError as exc:
            abort(400, description=str(exc))

        job = jobs.start(cfg, codes, sources, mode)
        if job is None:
            abort(409, description="已有同步任务在运行，请等待完成或取消")
        return jsonify(job), 202

    @app.get("/api/jobs/current")
    def api_job_current() -> Any:
        return jsonify(jobs.snapshot())

    @app.post("/api/jobs/cancel")
    def api_job_cancel() -> Any:
        cancelled = jobs.cancel()
        return jsonify({"cancelled": cancelled, "job": jobs.snapshot()})

    @app.delete("/api/fund/<source>/<code>")
    def api_delete_fund_source(source: str, code: str) -> Any:
        code = require_code(code)
        if jobs.is_running():
            abort(409, description="同步任务进行中，暂不能删除数据")
        store = require_store(source)
        counts = store.delete_fund(code)
        if not any(counts.values()):
            abort(404, description=f"数据源 {source} 中没有基金 {code} 的数据")
        log.info("删除 %s / %s：%s", source, code, counts)
        return jsonify({"source": source, "code": code, "deleted": counts})

    @app.delete("/api/fund/<code>")
    def api_delete_fund_all(code: str) -> Any:
        code = require_code(code)
        if jobs.is_running():
            abort(409, description="同步任务进行中，暂不能删除数据")
        deleted: dict[str, dict[str, int]] = {}
        for name in available_sources():
            store = hub.get(name)
            if store is None:
                continue
            counts = store.delete_fund(code)
            if any(counts.values()):
                deleted[name] = counts
        if not deleted:
            abort(404, description=f"没有任何数据源包含基金 {code} 的数据")
        log.info("删除 %s 全部数据源：%s", code, deleted)
        return jsonify({"code": code, "sources": deleted})

    @app.get("/api/portfolio")
    def api_portfolio_list() -> Any:
        items: list[dict[str, Any]] = []
        for code in portfolio.codes():
            transactions = portfolio.transactions(code)
            source, series = nav_series_for(code)
            holdings = compute_holdings(transactions, series)
            holdings.pop("detail", None)
            items.append(
                {
                    "code": code,
                    "name": fund_name_for(code),
                    "source": source,
                    "transactions": len(transactions),
                    "holdings": holdings,
                }
            )
        items.sort(key=lambda item: item["holdings"]["market_value"], reverse=True)
        return jsonify({"items": items, "active_source": active_source()})

    @app.get("/api/portfolio/<code>")
    def api_portfolio_detail(code: str) -> Any:
        code = require_code(code)
        transactions = portfolio.transactions(code)
        if not transactions:
            abort(404, description=f"没有 {code} 的交易记录")
        source, series = nav_series_for(code)
        holdings = compute_holdings(transactions, series)
        detail = {
            row.get("id"): row for row in holdings.pop("detail", []) if row.get("id")
        }
        enriched = []
        for transaction in transactions:
            extra = detail.get(transaction["id"], {})
            enriched.append(
                {
                    **transaction,
                    "nav_date": extra.get("nav_date"),
                    "nav": extra.get("nav"),
                    "shares": extra.get("shares"),
                }
            )
        return jsonify(
            {
                "code": code,
                "name": fund_name_for(code),
                "source": source,
                "holdings": holdings,
                "transactions": enriched,
            }
        )

    @app.post("/api/portfolio/import")
    def api_portfolio_import() -> Any:
        upload = request.files.get("file")
        if upload is None:
            abort(400, description="请上传交易截图文件")
        suffix = Path(upload.filename or "upload.png").suffix.lower()
        if suffix not in {".png", ".jpg", ".jpeg", ".webp", ".bmp"}:
            abort(400, description="只支持 png / jpg / webp / bmp 图片")
        data = upload.read()
        if not data:
            abort(400, description="上传的文件为空")
        if len(data) > 20 * 1024 * 1024:
            abort(413, description="图片不能超过 20MB")

        handle = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
        path = handle.name
        try:
            handle.write(data)
            handle.close()
            result = extract_transactions(path)
        except OcrUnavailable as exc:
            abort(503, description=str(exc))
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass

        result["candidates"] = match_fund_codes(result.get("detected_name"))
        records = result.get("records", [])
        valid = [record for record in records if record.get("status") != "cancelled"]
        ignored = len(records) - len(valid)
        result["records"] = valid
        result["ignored"] = ignored
        result["cancelled"] = ignored
        return jsonify(result)

    @app.post("/api/portfolio/convert-amount")
    def api_convert_amount() -> Any:
        """转换记录只有转出份额：找到转出基金并用确认净值估算转入金额。"""
        payload = request.get_json(silent=True) or {}
        source_name = str(payload.get("source_name") or "").strip()
        raw_time = str(payload.get("trade_time") or "").strip()
        try:
            shares = float(payload.get("shares"))
        except (TypeError, ValueError):
            shares = 0.0
        if not source_name:
            abort(400, description="转换记录缺少转出基金名称")
        if shares <= 0:
            abort(400, description="转换份额必须大于 0")
        try:
            stamp = parse_trade_time(raw_time)
        except ValueError:
            abort(400, description="转换交易时间格式错误")

        client = EastmoneySource(HttpClient(cfg.http))
        try:
            candidates = client.search_funds(source_name)
            best = pick_fund_candidate(source_name, candidates)
            if best is None:
                abort(404, description=f"未找到转出基金：{source_name}")
            point = client.nav_on(
                best["code"],
                stamp.strftime("%Y-%m-%d"),
                after_close=stamp.strftime("%H:%M:%S") >= "15:00:00",
            )
            if point is None:
                abort(404, description=f"未获取到 {best['name']} 的确认净值")
        except (SourceError, HttpError) as exc:
            abort(502, description=f"转出基金净值获取失败：{exc}")
        finally:
            client.http.close()

        target_code = str(payload.get("target_code") or "").strip()
        target_company = (
            fund_company_for(target_code) if CODE_RE.match(target_code or "") else None
        )
        source_company = best.get("company") or ""
        same_company = bool(
            source_company
            and target_company
            and _company_key(source_company) == _company_key(target_company)
        )

        return jsonify(
            {
                "code": best["code"],
                "name": best["name"],
                "company": source_company,
                "target_company": target_company,
                "same_company": same_company,
                "shares": round(shares, 2),
                "nav": point.nav,
                "nav_date": point.date,
                "amount": round(shares * float(point.nav), 2),
            }
        )

    @app.post("/api/portfolio/transactions")
    def api_portfolio_add() -> Any:
        payload = request.get_json(silent=True) or {}
        code = require_code(payload.get("code"))
        raw_items = payload.get("transactions")
        if not isinstance(raw_items, list) or not raw_items:
            abort(400, description="没有可导入的交易记录")

        items: list[dict[str, Any]] = []
        ignored = 0
        for entry in raw_items:
            if not isinstance(entry, dict):
                abort(400, description="交易记录格式错误")
            kind = str(entry.get("type") or "").lower()
            if kind not in {"buy", "sell"}:
                abort(400, description=f"非法交易类型：{entry.get('type')!r}")
            if entry.get("status") == "cancelled":
                ignored += 1
                continue
            try:
                amount = float(entry.get("amount"))
            except (TypeError, ValueError):
                abort(400, description="金额格式错误")
            if amount <= 0:
                abort(400, description="金额必须大于 0")
            raw_time = str(entry.get("trade_time") or entry.get("datetime") or "").strip()
            try:
                stamp = parse_trade_time(raw_time)
            except ValueError:
                abort(400, description=f"交易时间格式错误：{raw_time!r}")
            source = entry.get("source")
            if source not in {"alipay", "manual", "csv"}:
                source = "manual"
            items.append(
                {
                    "type": kind,
                    "amount": amount,
                    "trade_time": stamp.strftime("%Y-%m-%d %H:%M:%S"),
                    "status": "ok",
                    "source": source,
                }
            )

        if not items:
            return jsonify({"saved": 0, "skipped": 0, "ignored": ignored, "total": len(raw_items)})

        saved, skipped = portfolio.add_transactions(code, items)
        return jsonify(
            {"saved": saved, "skipped": skipped, "ignored": ignored, "total": len(raw_items)}
        )

    @app.put("/api/portfolio/transaction/<int:transaction_id>")
    def api_portfolio_update(transaction_id: int) -> Any:
        payload = request.get_json(silent=True) or {}
        kind = str(payload.get("type") or "").lower()
        if kind not in {"buy", "sell"}:
            abort(400, description=f"非法交易类型：{payload.get('type')!r}")
        try:
            amount = float(payload.get("amount"))
        except (TypeError, ValueError):
            abort(400, description="金额格式错误")
        if amount <= 0:
            abort(400, description="金额必须大于 0")
        raw_time = str(payload.get("trade_time") or "").strip()
        try:
            stamp = parse_trade_time(raw_time)
        except ValueError:
            abort(400, description=f"交易时间格式错误：{raw_time!r}")
        try:
            updated = portfolio.update(
                transaction_id,
                type=kind,
                amount=amount,
                trade_time=stamp.strftime("%Y-%m-%d %H:%M:%S"),
            )
        except ValueError as exc:
            abort(409, description=str(exc))
        if not updated:
            abort(404, description="交易记录不存在")
        return jsonify({"updated": True})

    @app.delete("/api/portfolio/transaction/<int:transaction_id>")
    def api_portfolio_delete(transaction_id: int) -> Any:
        if not portfolio.delete(transaction_id):
            abort(404, description="交易记录不存在")
        return jsonify({"deleted": True})

    @app.delete("/api/portfolio/<code>")
    def api_portfolio_clear(code: str) -> Any:
        code = require_code(code)
        removed = portfolio.delete_code(code)
        if not removed:
            abort(404, description=f"没有 {code} 的交易记录")
        return jsonify({"code": code, "deleted": removed})

    @app.errorhandler(HTTPException)
    def handle_http_error(error: HTTPException) -> Any:
        if request.path.startswith("/api/"):
            return jsonify({"error": error.description}), error.code
        return error

    @app.after_request
    def no_store_index(response: Response) -> Response:
        if request.path == "/":
            response.headers["Cache-Control"] = "no-store"
        return response

    return app


def run_server(
    cfg: AppConfig,
    host: str = "127.0.0.1",
    port: int = 8000,
    *,
    debug: bool = False,
    open_browser: bool = True,
) -> None:
    app = create_app(cfg)
    display_host = host if host not in {"0.0.0.0", "::"} else "127.0.0.1"
    url = f"http://{display_host}:{port}/"
    print(f"基金数据台已启动：{url}", flush=True)
    print(f"数据目录：{cfg.data_dir}（Ctrl+C 退出）", flush=True)
    if open_browser:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    app.run(host=host, port=port, debug=debug, threaded=True, use_reloader=False)
