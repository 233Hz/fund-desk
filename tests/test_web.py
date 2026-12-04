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


def test_pick_fund_candidate() -> None:
    from fund_fetcher.sources.eastmoney import pick_fund_candidate

    picked = pick_fund_candidate(
        "华夏中证动漫游戏ETF联接C",
        [
            {"code": "012728", "name": "国泰中证动漫游戏ETF联接A"},
            {"code": "012768", "name": "华夏中证动漫游戏ETF发起式联接A"},
            {"code": "012769", "name": "华夏中证动漫游戏ETF发起式联接C"},
        ],
    )
    assert picked == {"code": "012769", "name": "华夏中证动漫游戏ETF发起式联接C"}


def test_nav_on_picks_confirmation_date(monkeypatch) -> None:
    from fund_fetcher.config import HttpConfig
    from fund_fetcher.http import HttpClient
    from fund_fetcher.sources.eastmoney import EastmoneySource

    source = EastmoneySource(HttpClient(HttpConfig()))
    rows = [
        {"FSRQ": "2026-11-06", "DWJZ": "1.1287"},
        {"FSRQ": "2026-05-13", "DWJZ": "1.3853"},
        {"FSRQ": "2026-05-12", "DWJZ": "1.3687"},
        {"FSRQ": "2026-05-11", "DWJZ": "1.3913"},
    ]
    captured = {}

    def fake_request(code, url, params, *, attempts=3):
        captured.update(params)
        return {"Data": {"LSJZList": rows}}

    monkeypatch.setattr(source, "_request", fake_request)
    try:
        point = source.nav_on("012769", "2026-05-11")
        assert point is not None
        assert (point.date, point.nav) == ("2026-05-11", "1.3913")
        assert captured["startDate"] == "2026-05-11"
        assert captured["endDate"] == "2026-05-25"

        after = source.nav_on("012769", "2026-05-11", after_close=True)
        assert after is not None
        assert after.date == "2026-05-12"
    finally:
        source.http.close()


def test_index_injects_cloud_config(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "anon-test-key")
    cfg = AppConfig(funds=["000001"], sources=["eastmoney"], data_dir=tmp_path)
    app = create_app(cfg)
    html = app.test_client().get("/").get_data(as_text=True)
    assert "example.supabase.co" in html
    assert "anon-test-key" in html
    assert "FUND_STATIC" not in html


def test_update_transaction_api(client) -> None:
    response = client.post(
        "/api/portfolio/transactions",
        json={
            "code": "000001",
            "transactions": [
                {
                    "type": "buy",
                    "amount": 1000.0,
                    "trade_time": "2026-12-01 10:00:00",
                    "status": "ok",
                    "source": "manual",
                }
            ],
        },
    )
    assert response.status_code == 200
    detail = client.get("/api/portfolio/000001").get_json()
    tx = detail["transactions"][0]
    assert tx["amount"] == 1000.0

    response = client.put(
        f"/api/portfolio/transaction/{tx['id']}",
        json={"type": "buy", "amount": 1500.0, "trade_time": "2026-12-01 11:00:00"},
    )
    assert response.status_code == 200
    detail = client.get("/api/portfolio/000001").get_json()
    assert detail["transactions"][0]["amount"] == 1500.0
    assert detail["transactions"][0]["trade_time"] == "2026-12-01 11:00:00"
    assert detail["holdings"]["invested"] == 1500.0

    response = client.put(
        f"/api/portfolio/transaction/{tx['id']}",
        json={"type": "sell", "amount": -1, "trade_time": "2026-12-01 11:00:00"},
    )
    assert response.status_code == 400

    response = client.put(
        "/api/portfolio/transaction/9999",
        json={"type": "buy", "amount": 1, "trade_time": "2026-12-01 11:00:00"},
    )
    assert response.status_code == 404


def test_ocr_import_matches_fund_name(client, monkeypatch) -> None:
    import io

    import fund_fetcher.webapp as webapp

    monkeypatch.setattr(
        webapp,
        "extract_transactions",
        lambda path: {
            "records": [
                {
                    "type": "buy",
                    "amount": 1000.0,
                    "trade_time": "2026-12-01 10:00:00",
                    "status": "ok",
                    "name": "华夏成长混合发起式C",
                }
            ],
            "detected_name": "华夏成长混合发起式C",
            "cancelled": 0,
        },
    )
    response = client.post(
        "/api/portfolio/import",
        data={"file": (io.BytesIO(b"fake"), "shot.png")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 200
    payload = response.get_json()
    # 「发起式」等展示差异不应影响候选匹配
    assert payload["candidates"][0]["code"] == "000001"
    assert payload["records"][0]["amount"] == 1000.0


def test_ocr_import_searches_eastmoney_when_local_missing(client, monkeypatch) -> None:
    import io

    import fund_fetcher.webapp as webapp
    from fund_fetcher.sources.eastmoney import EastmoneySource

    monkeypatch.setattr(
        webapp,
        "extract_transactions",
        lambda path: {
            "records": [
                {
                    "type": "buy",
                    "amount": 500.0,
                    "trade_time": "2026-12-01 10:00:00",
                    "status": "ok",
                    "name": "测试新基金C",
                }
            ],
            "detected_name": "测试新基金C",
            "cancelled": 0,
        },
    )
    monkeypatch.setattr(
        EastmoneySource,
        "search_funds",
        lambda self, keyword: [
            {"code": "019052", "name": "测试新基金C", "company": "测试基金"},
        ],
    )
    response = client.post(
        "/api/portfolio/import",
        data={"file": (io.BytesIO(b"fake"), "shot.png")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 200
    payload = response.get_json()
    # 本地基金池没有这只基金时，回退到天天基金搜索，避免手动填代码
    assert payload["candidates"][0]["code"] == "019052"


def test_convert_amount(client, monkeypatch) -> None:
    from fund_fetcher.sources.eastmoney import EastmoneySource

    monkeypatch.setattr(
        EastmoneySource,
        "search_funds",
        lambda self, keyword: [
            {"code": "012768", "name": "华夏中证动漫游戏ETF发起式联接A", "company": "华夏基金"},
            {"code": "012769", "name": "华夏中证动漫游戏ETF发起式联接C", "company": "华夏基金"},
        ],
    )
    monkeypatch.setattr(
        EastmoneySource,
        "nav_on",
        lambda self, code, date, after_close=False: NavPoint(
            code, "2026-05-11", "1.3913", None, "-1.34"
        ),
    )
    response = client.post(
        "/api/portfolio/convert-amount",
        json={
            "source_name": "华夏中证动漫游戏ETF联接C",
            "shares": 7878.02,
            "trade_time": "2026-05-11 13:39:04",
            "target_code": "000001",
        },
    )
    assert response.status_code == 200
    payload = response.get_json()
    assert payload["code"] == "012769"
    assert payload["name"] == "华夏中证动漫游戏ETF发起式联接C"
    assert payload["nav"] == "1.3913"
    assert payload["nav_date"] == "2026-05-11"
    assert payload["shares"] == 7878.02
    assert payload["amount"] == pytest.approx(10960.69)
    # 转出、转入都是华夏基金：普通转换，金额可直接用
    assert payload["company"] == "华夏基金"
    assert payload["target_company"] == "华夏基金"
    assert payload["same_company"] is True

    # 未提供目标基金（或跨公司）时不能假定金额精确
    response = client.post(
        "/api/portfolio/convert-amount",
        json={
            "source_name": "华夏中证动漫游戏ETF联接C",
            "shares": 7878.02,
            "trade_time": "2026-05-11 13:39:04",
            "target_code": "019052",
        },
    )
    assert response.status_code == 200
    assert response.get_json()["same_company"] is False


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
