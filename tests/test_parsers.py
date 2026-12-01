"""数据源解析逻辑（使用真实响应快照，离线运行）。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from fund_fetcher.sources.danjuan import (
    parse_info_payload as danjuan_info,
    parse_nav_item as danjuan_nav,
    parse_scale,
)
from fund_fetcher.sources.eastmoney import (
    parse_info_html,
    parse_info_payload as eastmoney_info,
    parse_nav_item as eastmoney_nav,
)
from fund_fetcher.sources.sina import (
    parse_info_payload as sina_info,
    parse_nav_item as sina_nav,
)

FIXTURES = Path(__file__).parent / "fixtures"


def load(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


# ------------------------------------------------------------------ eastmoney
def test_eastmoney_nav_mapping() -> None:
    items = load("eastmoney_nav.json")["Data"]["LSJZList"]
    point = eastmoney_nav("000001", items[0])
    assert point is not None
    assert point.code == "000001"
    assert point.date == items[0]["FSRQ"]
    assert point.nav == items[0]["DWJZ"]
    assert point.acc_nav == items[0]["LJJZ"]
    assert point.change_pct == items[0]["JZZZL"]


def test_eastmoney_nav_skips_empty_nav() -> None:
    item = {"FSRQ": "2026-11-28", "DWJZ": "", "LJJZ": "3.5", "JZZZL": "--"}
    assert eastmoney_nav("000001", item) is None


def test_eastmoney_info_mapping() -> None:
    datas = load("eastmoney_info.json")["Datas"]
    info = eastmoney_info("000001", datas)
    assert info.source == "eastmoney"
    assert info.name == datas["SHORTNAME"]
    assert info.company == datas["JJGS"]
    assert info.risk_level == datas["RISKLEVEL"]
    assert info.found_date == "2001-12-18"
    assert info.scale == f"{float(datas['ENDNAV']) / 1e8:.2f}"
    assert info.scale_date == datas["FEGMRQ"]
    assert datas["SGZT"] in (info.status or "")


def test_eastmoney_info_html_mapping() -> None:
    page = (FIXTURES / "eastmoney_info.html").read_text(encoding="utf-8")
    info = parse_info_html("000001", page)
    assert info.name == "华夏成长混合"
    assert info.full_name == "华夏成长证券投资基金"
    assert info.fund_type == "混合型-灵活"
    assert info.company == "华夏基金"
    assert "郑晓辉" in (info.manager or "")
    assert info.found_date == "2001-12-18"
    assert info.scale == "29.19"
    assert info.scale_date == "2026-09-30"


def test_eastmoney_info_html_rejects_unknown_page() -> None:
    with pytest.raises(ValueError):
        parse_info_html("000001", "<html><body>404</body></html>")


# -------------------------------------------------------------------- danjuan
def test_danjuan_nav_mapping() -> None:
    item = load("danjuan_nav.json")["data"]["items"][0]
    point = danjuan_nav("000001", item)
    assert point is not None
    assert point.date == item["date"]
    assert point.nav == item["nav"]
    assert point.change_pct == item["percentage"]
    assert point.acc_nav is None


def test_danjuan_scale() -> None:
    assert parse_scale("29.19亿") == "29.19"
    assert parse_scale("5600万") == "0.56"
    assert parse_scale("--") is None
    assert parse_scale(None) is None


def test_danjuan_info_mapping() -> None:
    data = load("danjuan_info.json")["data"]
    info = danjuan_info("000001", data)
    assert info.name == data["fd_name"]
    assert info.full_name == data["fd_full_name"]
    assert info.company == data["keeper_name"]
    assert info.manager == data["manager_name"]
    assert info.found_date == "2001-12-18"
    assert info.scale == "29.19"


# ---------------------------------------------------------------------- sina
def test_sina_nav_mapping() -> None:
    item = load("sina_nav.json")["result"]["data"]["data"][0]
    point = sina_nav("000001", item)
    assert point is not None
    assert point.date == item["fbrq"][:10]
    assert point.nav == item["jjjz"]
    assert point.acc_nav == item["ljjz"]
    assert point.change_pct is None  # 新浪不提供，由存储层补算


def test_sina_info_mapping() -> None:
    data = load("sina_info.json")["result"]["data"]
    info = sina_info("000001", data)
    assert info.name == data["jjjc"]
    assert info.full_name == data["jjqc"]
    assert info.manager == data["jjjl"]
    assert info.found_date == "2001-12-18"
