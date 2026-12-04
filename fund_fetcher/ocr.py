"""支付宝交易截图 OCR：识别买入/卖出流水。

依赖可选的 paddleocr + paddlepaddle；未安装时 ``OcrUnavailable``。
"""

from __future__ import annotations

import logging
import os
import re
import tempfile
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Any, Iterable, Sequence

from PIL import Image

log = logging.getLogger(__name__)

AMOUNT_RE = re.compile(r"^(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})(?:元)?$")
SHARES_RE = re.compile(r"^(\d{1,3}(?:,\d{3})*|\d+)\.(\d{1,2})\s*份$")
DATETIME_RE = re.compile(r"(\d{4})-(\d{2})-(\d{2})\s*(\d{2}:\d{2}:\d{2})")
CHUNK_HEIGHT = 1700
CHUNK_OVERLAP = 120

_engine = None
_engine_lock = threading.Lock()


class OcrUnavailable(RuntimeError):
    """OCR 依赖未安装或初始化失败。"""


def _get_engine():
    global _engine
    if _engine is not None:
        return _engine
    with _engine_lock:
        if _engine is not None:
            return _engine
        os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
        try:
            from paddleocr import PaddleOCR  # type: ignore
        except Exception as exc:  # noqa: BLE001 - 依赖缺失或环境损坏
            raise OcrUnavailable(
                "截图识别需要 paddleocr 与 paddlepaddle，请先安装："
                "pip install paddleocr paddlepaddle"
            ) from exc

        logging.getLogger("paddleocr").setLevel(logging.ERROR)
        logging.getLogger("paddlex").setLevel(logging.ERROR)
        try:
            _engine = PaddleOCR(
                lang="ch",
                use_doc_orientation_classify=False,
                use_doc_unwarping=False,
                use_textline_orientation=False,
                enable_mkldnn=False,
                text_detection_model_name="PP-OCRv5_mobile_det",
                text_recognition_model_name="PP-OCRv5_mobile_rec",
            )
        except Exception as exc:  # noqa: BLE001
            raise OcrUnavailable(f"OCR 引擎初始化失败：{exc}") from exc
    return _engine


def _payload(item: Any) -> dict[str, Any]:
    if hasattr(item, "res") and isinstance(item.res, dict):
        return item.res
    if isinstance(item, dict):
        return item.get("res", item)
    data = getattr(item, "json", None)
    if isinstance(data, dict):
        return data.get("res", data)
    return {}


def _ocr_image(path: Path) -> list[list[Any]]:
    engine = _get_engine()
    image = Image.open(path).convert("RGB")
    width, height = image.size
    items: list[list[Any]] = []
    with tempfile.TemporaryDirectory(prefix="fund-ocr-") as folder:
        top = 0
        while top < height:
            bottom = min(top + CHUNK_HEIGHT, height)
            chunk_path = Path(folder) / f"chunk-{top}.png"
            image.crop((0, top, width, bottom)).save(chunk_path)
            result = engine.predict(str(chunk_path))
            payload = _payload(result[0]) if result else {}
            for box, text, score in zip(
                payload.get("rec_boxes", []),
                payload.get("rec_texts", []),
                payload.get("rec_scores", []),
            ):
                x1, y1, x2, y2 = [int(value) for value in box]
                text = str(text).strip()
                if not text:
                    continue
                items.append([x1, y1 + top, x2, y2 + top, text, round(float(score), 3)])
            if bottom >= height:
                break
            top = bottom - CHUNK_OVERLAP
    return items


def _dedupe(items: Iterable[Sequence[Any]]) -> list[list[Any]]:
    best: dict[tuple[Any, int, int], list[Any]] = {}
    for item in items:
        x1, y1, _x2, _y2, text, score = item
        key = (text, round(x1 / 10), round(y1 / 10))
        if key not in best or score > best[key][5]:
            best[key] = list(item)
    return list(best.values())


def _to_lines(items: Iterable[Sequence[Any]]) -> list[dict[str, Any]]:
    ordered = sorted(items, key=lambda item: ((item[1] + item[3]) / 2, item[0]))
    lines: list[dict[str, Any]] = []
    for item in ordered:
        center_y = (item[1] + item[3]) / 2
        if lines and abs(center_y - lines[-1]["cy"]) <= 16:
            lines[-1]["items"].append(item)
        else:
            lines.append({"cy": center_y, "items": [item]})
    for line in lines:
        line["items"].sort(key=lambda item: item[0])
    return lines


def _clean_name(raw: str) -> str:
    text = re.sub(r"[\d,]+\.\d{2}\s*元?", "", raw)
    text = text.replace("交易关闭", "")
    text = text.replace("份", "")
    text = text.replace("基金", "").replace("|", "").replace("I", "")
    text = re.sub(r"\s+", "", text)
    return text.strip()


def _split_switch_name(raw: str) -> tuple[str | None, str | None]:
    """转换记录的名称形如「转出基金->转入基金」，转入名称常被省略号截断。"""
    text = _clean_name(raw)
    left, sep, right = text.partition("->")
    if not sep:
        return None, None
    source = re.sub(r"[.…·]+$", "", left.strip())
    target = re.sub(r"[.…·]+$", "", right.strip())
    return source or None, target or None


def _switch_label(text: str) -> str | None:
    # OCR 可能把左侧标签和右侧「基金」粘在一起（例如「买入基」），按前缀判断更稳。
    if text.startswith("买入"):
        return "buy"
    if text.startswith("卖出"):
        return "sell"
    if text.startswith("转换"):
        return "convert"
    return None


def parse_ocr_items(items: Sequence[Sequence[Any]]) -> dict[str, Any]:
    """把 OCR 文本框还原成交易流水。"""
    lines = _to_lines(_dedupe(items))

    anchors: list[tuple[int, str]] = []
    for index, line in enumerate(lines):
        for item in line["items"]:
            text = item[4].strip()
            if item[0] >= 260:
                continue
            kind = _switch_label(text)
            if kind:
                anchors.append((index, kind))
                break

    records: list[dict[str, Any]] = []
    names: list[str] = []
    for position, (index, kind) in enumerate(anchors):
        end = anchors[position + 1][0] if position + 1 < len(anchors) else len(lines)
        record_lines = lines[index:end]
        blob = " ".join(item[4] for line in record_lines for item in line["items"])

        amount = None
        amount_x = -1.0
        shares = None
        shares_x = -1.0
        for line in record_lines:
            for item in line["items"]:
                text = item[4].strip()
                match = AMOUNT_RE.match(text)
                if match and item[0] > amount_x:
                    amount = float(f"{match.group(1).replace(',', '')}.{match.group(2)}")
                    amount_x = item[0]
                    continue
                share_match = SHARES_RE.match(text)
                if share_match and item[0] > shares_x:
                    shares = float(f"{share_match.group(1).replace(',', '')}.{share_match.group(2)}")
                    shares_x = item[0]

        date_match = DATETIME_RE.search(blob)
        if kind == "convert":
            if shares is None or date_match is None:
                continue
            name_parts = _record_name_parts(record_lines)
            source_name, target_name = _split_switch_name("".join(name_parts))
            name = target_name or source_name
            if name:
                names.append(name)
            records.append(
                {
                    "type": "convert",
                    "amount": None,
                    "shares": round(shares, 2),
                    "source_name": source_name,
                    "target_name": target_name,
                    "trade_time": _trade_time(date_match),
                    "status": "cancelled"
                    if ("交易关闭" in blob or "已撤销" in blob)
                    else "ok",
                    "name": name or None,
                    "needs_amount": True,
                }
            )
            continue
        if amount is None or date_match is None:
            continue
        if "买入" == blob.strip() or "卖出" == blob.strip():
            continue

        name = _clean_name("".join(_record_name_parts(record_lines)))
        if name:
            names.append(name)

        records.append(
            {
                "type": kind,
                "amount": amount,
                "trade_time": _trade_time(date_match),
                "status": "cancelled"
                if ("交易关闭" in blob or "已撤销" in blob)
                else "ok",
                "name": name or None,
            }
        )

    detected = names[0] if names else None
    if names:
        detected = Counter(names).most_common(1)[0][0]

    return {
        "records": records,
        "detected_name": detected,
        "cancelled": sum(1 for record in records if record["status"] == "cancelled"),
    }


def _trade_time(date_match: re.Match[str]) -> str:
    return f"{date_match.group(1)}-{date_match.group(2)}-{date_match.group(3)} {date_match.group(4)}"


def _record_name_parts(record_lines: Sequence[dict[str, Any]]) -> list[str]:
    parts: list[str] = []
    for line in record_lines:
        joined = "".join(item[4] for item in line["items"])
        if "基金" in joined:
            parts.append(re.split(r"基金[|I]?", joined, maxsplit=1)[-1])
        elif parts and not DATETIME_RE.search(joined):
            parts.append(joined)
        if DATETIME_RE.search(joined):
            break
    return parts


def extract_transactions(path: str | Path) -> dict[str, Any]:
    started = time.time()
    items = _ocr_image(Path(path))
    if not items:
        raise OcrUnavailable("图片中没有识别到文字")
    parsed = parse_ocr_items(items)
    if not parsed["records"]:
        raise OcrUnavailable("没有识别到买入/卖出/转换记录，请确认截图包含交易明细")
    parsed["elapsed"] = round(time.time() - started, 1)
    return parsed
