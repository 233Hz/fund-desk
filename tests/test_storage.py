"""SQLite 存储层：幂等、去重、补算。"""

from __future__ import annotations

from pathlib import Path

from fund_fetcher.models import FundInfo, NavPoint
from fund_fetcher.storage import SourceStore


def make_store(tmp_path: Path, source: str = "eastmoney") -> SourceStore:
    return SourceStore(tmp_path / f"{source}.db", source)


def test_upsert_is_idempotent(tmp_path: Path) -> None:
    points = [
        NavPoint("000001", "2026-11-28", "1.0200", "3.6000", "0.50"),
        NavPoint("000001", "2026-11-27", "1.0150", "3.5880", "1.50"),
    ]
    with make_store(tmp_path) as store:
        assert store.upsert_nav(points) == (2, 0)
        assert store.upsert_nav(points) == (0, 2)
        assert store.nav_count("000001") == 2
        assert store.latest_date("000001") == "2026-11-28"
        assert store.earliest_date("000001") == "2026-11-27"


def test_upsert_dedupes_within_batch(tmp_path: Path) -> None:
    points = [
        NavPoint("000001", "2026-11-28", "1.0200"),
        NavPoint("000001", "2026-11-28", "1.0300"),  # 后写优先
    ]
    with make_store(tmp_path) as store:
        inserted, _ = store.upsert_nav(points)
        assert inserted == 1
        rows = store.fetch_nav("000001")
        assert rows[0]["nav"] == "1.0300"


def test_upsert_does_not_wipe_change_pct(tmp_path: Path) -> None:
    with make_store(tmp_path) as store:
        store.upsert_nav([NavPoint("000001", "2026-11-28", "1.0200", None, "0.50")])
        store.upsert_nav([NavPoint("000001", "2026-11-28", "1.0200", None, None)])
        rows = store.fetch_nav("000001")
        assert rows[0]["change_pct"] == "0.50"


def test_fill_missing_change_pct(tmp_path: Path) -> None:
    with make_store(tmp_path, "sina") as store:
        store.upsert_nav(
            [
                NavPoint("000001", "2026-11-26", "1.0000"),
                NavPoint("000001", "2026-11-27", "1.1000"),
                NavPoint("000001", "2026-11-28", "0.9900"),
            ]
        )
        assert store.fill_missing_change_pct("000001") == 2
        rows = {row["date"]: row["change_pct"] for row in store.fetch_nav("000001")}
        assert rows["2026-11-26"] is None  # 第一天没有前值
        assert rows["2026-11-27"] == "10.00"
        assert rows["2026-11-28"] == "-10.00"
        # 再跑一次不应重复覆盖
        assert store.fill_missing_change_pct("000001") == 0


def test_fund_quotes_returns_latest_and_spark(tmp_path: Path) -> None:
    with make_store(tmp_path, "sina") as store:
        store.upsert_nav(
            [
                NavPoint("000001", "2026-11-26", "1.0000"),
                NavPoint("000001", "2026-11-27", "1.1000"),
                NavPoint("000001", "2026-11-28", "0.9900"),
            ]
        )
        quote = store.fund_quotes(points=2)["000001"]
        assert quote["latest"] == "2026-11-28"
        assert quote["latest_nav"] == "0.9900"
        # 最近两个交易日补算日涨跌，净值点按时间正序返回
        assert quote["change_pct"] == "-10.00"
        assert quote["spark"] == ["1.1000", "0.9900"]


def test_fund_upsert_merges_nulls(tmp_path: Path) -> None:
    with make_store(tmp_path) as store:
        store.upsert_fund(
            FundInfo(code="000001", source="eastmoney", name="华夏成长", manager="张三")
        )
        store.upsert_fund(
            FundInfo(code="000001", source="eastmoney", name=None, risk_level="4")
        )
        fund = store.get_fund("000001")
        assert fund is not None
        assert fund["name"] == "华夏成长"  # 旧值不被 NULL 覆盖
        assert fund["manager"] == "张三"
        assert fund["risk_level"] == "4"


def test_sources_are_physically_separated(tmp_path: Path) -> None:
    with make_store(tmp_path, "eastmoney") as store:
        store.upsert_nav([NavPoint("000001", "2026-11-28", "1.0200")])
    with make_store(tmp_path, "danjuan") as store:
        store.upsert_nav([NavPoint("000001", "2026-11-28", "9.9999")])

    assert (tmp_path / "eastmoney.db").exists()
    assert (tmp_path / "danjuan.db").exists()

    with make_store(tmp_path, "eastmoney") as store:
        assert store.fetch_nav("000001")[0]["nav"] == "1.0200"
    with make_store(tmp_path, "danjuan") as store:
        assert store.fetch_nav("000001")[0]["nav"] == "9.9999"


def test_state_roundtrip(tmp_path: Path) -> None:
    with make_store(tmp_path) as store:
        store.set_state(
            "000001",
            latest_date="2026-11-28",
            mode="incremental",
            status="ok",
            row_count=2,
            error=None,
            note="预期最新交易日 2026-12-01 尚未更新",
        )
        state = store.get_state("000001")
        assert state is not None
        assert state["latest_date"] == "2026-11-28"
        assert state["last_status"] == "ok"
        assert state["row_count"] == 2
        assert "尚未更新" in state["pending_note"]
