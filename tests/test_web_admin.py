"""网页端管理功能：配置、后台同步任务、删除数据。"""

from __future__ import annotations

import io
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from fund_fetcher.config import AppConfig, load_config
from fund_fetcher.models import FundInfo, NavPoint
from fund_fetcher.ocr import OcrUnavailable
from fund_fetcher.sources import REGISTRY
from fund_fetcher.sources.base import Source
from fund_fetcher.storage import SourceStore
from fund_fetcher.webapp import create_app


class FakeSource(Source):
    name = "fake"
    display_name = "测试数据源"
    supports_change_pct = True

    def iter_nav(self, code: str, *, since=None, until=None, stop_when=None):
        yield [NavPoint(code, "2026-11-28", "1.0000"), NavPoint(code, "2026-12-01", "1.0200")]

    def fetch_info(self, code: str) -> FundInfo:
        return FundInfo(code=code, source=self.name, name="测试基金")


class SlowSource(FakeSource):
    name = "slow"
    started = threading.Event()
    release = threading.Event()

    def iter_nav(self, code: str, *, since=None, until=None, stop_when=None):
        type(self).started.set()
        type(self).release.wait(10)
        yield [NavPoint(code, "2026-12-01", "1.0000")]


def _wait_job(client, timeout: float = 10.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = client.get("/api/jobs/current").get_json()
        if job and job["status"] != "running":
            return job
        time.sleep(0.05)
    raise AssertionError("同步任务超时未结束")


def test_config_snapshot(tmp_path: Path) -> None:
    cfg = AppConfig(funds=["000001"], sources=["eastmoney"], data_dir=tmp_path)
    with create_app(cfg).test_client() as client:
        payload = client.get("/api/config").get_json()
        assert payload["funds"] == ["000001"]
        assert payload["sources"] == ["eastmoney"]
        assert payload["active_source"] == "eastmoney"
        assert payload["http"]["workers"] >= 1
        assert payload["incremental"]["overlap_days"] >= 0
        storage = {item["name"]: item for item in payload["storage"]}
        assert storage["eastmoney"]["exists"] is False


def test_settings_active_source(tmp_path: Path) -> None:
    cfg = AppConfig(funds=["000001"], sources=["eastmoney"], data_dir=tmp_path)
    with create_app(cfg).test_client() as client:
        assert client.get("/api/settings").get_json()["active_source"] == "eastmoney"

        response = client.put("/api/settings", json={"active_source": "danjuan"})
        assert response.status_code == 200
        assert client.get("/api/settings").get_json()["active_source"] == "danjuan"
        assert client.get("/api/config").get_json()["active_source"] == "danjuan"

        assert client.put("/api/settings", json={"active_source": "nope"}).status_code == 400

    saved = (tmp_path / "settings.json").read_text(encoding="utf-8")
    assert "danjuan" in saved


def test_update_fund_pool_keeps_comments(tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    config_path.write_text(
        "# 顶部注释\nfunds:\n  - \"000001\"\n  # 我的备注\n  - \"110022\"\n\n"
        "# 数据源\nsources:\n  - eastmoney\n",
        encoding="utf-8",
    )
    cfg = load_config(config_path)
    with create_app(cfg).test_client() as client:
        response = client.put("/api/config/funds", json={"funds": ["161725", "000001"]})
        assert response.status_code == 200
        assert response.get_json()["funds"] == ["161725", "000001"]

    text = config_path.read_text(encoding="utf-8")
    assert "# 顶部注释" in text
    assert "# 我的备注" in text
    assert "# 数据源" in text
    assert "- \"161725\"" in text
    assert "- \"110022\"" not in text
    reloaded = load_config(config_path)
    assert reloaded.funds == ["161725", "000001"]
    assert (tmp_path / "config.yaml.bak").exists()


def test_update_fund_pool_rejects_bad_code(tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    config_path.write_text("funds: []\n", encoding="utf-8")
    cfg = load_config(config_path)
    with create_app(cfg).test_client() as client:
        response = client.put("/api/config/funds", json={"funds": ["12345"]})
        assert response.status_code == 400


def test_sync_job_runs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    cfg = AppConfig(funds=["000001"], sources=["fake"], data_dir=tmp_path)
    with create_app(cfg).test_client() as client:
        response = client.post(
            "/api/sync", json={"mode": "full", "codes": ["000001"], "sources": ["fake"]}
        )
        assert response.status_code == 202
        job = _wait_job(client)
        assert job["status"] == "done"
        assert job["summary"]["ok"] == 1
        assert job["completed"] == job["total"] == 1

        store = SourceStore(tmp_path / "fake.db", "fake")
        try:
            assert store.nav_count("000001") == 2
            assert (store.get_fund("000001") or {}).get("name") == "测试基金"
        finally:
            store.close()


def test_sync_job_conflict_and_cancel(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(REGISTRY, "slow", SlowSource)
    SlowSource.started = threading.Event()
    SlowSource.release = threading.Event()
    cfg = AppConfig(funds=["000001"], sources=["slow"], data_dir=tmp_path)
    with create_app(cfg).test_client() as client:
        first = client.post(
            "/api/sync", json={"mode": "full", "codes": ["000001"], "sources": ["slow"]}
        )
        assert first.status_code == 202
        assert SlowSource.started.wait(5)

        second = client.post(
            "/api/sync", json={"mode": "full", "codes": ["000001"], "sources": ["slow"]}
        )
        assert second.status_code == 409

        cancel = client.post("/api/jobs/cancel")
        assert cancel.status_code == 200
        assert cancel.get_json()["cancelled"] is True

        SlowSource.release.set()
        job = _wait_job(client)
        assert job["status"] == "cancelled"


def test_delete_fund_data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    cfg = AppConfig(funds=["000001"], sources=["fake"], data_dir=tmp_path)
    with SourceStore(tmp_path / "fake.db", "fake") as store:
        store.upsert_nav([NavPoint("000001", "2026-12-01", "1.0200")])
        store.upsert_fund(FundInfo(code="000001", source="fake", name="测试基金"))
        store.set_state(
            "000001", latest_date="2026-12-01", mode="full", status="ok", row_count=1
        )

    with create_app(cfg).test_client() as client:
        response = client.delete("/api/fund/fake/000001")
        assert response.status_code == 200
        assert response.get_json()["deleted"]["nav"] == 1

        assert client.delete("/api/fund/fake/000001").status_code == 404
        assert client.delete("/api/fund/000001").status_code == 404

    with SourceStore(tmp_path / "fake.db", "fake") as store:
        assert store.nav_count("000001") == 0
        assert store.get_fund("000001") is None


def test_delete_all_sources(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    cfg = AppConfig(funds=["000001"], sources=["fake"], data_dir=tmp_path)
    with SourceStore(tmp_path / "fake.db", "fake") as store:
        store.upsert_nav([NavPoint("000001", "2026-12-01", "1.0200")])

    with create_app(cfg).test_client() as client:
        response = client.delete("/api/fund/000001")
        assert response.status_code == 200
        assert "fake" in response.get_json()["sources"]


@pytest.fixture()
def portfolio_client(tmp_path: Path):
    cfg = AppConfig(funds=["000001"], sources=["eastmoney"], data_dir=tmp_path)
    with SourceStore(tmp_path / "eastmoney.db", "eastmoney") as store:
        store.upsert_nav(
            [
                NavPoint("000001", "2026-01-02", "1.0000"),
                NavPoint("000001", "2026-01-05", "1.1000"),
                NavPoint("000001", "2026-01-06", "1.2000"),
            ]
        )
        store.upsert_fund(FundInfo(code="000001", source="eastmoney", name="测试基金"))
    app = create_app(cfg)
    with app.test_client() as client:
        yield client


def _portfolio_transactions() -> dict:
    return {
        "code": "000001",
        "transactions": [
            {"type": "buy", "amount": 1000, "trade_time": "2026-01-02 10:00:00", "source": "manual"},
            {"type": "buy", "amount": 1100, "trade_time": "2026-01-05 14:00:00", "source": "manual"},
            {"type": "sell", "amount": 600, "trade_time": "2026-01-06 10:00:00", "source": "manual"},
        ],
    }


def test_portfolio_api_flow(portfolio_client) -> None:
    client = portfolio_client
    response = client.post("/api/portfolio/transactions", json=_portfolio_transactions())
    assert response.status_code == 200
    assert response.get_json()["saved"] == 3

    duplicate = client.post("/api/portfolio/transactions", json=_portfolio_transactions())
    assert duplicate.get_json()["skipped"] == 3

    detail = client.get("/api/portfolio/000001").get_json()
    assert detail["name"] == "测试基金"
    assert detail["source"] == "eastmoney"
    assert detail["holdings"]["shares"] == 1500.0
    assert detail["holdings"]["profit"] == 225.0
    assert len(detail["transactions"]) == 3
    assert detail["transactions"][0]["nav"] == 1.0

    listed = client.get("/api/portfolio").get_json()
    assert listed["items"][0]["code"] == "000001"
    assert listed["items"][0]["holdings"]["market_value"] == 1800.0

    tx_id = detail["transactions"][0]["id"]
    assert client.delete(f"/api/portfolio/transaction/{tx_id}").status_code == 200
    assert client.delete(f"/api/portfolio/transaction/{tx_id}").status_code == 404
    assert client.delete("/api/portfolio/000001").get_json()["deleted"] == 2
    assert client.get("/api/portfolio").get_json()["items"] == []


def test_csv_source_and_date_only_time_are_kept(portfolio_client) -> None:
    client = portfolio_client
    response = client.post(
        "/api/portfolio/transactions",
        json={
            "code": "000001",
            "transactions": [
                {"type": "buy", "amount": 500, "trade_time": "2026-01-02", "source": "csv"},
            ],
        },
    )
    assert response.status_code == 200
    detail = client.get("/api/portfolio/000001").get_json()
    assert detail["transactions"][0]["source"] == "csv"
    assert detail["transactions"][0]["trade_time"] == "2026-01-02 00:00:00"


def test_cancelled_transactions_are_ignored_by_api(portfolio_client) -> None:
    client = portfolio_client
    response = client.post(
        "/api/portfolio/transactions",
        json={
            "code": "000001",
            "transactions": [
                {"type": "buy", "amount": 1000, "trade_time": "2026-01-02 10:00:00", "status": "cancelled"},
                {"type": "buy", "amount": 1100, "trade_time": "2026-01-05 14:00:00", "status": "ok"},
            ],
        },
    )
    assert response.status_code == 200
    assert response.get_json() == {"saved": 1, "skipped": 0, "ignored": 1, "total": 2}
    detail = client.get("/api/portfolio/000001").get_json()
    assert len(detail["transactions"]) == 1
    assert detail["holdings"]["shares"] == 1000.0


def test_portfolio_import_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = AppConfig(funds=["000001"], sources=["eastmoney"], data_dir=tmp_path)
    with SourceStore(tmp_path / "eastmoney.db", "eastmoney") as store:
        store.upsert_fund(FundInfo(code="000001", source="eastmoney", name="测试基金"))

    monkeypatch.setattr(
        "fund_fetcher.webapp.extract_transactions",
        lambda path: {
            "records": [
                {
                    "type": "buy",
                    "amount": 1000.0,
                    "trade_time": "2026-01-02 10:00:00",
                    "status": "ok",
                    "name": "测试基金",
                },
                {
                    "type": "buy",
                    "amount": 2000.0,
                    "trade_time": "2026-01-03 10:00:00",
                    "status": "cancelled",
                    "name": "测试基金",
                },
            ],
            "detected_name": "测试基金",
            "cancelled": 1,
            "elapsed": 1.0,
        },
    )

    with create_app(cfg).test_client() as client:
        response = client.post(
            "/api/portfolio/import",
            data={"file": (io.BytesIO(b"fake-image"), "shot.png")},
            content_type="multipart/form-data",
        )
        assert response.status_code == 200
        payload = response.get_json()
        assert payload["detected_name"] == "测试基金"
        assert payload["candidates"][0]["code"] == "000001"
        assert len(payload["records"]) == 1
        assert payload["ignored"] == 1

        assert (
            client.post(
                "/api/portfolio/import", data={}, content_type="multipart/form-data"
            ).status_code
            == 400
        )


def test_portfolio_import_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = AppConfig(funds=["000001"], sources=["eastmoney"], data_dir=tmp_path)

    def boom(path):
        raise OcrUnavailable("截图识别需要 paddleocr")

    monkeypatch.setattr("fund_fetcher.webapp.extract_transactions", boom)

    with create_app(cfg).test_client() as client:
        response = client.post(
            "/api/portfolio/import",
            data={"file": (io.BytesIO(b"fake-image"), "shot.png")},
            content_type="multipart/form-data",
        )
        assert response.status_code == 503
        assert "paddleocr" in response.get_json()["error"]
