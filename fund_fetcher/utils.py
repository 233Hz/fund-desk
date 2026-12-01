"""日期、数值等通用小工具。"""

from __future__ import annotations

import re
import unicodedata
from datetime import date, datetime, timedelta

_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})")


def normalize_date(value: object) -> str | None:
    """把各种日期写法归一成 ``YYYY-MM-DD``，无法识别时返回 None。"""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    match = _DATE_RE.match(text)
    if not match:
        return None
    year, month, day = match.groups()
    try:
        return date(int(year), int(month), int(day)).isoformat()
    except ValueError:
        return None


def clean_text(value: object) -> str | None:
    """清理数据源常见的空值占位符。"""
    if value is None:
        return None
    text = str(value).strip()
    if not text or text in {"--", "-", "---", "None", "null", "nan"}:
        return None
    return text


def add_days(date_str: str, days: int) -> str:
    return (date.fromisoformat(date_str) + timedelta(days=days)).isoformat()


def now_iso() -> str:
    """带时区的本地时间，精确到秒。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def expected_latest_trading_date(now: datetime | None = None) -> date:
    """估算"此刻应该已经公布净值的最新交易日"。

    只按周一至周五推算，不内置节假日表；当天 20:00 前视为尚未公布。
    仅用于提示"今日净值可能未发布"，不作为失败判据。
    """
    moment = now or datetime.now()
    day = moment.date()
    if day.weekday() < 5 and moment.hour < 20:
        day -= timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return day


def display_width(text: str) -> int:
    """按终端显示宽度计算字符串宽度（中文算 2）。"""
    width = 0
    for char in text:
        width += 2 if unicodedata.east_asian_width(char) in {"W", "F"} else 1
    return width


def pad(text: object, width: int) -> str:
    """按显示宽度左对齐补空格，避免中英混排错位。"""
    value = str(text)
    return value + " " * max(0, width - display_width(value))


def status_label(
    state: dict | None, latest: str | None, expected: str
) -> str:
    """统一的"数据新鲜度"标签，CLI 与网页共用。"""
    if not state and not latest:
        return "未同步"
    if state and state.get("last_status") == "failed":
        return "失败"
    if not latest:
        return "无数据"
    if latest < expected:
        return "待更新"
    return "正常"
