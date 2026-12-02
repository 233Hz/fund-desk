"""静态站点导出：不联网、不读取真实 data/。"""

from __future__ import annotations

import json
from pathlib import Path

from fund_fetcher.config import AppConfig
from fund_fetcher.models import FundInfo, NavPoint
from fund_fetcher.static_export import export_site
from fund_fetcher.storage import SourceStore


def test_export_site(tmp_path: Path, monkeypatch) -> None:
    for name in (
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "FUND_SUPABASE_URL",
        "FUND_SUPABASE_ANON_KEY",
    ):
        monkeypatch.delenv(name, raising=False)

    with SourceStore(tmp_path / "eastmoney.db", "eastmoney") as store:
        store.upsert_nav(
            [
                NavPoint("000001", "2026-11-30", "1.0820", "3.6550", "6.60"),
                NavPoint("000001", "2026-12-01", "1.0460", "3.6190", "-3.33"),
            ]
        )
        store.upsert_fund(
            FundInfo(
                code="000001",
                source="eastmoney",
                name="华夏成长混合",
                fund_type="混合型-灵活",
            )
        )
        store.set_state(
            "000001",
            latest_date="2026-12-01",
            mode="full",
            status="ok",
            row_count=2,
        )

    cfg = AppConfig(funds=["000001"], sources=["eastmoney"], data_dir=tmp_path)
    site = tmp_path / "site"
    stats = export_site(cfg, site)

    assert stats["funds"] == 1
    html = (site / "index.html").read_text(encoding="utf-8")
    assert (site / "index.html").exists()
    assert "window.FUND_STATIC = true" in html
    assert 'src="/static/' not in html
    assert (site / "static" / "supabase-config.js").exists()

    overview = json.loads((site / "api" / "overview.json").read_text(encoding="utf-8"))
    assert "data_dir" not in overview
    assert overview["totals"]["funds"] == 1
    assert overview["pool"] == ["000001"]
    fund = overview["sources"][0]["funds"][0]
    assert fund["change_pct"] == "-3.33"
    assert fund["spark"] == ["1.0820", "1.0460"]

    manifest = json.loads((site / "api" / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["funds"] == [
        {"code": "000001", "source": "eastmoney", "name": "华夏成长混合"}
    ]

    nav = json.loads(
        (site / "api" / "nav" / "eastmoney" / "000001.json").read_text(
            encoding="utf-8"
        )
    )
    assert nav["count"] == 2
    assert (site / "api" / "fund" / "eastmoney" / "000001.json").exists()
    assert (site / "api" / "compare" / "000001.json").exists()
    assert (site / "api" / "export" / "eastmoney" / "000001.csv").exists()
    assert not (site / "api" / "portfolio.json").exists()
