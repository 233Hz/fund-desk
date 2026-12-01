"""增量窗口计算与"待更新"提示逻辑。"""

from __future__ import annotations

from datetime import datetime

import pytest

from fund_fetcher.config import ConfigError
from fund_fetcher.models import NavPoint
from fund_fetcher.sync import (
    compute_boundary,
    make_stop_when,
    pending_note,
    validate_window,
)
from fund_fetcher.utils import expected_latest_trading_date

NOW = datetime(2026, 12, 1, 21, 0)  # 周二 21:00，当日净值已发布


def test_full_mode_ignores_local_latest() -> None:
    assert compute_boundary("full", "2026-11-30", 7, None) is None
    assert compute_boundary("full", "2026-11-30", 7, "2020-01-01") == "2020-01-01"


def test_incremental_falls_back_to_full_without_local_data() -> None:
    assert compute_boundary("incremental", None, 7, None) is None
    assert compute_boundary("incremental", None, 7, "2024-01-01") == "2024-01-01"


def test_incremental_uses_overlap_days() -> None:
    assert compute_boundary("incremental", "2026-11-30", 7, None) == "2026-11-23"
    assert compute_boundary("incremental", "2026-11-30", 0, None) == "2026-11-30"
    assert compute_boundary("incremental", "2026-01-03", 7, None) == "2025-12-27"


def test_user_since_overrides_overlap() -> None:
    assert compute_boundary("incremental", "2026-11-30", 7, "2026-01-01") == "2026-01-01"
    assert compute_boundary("incremental", "2026-11-30", 7, "2026-11-28") == "2026-11-28"


def test_unknown_mode() -> None:
    with pytest.raises(ConfigError):
        compute_boundary("whatever", None, 7, None)


def test_stop_when_triggers_on_boundary() -> None:
    stop = make_stop_when("2026-11-23")
    assert stop is not None
    assert stop([NavPoint("000001", "2026-11-29")]) is False
    assert stop([NavPoint("000001", "2026-11-23")]) is True
    assert stop([NavPoint("000001", "2026-11-24"), NavPoint("000001", "2026-11-22")]) is True
    assert make_stop_when(None) is None


def test_validate_window() -> None:
    validate_window(None, None)
    validate_window("2026-01-01", "2026-12-01")
    with pytest.raises(ConfigError):
        validate_window("2026-12-02", "2026-12-01")
    with pytest.raises(ConfigError):
        validate_window("2026/01/01", None)


def test_expected_latest_trading_date() -> None:
    assert expected_latest_trading_date(datetime(2026, 12, 1, 10, 0)).isoformat() == "2026-11-30"
    assert expected_latest_trading_date(datetime(2026, 12, 1, 21, 0)).isoformat() == "2026-12-01"
    assert expected_latest_trading_date(datetime(2026, 12, 6, 12, 0)).isoformat() == "2026-12-04"
    assert expected_latest_trading_date(datetime(2026, 12, 7, 9, 0)).isoformat() == "2026-12-04"


def test_pending_note_is_hint_only() -> None:
    assert pending_note(None, NOW) is None
    assert pending_note("2026-12-01", NOW) is None
    note = pending_note("2026-11-30", NOW)
    assert note is not None and "尚未更新" in note
