"""配置解析与校验。"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from fund_fetcher.config import (
    ConfigError,
    load_config,
    load_env_file,
    normalize_code,
    parse_code_list,
)


def test_load_env_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text(
        "# comment\nFOO=bar\nQUOTED='x y'\nEXISTING=new\n", encoding="utf-8"
    )
    monkeypatch.delenv("FOO", raising=False)
    monkeypatch.delenv("QUOTED", raising=False)
    monkeypatch.setenv("EXISTING", "keep")
    load_env_file(env_file)
    assert os.environ["FOO"] == "bar"
    assert os.environ["QUOTED"] == "x y"
    assert os.environ["EXISTING"] == "keep"


def test_normalize_leading_zero_int() -> None:
    # YAML 会把未加引号的 000001 解析成整数 1
    assert normalize_code(1) == "000001"
    assert normalize_code("110022") == "110022"


@pytest.mark.parametrize("bad", ["12345", "1234567", "abc123", "", None, True])
def test_normalize_code_rejects_invalid(bad: object) -> None:
    with pytest.raises(ConfigError):
        normalize_code(bad)


def test_parse_code_list_dedup_and_order() -> None:
    assert parse_code_list("110022, 000001，110022") == ["110022", "000001"]
    assert parse_code_list([1, "000003"]) == ["000001", "000003"]
    assert parse_code_list(None) == []


def test_load_config_relative_data_dir(tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    config_path.write_text(
        "funds:\n  - '000001'\n  - 110022\nsources: [eastmoney]\n"
        "data_dir: ./mydata\nhttp:\n  retries: 1\nincremental:\n  overlap_days: 3\n",
        encoding="utf-8",
    )
    cfg = load_config(config_path)
    assert cfg.funds == ["000001", "110022"]
    assert cfg.sources == ["eastmoney"]
    assert cfg.data_dir == (tmp_path / "mydata").resolve()
    assert cfg.http.retries == 1
    assert cfg.http.timeout == 20  # 默认值保留
    assert cfg.incremental.overlap_days == 3


def test_load_config_missing_file(tmp_path: Path) -> None:
    with pytest.raises(ConfigError):
        load_config(tmp_path / "nope.yaml")


def test_load_config_rejects_bad_code(tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    config_path.write_text("funds: ['12345']\n", encoding="utf-8")
    with pytest.raises(ConfigError):
        load_config(config_path)
