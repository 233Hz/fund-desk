"""网页 API 的离线测试（Flask test client，不启动服务器）。"""

from __future__ import annotations

from pathlib import Path

import pytest

from fund_fetcher.config import AppConfig
from fund_fetcher.models import FundInfo, NavPoint
from fund_fetcher.storage import SourceStore
from fund_fetcher.webapp import create_app


@pytest.fixture()
def client(tmp_path: Path):
    with SourceStore(tmp_path / "eastmoney.db", "eastmoney") as store:
        store.upsert_nav(
            [
                NavPoint("000001", "2026-11-27", "1.0150", "3.5880", "1.50"),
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
                company="华夏基金",
                manager="郑晓辉",
                scale="29.19",
            )
        )
        store.set_state(
            "000001",
            latest_date="2026-12-01",
            mode="full",
            status="ok",
            row_count=3,
        )

    with SourceStore(tmp_path / "danjuan.db", "danjuan") as store:
        store.upsert_nav(
            [
                NavPoint("000001", "2026-11-30", "1.0820", None, "6.60"),
                NavPoint("000001", "2026-12-01", "1.0460", None, "-3.33"),
            ]
        )

    cfg = AppConfig(
        funds=["000001"], sources=["eastmoney", "danjuan"], data_dir=tmp_path
    )
    app = create_app(cfg)
    app.config.update(TESTING=True)
    with app.test_client() as test_client:
        yield test_client


def test_index_page(client) -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert "基金数据台" in response.get_data(as_text=True)


def test_overview(client) -> None:
    payload = client.get("/api/overview").get_json()
    assert payload["totals"]["sources"] == 2
    assert payload["totals"]["funds"] == 1
    assert payload["totals"]["rows"] == 5
    sources = {item["name"]: item for item in payload["sources"]}
    assert sources["eastmoney"]["available"] is True
    fund = sources["eastmoney"]["funds"][0]
    assert fund["status"] == "正常"
    assert fund["latest_nav"] == "1.0460"
    assert fund["change_pct"] == "-3.33"
    assert fund["spark"] == ["1.0150", "1.0820", "1.0460"]
    assert payload["pool"] == ["000001"]
    # 蛋卷只有净值、没有基础信息行时，名称应为 None 交给前端兜底
    assert sources["danjuan"]["funds"][0]["name"] is None
    assert sources["sina"]["available"] is False


def test_fund_detail(client) -> None:
    payload = client.get("/api/fund/eastmoney/000001").get_json()
    assert payload["info"]["name"] == "华夏成长混合"
    assert payload["latest"]["nav"] == "1.0460"
    assert payload["stats"]["rows"] == 3
    assert payload["state"]["last_status"] == "ok"


def test_nav_range_filter(client) -> None:
    payload = client.get("/api/nav/eastmoney/000001?start=2026-11-30").get_json()
    assert payload["count"] == 2
    assert payload["rows"][0][0] == "2026-11-30"


def test_compare(client) -> None:
    payload = client.get("/api/compare?code=000001").get_json()
    assert payload["baseline"] == "eastmoney"
    assert [item["source"] for item in payload["sources"]] == ["eastmoney", "danjuan"]
    # 静态导出的 compare/<code>.json 依赖这个路径形式
    same = client.get("/api/compare/000001").get_json()
    assert same["baseline"] == payload["baseline"]
    assert same["sources"] == payload["sources"]
    danjuan = payload["sources"][1]
    assert danjuan["vs_baseline"]["compared"] == 2
    assert danjuan["vs_baseline"]["max_diff_pct"] == 0.0


def test_status(client) -> None:
    payload = client.get("/api/status").get_json()
    eastmoney = next(item for item in payload["sources"] if item["name"] == "eastmoney")
    assert eastmoney["states"][0]["status"] == "正常"
    assert eastmoney["states"][0]["name"] == "华夏成长混合"


def test_export_csv(client) -> None:
    response = client.get("/api/export/eastmoney/000001.csv")
    assert response.status_code == 200
    text = response.get_data().decode("utf-8")
    assert text.startswith("\ufeff")
    assert "单位净值" in text
    assert "2026-12-01" in text


def test_errors(client) -> None:
    assert client.get("/api/fund/eastmoney/12345").status_code == 400
    assert client.get("/api/fund/nope/000001").status_code == 404
    assert client.get("/api/fund/eastmoney/999999").status_code == 404
    response = client.get("/api/fund/eastmoney/999999")
    assert response.get_json()["error"]


def test_search(client) -> None:
    payload = client.get("/api/search?q=华夏").get_json()
    assert any(item["code"] == "000001" for item in payload["results"])
    assert client.get("/api/search?q=").get_json()["results"] == []
