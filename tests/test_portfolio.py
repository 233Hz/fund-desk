"""持仓计算与交易流水存储。"""

from __future__ import annotations

from pathlib import Path

from fund_fetcher.portfolio import (
    PortfolioStore,
    compute_holdings,
    confirm_nav,
    parse_trade_time,
)

SERIES = [
    ("2026-01-02", 1.0),
    ("2026-01-05", 1.1),
    ("2026-01-06", 1.2),
]


def make_transactions() -> list[dict]:
    return [
        {
            "id": 1,
            "type": "buy",
            "amount": 1000.0,
            "trade_time": "2026-01-02 10:00:00",
            "status": "ok",
        },
        {
            "id": 2,
            "type": "buy",
            "amount": 1100.0,
            "trade_time": "2026-01-05 14:00:00",
            "status": "ok",
        },
        {
            "id": 3,
            "type": "sell",
            "amount": 600.0,
            "trade_time": "2026-01-06 10:00:00",
            "status": "ok",
        },
    ]


def test_compute_holdings() -> None:
    result = compute_holdings(make_transactions(), SERIES)
    assert result["shares"] == 1500.0
    assert result["cost"] == 1575.0
    assert result["avg_cost"] == 1.05
    assert result["market_value"] == 1800.0
    assert result["profit"] == 225.0
    assert result["profit_pct"] == 14.29
    assert result["today_profit"] == 150.0
    assert result["today_pct"] == 9.09
    assert result["invested"] == 2100.0
    assert result["redeemed"] == 600.0
    assert result["realized"] == 75.0
    assert result["holding_days"] == 4


def test_cancelled_transactions_are_ignored() -> None:
    transactions = make_transactions()
    transactions[0]["status"] = "cancelled"
    result = compute_holdings(transactions, SERIES)
    assert result["shares"] == 500.0
    assert result["invested"] == 1100.0


def test_after_close_uses_next_trading_day() -> None:
    date, nav = confirm_nav(SERIES, "2026-01-05 15:30:00")
    assert (date, nav) == ("2026-01-06", 1.2)
    date, nav = confirm_nav(SERIES, "2026-01-05 14:59:59")
    assert (date, nav) == ("2026-01-05", 1.1)


def test_weekend_and_missing_dates_roll_forward() -> None:
    date, nav = confirm_nav(SERIES, "2026-01-04 10:00:00")  # 周日
    assert (date, nav) == ("2026-01-05", 1.1)
    date, nav = confirm_nav(SERIES, "2026-01-09 10:00:00")  # 超出范围
    assert (date, nav) == ("2026-01-06", 1.2)


def test_parse_trade_time_formats() -> None:
    assert parse_trade_time("2026-01-05 14:00").strftime("%Y-%m-%d") == "2026-01-05"
    assert parse_trade_time("2026-01-05T14:00").strftime("%H:%M") == "14:00"
    assert parse_trade_time("2026-01-05").strftime("%H:%M") == "00:00"


def test_store_roundtrip(tmp_path: Path) -> None:
    with PortfolioStore(tmp_path / "portfolio.db") as store:
        saved, skipped = store.add_transactions("000001", make_transactions())
        assert (saved, skipped) == (3, 0)
        saved, skipped = store.add_transactions("000001", make_transactions())
        assert (saved, skipped) == (0, 3)
        assert len(store.transactions("000001")) == 3
        assert store.codes() == ["000001"]

        assert store.delete(store.transactions("000001")[0]["id"]) is True
        assert len(store.transactions("000001")) == 2
        assert store.delete_code("000001") == 2
        assert store.codes() == []


def test_store_update(tmp_path: Path) -> None:
    with PortfolioStore(tmp_path / "portfolio.db") as store:
        store.add_transactions("000001", make_transactions())
        tx = store.transactions("000001")[0]
        assert (
            store.update(
                tx["id"],
                type="sell",
                amount=123.0,
                trade_time="2026-01-03 10:00:00",
            )
            is True
        )
        updated = next(
            item for item in store.transactions("000001") if item["id"] == tx["id"]
        )
        assert (updated["type"], updated["amount"]) == ("sell", 123.0)
        assert updated["trade_time"] == "2026-01-03 10:00:00"
        assert (
            store.update(
                9999,
                type="buy",
                amount=1.0,
                trade_time="2026-01-03 10:00:00",
            )
            is False
        )
