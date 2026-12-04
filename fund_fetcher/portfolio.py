"""持仓：交易流水存储与持仓指标计算（按支付宝口径）。"""

from __future__ import annotations

import logging
import sqlite3
import threading
from datetime import date, datetime
from pathlib import Path
from typing import Any, Iterable, Sequence

from .utils import now_iso

log = logging.getLogger(__name__)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS portfolio_transaction (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    code       TEXT NOT NULL,
    type       TEXT NOT NULL CHECK (type IN ('buy', 'sell')),
    amount     REAL NOT NULL,
    trade_time TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'ok',
    source     TEXT NOT NULL DEFAULT 'alipay',
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_portfolio_tx_unique
    ON portfolio_transaction (code, type, amount, trade_time);
CREATE INDEX IF NOT EXISTS idx_portfolio_tx_code ON portfolio_transaction (code, trade_time);
"""


class PortfolioStore:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.path), check_same_thread=False, timeout=30.0)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.executescript(_SCHEMA)
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def __enter__(self) -> "PortfolioStore":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # ------------------------------------------------------------- write
    def add_transactions(
        self, code: str, items: Iterable[dict[str, Any]]
    ) -> tuple[int, int]:
        saved = skipped = 0
        with self._lock, self._conn:
            for item in items:
                cursor = self._conn.execute(
                    """
                    INSERT OR IGNORE INTO portfolio_transaction
                        (code, type, amount, trade_time, status, source, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        code,
                        item["type"],
                        float(item["amount"]),
                        item["trade_time"],
                        item.get("status") or "ok",
                        item.get("source") or "alipay",
                        now_iso(),
                    ),
                )
                if cursor.rowcount:
                    saved += 1
                else:
                    skipped += 1
        return saved, skipped

    def update(
        self,
        transaction_id: int,
        *,
        type: str,
        amount: float,
        trade_time: str,
        status: str = "ok",
    ) -> bool:
        """修改一条交易；与已有交易重复时抛出 ``ValueError``。"""
        with self._lock, self._conn:
            try:
                cursor = self._conn.execute(
                    """
                    UPDATE portfolio_transaction
                       SET type = ?, amount = ?, trade_time = ?, status = ?
                     WHERE id = ?
                    """,
                    (type, float(amount), trade_time, status, int(transaction_id)),
                )
            except sqlite3.IntegrityError as exc:
                raise ValueError("已存在相同的交易记录") from exc
        return cursor.rowcount > 0

    def delete(self, transaction_id: int) -> bool:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "DELETE FROM portfolio_transaction WHERE id = ?", (int(transaction_id),)
            )
        return cursor.rowcount > 0

    def delete_code(self, code: str) -> int:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "DELETE FROM portfolio_transaction WHERE code = ?", (code,)
            )
        return cursor.rowcount

    # -------------------------------------------------------------- read
    def transactions(self, code: str | None = None) -> list[dict[str, Any]]:
        sql = "SELECT * FROM portfolio_transaction WHERE status <> 'cancelled'"
        params: list[Any] = []
        if code:
            sql += " AND code = ?"
            params.append(code)
        sql += " ORDER BY trade_time, id"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
        return [dict(row) for row in rows]

    def codes(self) -> list[str]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT DISTINCT code FROM portfolio_transaction ORDER BY code"
            ).fetchall()
        return [row[0] for row in rows]


# --------------------------------------------------------------- holdings
def parse_trade_time(value: str) -> datetime:
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d",
    ):
        try:
            return datetime.strptime(value, fmt)
        except ValueError:
            continue
    raise ValueError(f"无法识别交易时间：{value}")


def confirm_nav(
    series: Sequence[tuple[str, float]], trade_time: str
) -> tuple[str | None, float | None]:
    """按支付宝规则确定确认净值日期：15:00 前算当日，之后算下一交易日。"""
    if not series:
        return None, None
    stamp = parse_trade_time(trade_time)
    trade_date = stamp.strftime("%Y-%m-%d")
    after_close = stamp.strftime("%H:%M:%S") >= "15:00:00"
    for nav_date, nav in series:
        if nav_date >= trade_date:
            if nav_date == trade_date and after_close:
                continue
            return nav_date, nav
    return series[-1]


def compute_holdings(
    transactions: Sequence[dict[str, Any]],
    series: Sequence[tuple[str, float]],
) -> dict[str, Any]:
    """按移动加权平均成本计算持仓，口径与支付宝一致。"""
    ordered = sorted(transactions, key=lambda item: (item["trade_time"], item.get("id", 0)))
    shares = cost = realized = invested = redeemed = 0.0
    detail: list[dict[str, Any]] = []
    first_buy: str | None = None

    for item in ordered:
        row = dict(item)
        row["nav_date"] = None
        row["nav"] = None
        row["shares"] = None
        if (item.get("status") or "ok") == "ok" and series:
            nav_date, nav = confirm_nav(series, item["trade_time"])
            row["nav_date"], row["nav"] = nav_date, nav
            if nav:
                amount = float(item["amount"])
                if item["type"] == "buy":
                    bought = amount / nav
                    shares += bought
                    cost += amount
                    invested += amount
                    row["shares"] = bought
                    if first_buy is None:
                        first_buy = item["trade_time"][:10]
                else:
                    sold = min(amount / nav, shares)
                    average = cost / shares if shares else 0.0
                    cost -= sold * average
                    shares -= sold
                    redeemed += amount
                    realized += amount - sold * average
                    row["shares"] = -sold
        detail.append(row)

    result: dict[str, Any] = {
        "shares": 0.0,
        "cost": 0.0,
        "avg_cost": 0.0,
        "market_value": 0.0,
        "profit": 0.0,
        "profit_pct": 0.0,
        "today_profit": 0.0,
        "today_pct": 0.0,
        "holding_days": 0,
        "invested": round(invested, 2),
        "redeemed": round(redeemed, 2),
        "realized": round(realized, 2),
        "latest_date": None,
        "latest_nav": None,
        "prev_nav": None,
        "detail": detail,
    }
    if not series:
        return result

    latest_date, latest_nav = series[-1]
    prev_nav = series[-2][1] if len(series) > 1 else latest_nav
    market_value = shares * latest_nav
    profit = market_value - cost
    first_trading_day = first_buy or (series[0][0] if series else None)
    days = 0
    if first_trading_day:
        try:
            days = (date.fromisoformat(latest_date) - date.fromisoformat(first_trading_day)).days
        except ValueError:
            days = 0

    result.update(
        {
            "shares": round(shares, 2),
            "cost": round(cost, 2),
            "avg_cost": round(cost / shares, 4) if shares else 0.0,
            "market_value": round(market_value, 2),
            "profit": round(profit, 2),
            "profit_pct": round(profit / cost * 100, 2) if cost else 0.0,
            "today_profit": round(shares * (latest_nav - prev_nav), 2),
            "today_pct": round((latest_nav / prev_nav - 1) * 100, 2) if prev_nav else 0.0,
            "holding_days": max(days, 0),
            "latest_date": latest_date,
            "latest_nav": latest_nav,
            "prev_nav": prev_nav,
        }
    )
    return result
