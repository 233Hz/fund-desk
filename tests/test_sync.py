"""端到端调度测试：用假数据源验证全量 / 增量 / 失败隔离。"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from fund_fetcher.config import AppConfig
from fund_fetcher.models import FundInfo, NavPoint
from fund_fetcher.sources import REGISTRY
from fund_fetcher.sources.base import Source, StopPredicate
from fund_fetcher.sync import run_info, run_sync
from fund_fetcher.storage import SourceStore


class FakeSource(Source):
    name = "fake"
    display_name = "测试数据源"
    supports_change_pct = True
    page_size = 2

    pages: list[list[NavPoint]] = []
    calls: list[dict[str, object]] = []

    def iter_nav(
        self,
        code: str,
        *,
        since: str | None = None,
        until: str | None = None,
        stop_when: StopPredicate | None = None,
    ) -> Iterator[list[NavPoint]]:
        type(self).calls.append({"code": code, "since": since, "until": until})
        for page in type(self).pages:
            yield page
            if stop_when is not None and stop_when(page):
                return

    def fetch_info(self, code: str) -> FundInfo:
        return FundInfo(code=code, source=self.name, name="测试基金")


class BoomSource(FakeSource):
    name = "boom"
    display_name = "故障数据源"

    def iter_nav(self, code: str, **kwargs: object) -> Iterator[list[NavPoint]]:
        raise RuntimeError("接口炸了")
        yield  # pragma: no cover - 让函数成为生成器


@pytest.fixture()
def cfg(tmp_path: Path) -> AppConfig:
    return AppConfig(funds=["000001"], sources=["fake"], data_dir=tmp_path)


def _nav(code: str, dates: list[str]) -> list[NavPoint]:
    return [NavPoint(code, day, "1.0000") for day in dates]


def test_full_then_incremental(cfg: AppConfig, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    FakeSource.pages = [
        _nav("000001", ["2026-11-30", "2026-11-29"]),
        _nav("000001", ["2026-11-22", "2026-11-21"]),
    ]
    FakeSource.calls = []

    full = run_sync(cfg, ["000001"], ["fake"], mode="full")
    assert full[0].status == "ok"
    assert full[0].inserted == 4
    assert full[0].pages == 2
    assert FakeSource.calls[0]["since"] is None

    FakeSource.calls = []
    incremental = run_sync(cfg, ["000001"], ["fake"], mode="incremental")
    assert incremental[0].status == "ok"
    assert incremental[0].inserted == 0
    # 只有 11-23 之后的两条需要写回，边界外的重复页被裁掉
    assert incremental[0].updated == 2
    # 本地最新 2026-11-30，回补 7 天 -> 2026-11-23
    assert FakeSource.calls[0]["since"] == "2026-11-23"
    assert incremental[0].latest_date == "2026-11-30"


def test_incremental_stops_early_with_zero_overlap(
    cfg: AppConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    cfg.incremental.overlap_days = 0
    FakeSource.pages = [
        _nav("000001", ["2026-11-30", "2026-11-29"]),
        _nav("000001", ["2026-11-22", "2026-11-21"]),
    ]
    FakeSource.calls = []

    run_sync(cfg, ["000001"], ["fake"], mode="full")
    FakeSource.calls = []
    result = run_sync(cfg, ["000001"], ["fake"], mode="incremental")

    assert FakeSource.calls[0]["since"] == "2026-11-30"
    assert result[0].pages == 1  # 第一页已覆盖到本地最新日，立即停止


def test_failure_is_isolated(cfg: AppConfig, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    monkeypatch.setitem(REGISTRY, "boom", BoomSource)
    FakeSource.pages = [_nav("000001", ["2026-11-30"])]
    FakeSource.calls = []

    results = {
        (r.source, r.code): r
        for r in run_sync(cfg, ["000001"], ["fake", "boom"], mode="full")
    }

    assert results[("fake", "000001")].status == "ok"
    assert results[("boom", "000001")].status == "failed"
    assert "接口炸了" in (results[("boom", "000001")].error or "")

    store = SourceStore(cfg.data_dir / "boom.db", "boom")
    try:
        state = store.get_state("000001")
        assert state is not None and state["last_status"] == "failed"
        assert store.nav_count("000001") == 0
    finally:
        store.close()


def test_empty_response_marks_failure(
    cfg: AppConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    FakeSource.pages = []
    FakeSource.calls = []

    result = run_sync(cfg, ["000001"], ["fake"], mode="full")[0]
    assert result.status == "failed"
    assert "未返回任何净值数据" in (result.error or "")


def test_run_info(cfg: AppConfig, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)

    results = run_info(cfg, ["000001"], ["fake"])
    assert results[0].status == "ok"
    assert results[0].name == "测试基金"

    store = SourceStore(cfg.data_dir / "fake.db", "fake")
    try:
        fund = store.get_fund("000001")
        assert fund is not None and fund["name"] == "测试基金"
    finally:
        store.close()


def test_sync_autofills_missing_info(
    cfg: AppConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    FakeSource.pages = [_nav("000001", ["2026-11-30"])]
    FakeSource.calls = []

    result = run_sync(cfg, ["000001"], ["fake"], mode="full")
    assert result[0].status == "ok"

    store = SourceStore(cfg.data_dir / "fake.db", "fake")
    try:
        fund = store.get_fund("000001")
        assert fund is not None and fund["name"] == "测试基金"
    finally:
        store.close()


def test_sync_can_skip_info_autofill(
    cfg: AppConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(REGISTRY, "fake", FakeSource)
    FakeSource.pages = [_nav("000001", ["2026-11-30"])]
    FakeSource.calls = []

    result = run_sync(cfg, ["000001"], ["fake"], mode="full", fill_info=False)
    assert result[0].status == "ok"

    store = SourceStore(cfg.data_dir / "fake.db", "fake")
    try:
        assert store.get_fund("000001") is None
    finally:
        store.close()


def test_unknown_source_rejected(cfg: AppConfig) -> None:
    with pytest.raises(ValueError):
        run_sync(cfg, ["000001"], ["nope"], mode="full")
