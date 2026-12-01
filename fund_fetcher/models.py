"""跨数据源的统一数据结构。"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True, slots=True)
class NavPoint:
    """一条历史净值记录。

    净值字段保持数据源返回的原始字符串，避免浮点精度与尾零丢失
    （例如 ``1.0460`` 不会变成 ``1.046``）。
    """

    code: str
    date: str  # YYYY-MM-DD
    nav: str | None = None
    acc_nav: str | None = None
    change_pct: str | None = None


@dataclass(frozen=True, slots=True)
class FundInfo:
    """基金基础信息。"""

    code: str
    source: str
    name: str | None = None
    full_name: str | None = None
    fund_type: str | None = None
    company: str | None = None
    manager: str | None = None
    risk_level: str | None = None
    found_date: str | None = None
    scale: str | None = None
    scale_date: str | None = None
    status: str | None = None
    raw: dict[str, Any] = field(default_factory=dict)
