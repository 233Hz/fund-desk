"""命令行入口。"""

from __future__ import annotations

import argparse
import csv
import json
import logging
import sys
from pathlib import Path
from typing import Sequence

from . import __version__
from .config import (
    AppConfig,
    ConfigError,
    load_config,
    normalize_code,
    parse_code_list,
    parse_source_list,
)
from .sources import available_sources, resolve_source_names
from .storage import SourceStore
from .sync import InfoResult, SyncResult, run_info, run_sync
from .utils import display_width, expected_latest_trading_date, pad, status_label

log = logging.getLogger(__name__)


# --------------------------------------------------------------------- helpers
def _configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except (AttributeError, ValueError):  # pragma: no cover
            pass


def _print_table(headers: Sequence[str], rows: Sequence[Sequence[object]]) -> None:
    widths = [display_width(str(header)) for header in headers]
    for row in rows:
        for index, cell in enumerate(row):
            widths[index] = max(widths[index], display_width(str(cell)))

    header_line = "  ".join(pad(header, widths[i]) for i, header in enumerate(headers))
    print(header_line)
    print("-" * display_width(header_line))
    for row in rows:
        print("  ".join(pad(cell, widths[i]) for i, cell in enumerate(row)))


def _select_codes(cfg: AppConfig, args: argparse.Namespace) -> list[str]:
    if getattr(args, "codes", None):
        return parse_code_list(args.codes)
    if getattr(args, "all", False):
        if not cfg.funds:
            raise ConfigError("配置文件中没有基金列表，请使用 --codes 指定")
        return list(cfg.funds)
    raise ConfigError("请用 --codes 000001,110022 指定基金，或用 --all 使用配置中的全部基金")


def _select_sources(cfg: AppConfig, args: argparse.Namespace) -> list[str]:
    raw = parse_source_list(getattr(args, "sources", None)) or list(cfg.sources)
    if not raw:
        raw = ["all"]
    return resolve_source_names(raw)


def _attach_file_log(cfg: AppConfig) -> None:
    if not cfg.log_dir:
        return
    cfg.log_dir.mkdir(parents=True, exist_ok=True)
    handler = logging.FileHandler(
        cfg.log_dir / "fund-fetcher.log", encoding="utf-8"
    )
    handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    )
    logging.getLogger().addHandler(handler)


# -------------------------------------------------------------------- commands
def cmd_sync(cfg: AppConfig, args: argparse.Namespace) -> int:
    codes = _select_codes(cfg, args)
    sources = _select_sources(cfg, args)
    log.info(
        "开始同步：%d 个基金 × %d 个数据源，模式=%s，起始=%s，结束=%s",
        len(codes),
        len(sources),
        args.mode,
        args.since or "-",
        args.until or "-",
    )
    results = run_sync(
        cfg,
        codes,
        sources,
        mode=args.mode,
        since=args.since,
        until=args.until,
        workers=args.workers,
        dry_run=args.dry_run,
        fill_info=not getattr(args, "no_info", False),
    )
    if args.dry_run:
        return 0

    rows = [
        [
            result.source,
            result.code,
            result.status,
            result.fetched,
            result.inserted,
            result.updated,
            result.latest_date or "-",
            f"{result.elapsed:.1f}s",
            result.note or result.error or "",
        ]
        for result in results
    ]
    _print_table(
        ["数据源", "代码", "状态", "拉取", "新增", "更新", "最新净值日", "耗时", "备注"],
        rows,
    )

    failed = [result for result in results if result.status != "ok"]
    total_inserted = sum(result.inserted for result in results)
    total_updated = sum(result.updated for result in results)
    print(
        f"\n完成：{len(results) - len(failed)}/{len(results)} 个任务成功，"
        f"新增 {total_inserted} 条，更新 {total_updated} 条"
    )
    if failed:
        print("失败明细：", file=sys.stderr)
        for result in failed:
            print(f"  - [{result.source}] {result.code}: {result.error}", file=sys.stderr)
        return 1
    return 0


def cmd_info(cfg: AppConfig, args: argparse.Namespace) -> int:
    codes = _select_codes(cfg, args)
    sources = _select_sources(cfg, args)
    results: list[InfoResult] = run_info(cfg, codes, sources, workers=args.workers)

    rows = [
        [
            result.source,
            result.code,
            result.status,
            result.name or "-",
            result.error or "",
        ]
        for result in results
    ]
    _print_table(["数据源", "代码", "状态", "基金名称", "备注"], rows)
    return 0 if all(result.status == "ok" for result in results) else 1


def cmd_status(cfg: AppConfig, args: argparse.Namespace) -> int:
    sources = _select_sources(cfg, args)
    expected = expected_latest_trading_date().isoformat()
    only_codes = parse_code_list(args.codes) if args.codes else None

    rows: list[list[object]] = []
    for source in sources:
        path = Path(cfg.data_dir) / f"{source}.db"
        if not path.exists():
            rows.append([source, "-", "-", "尚未同步", "-", "-", "-", "-"])
            continue
        store = SourceStore(path, source)
        try:
            states = {state["code"]: state for state in store.states()}
            codes = sorted(set(states) | set(store.codes()))
            if only_codes:
                codes = [code for code in codes if code in only_codes]
            if not codes:
                rows.append([source, "-", "-", "尚未同步", "-", "-", "-", "-"])
                continue
            for code in codes:
                state = states.get(code) or {}
                fund = store.get_fund(code) or {}
                latest = state.get("latest_date") or store.latest_date(code)
                note = state.get("pending_note") or state.get("last_error") or ""
                label = status_label(state, latest, expected)
                rows.append(
                    [
                        source,
                        code,
                        fund.get("name") or "-",
                        latest or "-",
                        state.get("row_count", store.nav_count(code)),
                        label,
                        state.get("last_sync_at") or "-",
                        note,
                    ]
                )
        finally:
            store.close()

    _print_table(
        [
            "数据源",
            "代码",
            "名称",
            "最新净值日",
            "条数",
            "状态",
            "上次同步",
            "备注",
        ],
        rows,
    )
    print(f"\n预期最新交易日：{expected}（20:00 前按上一交易日计算，未内置节假日表）")
    return 0


def cmd_export(cfg: AppConfig, args: argparse.Namespace) -> int:
    sources = parse_source_list(args.source) if args.source else available_sources()
    sources = resolve_source_names(sources)
    code = normalize_code(args.code) if args.code else None

    export_dir = Path(cfg.data_dir) / "exports"
    export_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []

    for source in sources:
        path = Path(cfg.data_dir) / f"{source}.db"
        if not path.exists():
            log.warning("数据源 %s 尚无本地数据，跳过", source)
            continue
        store = SourceStore(path, source)
        try:
            codes = [code] if code else store.codes()
            for item in codes:
                rows = store.fetch_nav(item)
                fund = store.get_fund(item)
                suffix = item
                if args.format == "csv":
                    target = Path(args.out) if args.out else export_dir / f"{source}_{suffix}.csv"
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with target.open("w", newline="", encoding="utf-8-sig") as handle:
                        writer = csv.writer(handle)
                        writer.writerow(
                            ["代码", "日期", "单位净值", "累计净值", "日增长率(%)"]
                        )
                        for row in rows:
                            writer.writerow(
                                [
                                    item,
                                    row["date"],
                                    row["nav"] or "",
                                    row["acc_nav"] or "",
                                    row["change_pct"] or "",
                                ]
                            )
                else:
                    target = Path(args.out) if args.out else export_dir / f"{source}_{suffix}.json"
                    target.parent.mkdir(parents=True, exist_ok=True)
                    payload = {
                        "source": source,
                        "fund": fund,
                        "nav": [
                            {
                                "date": row["date"],
                                "nav": row["nav"],
                                "acc_nav": row["acc_nav"],
                                "change_pct": row["change_pct"],
                            }
                            for row in rows
                        ],
                    }
                    target.write_text(
                        json.dumps(payload, ensure_ascii=False, indent=2),
                        encoding="utf-8",
                    )
                written.append(target)
                log.info("导出 %s %s -> %s（%d 条）", source, item, target, len(rows))
        finally:
            store.close()

    for target in written:
        print(target)
    return 0


def cmd_static_export(cfg: AppConfig, args: argparse.Namespace) -> int:
    from .static_export import export_site

    try:
        stats = export_site(cfg, args.out, force=getattr(args, "force", False))
    except Exception as exc:  # noqa: BLE001 - 导出失败需要给用户完整信息
        print(f"静态导出失败：{exc}", file=sys.stderr)
        return 1
    print(
        f"静态站点已生成：{stats['out']}（{stats['sources']} 个数据源，"
        f"{stats['funds']} 只基金，{stats['files']} 个数据文件）"
    )
    if not stats["supabase_configured"]:
        print(
            "提示：未设置 SUPABASE_URL / SUPABASE_ANON_KEY，"
            "静态站点的持仓登录功能不会启用。",
            file=sys.stderr,
        )
    return 0


def cmd_sources(cfg: AppConfig, args: argparse.Namespace) -> int:
    from .sources import REGISTRY

    rows = [
        [name, cls.display_name, "是" if cls.supports_change_pct else "否（自动补算）"]
        for name, cls in REGISTRY.items()
    ]
    _print_table(["名称", "说明", "提供日增长率"], rows)
    return 0


def cmd_web(cfg: AppConfig, args: argparse.Namespace) -> int:
    try:
        from .webapp import run_server
    except ImportError as exc:  # pragma: no cover - 依赖缺失时给出指引
        print(f"网页功能需要 Flask：pip install flask（{exc}）", file=sys.stderr)
        return 2

    run_server(
        cfg,
        args.host,
        args.port,
        debug=args.debug,
        open_browser=not args.no_open,
    )
    return 0


# ----------------------------------------------------------------------- parser
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="fund_fetcher",
        description="按数据源分库拉取基金历史净值与基础信息（全量 / 增量）",
    )
    parser.add_argument(
        "--config",
        default="config.yaml",
        help="配置文件路径（默认 ./config.yaml）",
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="输出调试日志")
    parser.add_argument("--version", action="version", version=f"fund_fetcher {__version__}")

    sub = parser.add_subparsers(dest="command", required=True)

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--codes", help="逗号分隔的 6 位基金代码，如 000001,110022")
    common.add_argument(
        "--all", action="store_true", help="使用配置文件中 funds 列表的全部基金"
    )
    common.add_argument(
        "--sources",
        help=f"数据源，逗号分隔或 all（可选：{', '.join(available_sources())}）",
    )
    common.add_argument("--workers", type=int, help="并发线程数，覆盖配置")

    sync_parser = sub.add_parser("sync", parents=[common], help="拉取历史净值")
    sync_parser.add_argument(
        "--mode",
        choices=["full", "incremental"],
        default="incremental",
        help="full=全量重拉，incremental=增量（默认）",
    )
    sync_parser.add_argument("--since", help="起始日期 YYYY-MM-DD（含）")
    sync_parser.add_argument("--until", help="结束日期 YYYY-MM-DD（含）")
    sync_parser.add_argument("--dry-run", action="store_true", help="只打印计划，不发请求")
    sync_parser.add_argument(
        "--no-info",
        action="store_true",
        help="不自动补拉缺失的基金基础信息（默认会自动补一次）",
    )
    sync_parser.set_defaults(func=cmd_sync)

    info_parser = sub.add_parser("info", parents=[common], help="拉取基金基础信息")
    info_parser.set_defaults(func=cmd_info)

    status_parser = sub.add_parser("status", parents=[common], help="查看本地同步状态")
    status_parser.set_defaults(func=cmd_status)

    export_parser = sub.add_parser("export", help="导出本地数据")
    export_parser.add_argument("--source", help="数据源，逗号分隔（默认全部）")
    export_parser.add_argument("--code", help="基金代码（默认导出该源全部基金）")
    export_parser.add_argument("--format", choices=["csv", "json"], default="csv")
    export_parser.add_argument("--out", help="输出文件路径（默认写入 data/exports/）")
    export_parser.set_defaults(func=cmd_export)

    static_parser = sub.add_parser(
        "static-export", help="导出可部署到 GitHub Pages 的静态站点"
    )
    static_parser.add_argument(
        "--out", default="site", help="输出目录（默认 ./site）"
    )
    static_parser.add_argument(
        "--force", action="store_true", help="允许覆盖非静态导出目录"
    )
    static_parser.set_defaults(func=cmd_static_export)

    sources_parser = sub.add_parser("sources", help="列出可用数据源")
    sources_parser.set_defaults(func=cmd_sources)

    web_parser = sub.add_parser("web", help="启动数据浏览网站")
    web_parser.add_argument("--host", default="127.0.0.1", help="监听地址（默认仅本机）")
    web_parser.add_argument("--port", type=int, default=8000, help="端口（默认 8000）")
    web_parser.add_argument("--debug", action="store_true", help="Flask 调试模式")
    web_parser.add_argument(
        "--no-open", action="store_true", help="启动后不自动打开浏览器"
    )
    web_parser.set_defaults(func=cmd_web)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    _configure_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(message)s",
        datefmt="%H:%M:%S",
    )
    logging.getLogger("urllib3").setLevel(logging.WARNING)

    try:
        cfg = load_config(args.config)
        _attach_file_log(cfg)
        return args.func(cfg, args)
    except ConfigError as exc:
        print(f"配置错误：{exc}", file=sys.stderr)
        return 2
    except ValueError as exc:
        print(f"参数错误：{exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("\n已中断", file=sys.stderr)
        return 130
