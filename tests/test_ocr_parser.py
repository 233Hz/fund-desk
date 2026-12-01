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
