"""把本地 data/portfolio.db 的交易迁移到 Supabase。

用法：
    python scripts/migrate_portfolio_to_supabase.py --config config.yaml

需要环境变量：
    SUPABASE_URL
    SUPABASE_SERVICE_ROLE_KEY
    SUPABASE_USER_ID
"""

from __future__ import annotations

import argparse
import os
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

# 允许直接执行 scripts/ 下的脚本
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fund_fetcher.config import load_config  # noqa: E402
from fund_fetcher.portfolio import PortfolioStore  # noqa: E402


def _iso(value: str) -> str:
    stamp = datetime.strptime(value, "%Y-%m-%d %H:%M:%S")
    return stamp.replace(tzinfo=ZoneInfo("Asia/Shanghai")).isoformat()


def main() -> int:
    parser = argparse.ArgumentParser(description="迁移本地持仓到 Supabase")
    parser.add_argument("--config", default="config.yaml")
    parser.add_argument("--db", help="默认读取 <data_dir>/portfolio.db")
    parser.add_argument("--chunk-size", type=int, default=500)
    args = parser.parse_args()

    url = (os.environ.get("SUPABASE_URL") or "").rstrip("/")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or ""
    user_id = os.environ.get("SUPABASE_USER_ID") or ""
    if not url or not key or not user_id:
        print(
            "缺少环境变量：SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_USER_ID",
            file=sys.stderr,
        )
        return 2

    cfg = load_config(args.config)
    db_path = Path(args.db) if args.db else Path(cfg.data_dir) / "portfolio.db"
    if not db_path.exists():
        print(f"找不到本地持仓数据库：{db_path}", file=sys.stderr)
        return 1

    with PortfolioStore(db_path) as store:
        transactions = store.transactions()
        codes = store.codes()

    if not transactions:
        print("本地没有需要迁移的交易记录。")
        return 0

    rows = [
        {
            "user_id": user_id,
            "code": item["code"],
            "type": item["type"],
            "amount": float(item["amount"]),
            "trade_time": _iso(item["trade_time"]),
            "status": item.get("status") or "ok",
            "source": item.get("source") or "alipay",
        }
        for item in transactions
    ]

    endpoint = (
        f"{url}/rest/v1/portfolio_transaction"
        "?on_conflict=user_id,code,type,amount,trade_time"
    )
    headers = {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Prefer": "resolution=ignore-duplicates,return=minimal",
    }
    chunk_size = max(1, args.chunk_size)
    for start in range(0, len(rows), chunk_size):
        chunk = rows[start : start + chunk_size]
        response = requests.post(endpoint, headers=headers, json=chunk, timeout=30)
        if response.status_code >= 400:
            print(
                f"迁移失败：HTTP {response.status_code} {response.text[:300]}",
                file=sys.stderr,
            )
            return 1
        print(f"已提交 {min(start + chunk_size, len(rows))}/{len(rows)} 条")

    print(f"迁移完成：{len(rows)} 条交易，涉及 {len(codes)} 只基金。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
