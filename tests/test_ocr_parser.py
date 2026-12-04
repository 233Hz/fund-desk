"""OCR 解析逻辑：用真实截图识别出的文本框做离线测试。"""

from __future__ import annotations

import json
from pathlib import Path

from fund_fetcher.ocr import parse_ocr_items

FIXTURE = Path(__file__).parent / "fixtures" / "ocr_transactions.json"


def test_parse_real_screenshot() -> None:
    items = json.loads(FIXTURE.read_text(encoding="utf-8"))
    result = parse_ocr_items(items)

    assert result["detected_name"] == "嘉实中证稀土产业ETF联接C"
    assert len(result["records"]) == 20
    assert result["cancelled"] == 8

    first = result["records"][0]
    assert first["type"] == "buy"
    assert first["amount"] == 10000.0
    assert first["trade_time"] == "2026-11-04 12:43:43"
    assert first["status"] == "ok"

    sells = [record for record in result["records"] if record["type"] == "sell"]
    assert len(sells) == 1
    assert sells[0]["amount"] == 3122.52
    assert sells[0]["trade_time"] == "2026-04-13 12:27:05"

    closed = [record for record in result["records"] if record["status"] == "cancelled"]
    assert all(record["type"] == "buy" for record in closed)


def test_cancelled_markers() -> None:
    items = [
        [50, 0, 120, 20, "买入", 1.0],
        [160, 0, 420, 20, "基金|测试基金", 1.0],
        [900, 0, 1000, 20, "1,000.00元", 1.0],
        [50, 38, 320, 54, "2026-01-02 10:00:00", 1.0],
        [50, 100, 120, 120, "买入", 1.0],
        [160, 100, 420, 120, "基金|测试基金", 1.0],
        [900, 100, 1000, 120, "2,000.00元", 1.0],
        [880, 130, 980, 148, "已撤销", 1.0],
        [50, 160, 320, 176, "2026-01-03 10:00:00", 1.0],
    ]
    result = parse_ocr_items(items)
    assert len(result["records"]) == 2
    assert [record["status"] for record in result["records"]] == ["ok", "cancelled"]


def test_merged_label_and_switch_record() -> None:
    # 真实截图里「买入」标签可能和右侧「基金」粘成「买入基」，转换行只显示转出份额。
    items = [
        [73, 0, 211, 20, "买入基", 0.93],
        [203, 0, 817, 20, "基金|华泰柏瑞科技创新混合", 0.99],
        [941, 0, 1185, 20, "10,000.00元", 1.0],
        [211, 30, 256, 42, "C", 0.97],
        [214, 60, 603, 76, "2026-07-23 14:48:56", 1.0],
        [74, 110, 233, 130, "转换", 1.0],
        [209, 110, 812, 130, "基金|华夏中证动漫游戏ETF", 0.99],
        [968, 110, 1185, 130, "7,878.02份", 0.99],
        [211, 140, 784, 160, "联接C->华泰柏瑞科技创.", 0.96],
        [214, 170, 592, 186, "2026-05-11 13:39:04", 1.0],
        [567, 260, 696, 280, "买入", 1.0],
    ]
    result = parse_ocr_items(items)

    assert len(result["records"]) == 2
    buy, switch = result["records"]
    assert buy["type"] == "buy"
    assert buy["amount"] == 10000.0
    assert buy["trade_time"] == "2026-07-23 14:48:56"

    assert switch["type"] == "convert"
    assert switch["amount"] is None
    assert switch["shares"] == 7878.02
    assert switch["source_name"] == "华夏中证动漫游戏ETF联接C"
    assert switch["target_name"] == "华泰柏瑞科技创"
    assert switch["needs_amount"] is True
    assert switch["trade_time"] == "2026-05-11 13:39:04"
    assert result["detected_name"] == "华泰柏瑞科技创新混合C"
