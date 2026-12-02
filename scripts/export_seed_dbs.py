"""把本地市场数据库导出成可提交的 SQLite 种子库。

只导出 eastmoney / danjuan / sina 等数据源库，不会包含 portfolio.db。
GitHub Actions 在缓存缺失时用 seed/*.db 作为增量同步的起点。
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fund_fetcher.config import load_config  # noqa: E402
from fund_fetcher.sources import available_sources  # noqa: E402


def snapshot(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    temporary = dst.with_name(dst.name + ".tmp")
    if temporary.exists():
        temporary.unlink()

    source = sqlite3.connect(str(src))
    target = sqlite3.connect(str(temporary))
    try:
        source.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        source.backup(target)
        target.commit()
    finally:
        source.close()
        target.close()
    temporary.replace(dst)


def main() -> int:
    parser = argparse.ArgumentParser(description="导出市场数据 SQLite 种子库")
    parser.add_argument("--config", default="config.yaml")
    parser.add_argument("--data-dir", help="默认使用配置中的 data_dir")
    parser.add_argument("--out", default="seed", help="输出目录（默认 seed）")
    args = parser.parse_args()

    cfg = load_config(args.config)
    data_dir = Path(args.data_dir) if args.data_dir else Path(cfg.data_dir)
    out_dir = Path(args.out)

    exported = 0
    for source in available_sources():
        src = data_dir / f"{source}.db"
        if not src.exists():
            print(f"跳过 {source}：找不到 {src}")
            continue
        dst = out_dir / f"{source}.db"
        snapshot(src, dst)
        print(f"{src} -> {dst}（{dst.stat().st_size / 1024:.1f} KB）")
        exported += 1

    if not exported:
        print("没有导出任何数据库，请先执行 sync。", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
