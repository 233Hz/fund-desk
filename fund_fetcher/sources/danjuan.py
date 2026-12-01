"""蛋卷基金数据源。

净值：https://danjuanfunds.com/djapi/fund/nav/history/{code}
信息：https://danjuanfunds.com/djapi/fund/{code}

注意：该接口不返回累计净值，``acc_nav`` 留空。
"""

from __future__ import annotations

from typing import Any, Iterator

from ..models import FundInfo, NavPoint
from ..utils import clean_text, normalize_date
from .base import Source, StopPredicate

NAV_URL = "https://danjuanfunds.com/djapi/fund/nav/history/{code}"
INFO_URL = "https://danjuanfunds.com/djapi/fund/{code}"


def parse_scale(raw: Any) -> str | None:
    """把 ``29.19亿`` / ``5600万`` 统一换算成"亿元"数值字符串。"""
    text = clean_text(raw)
    if not text:
        return None
    if text.endswith("亿"):
        return text[:-1]
    if text.endswith("万"):
        try:
            return f"{float(text[:-1]) / 1e4:.4f}".rstrip("0").rstrip(".")
        except ValueError:
            return text
    return text


def parse_nav_item(code: str, item: dict[str, Any]) -> NavPoint | None:
    date = normalize_date(item.get("date"))
    nav = clean_text(item.get("nav"))
    if not date or not nav:
        return None
    return NavPoint(
        code=code,
        date=date,
        nav=nav,
        acc_nav=None,
        change_pct=clean_text(item.get("percentage")),
    )


def parse_info_payload(code: str, data: dict[str, Any]) -> FundInfo:
    return FundInfo(
        code=code,
        source="danjuan",
        name=clean_text(data.get("fd_name")),
        full_name=clean_text(data.get("fd_full_name")),
        fund_type=clean_text(data.get("type_desc")) or clean_text(data.get("fd_type")),
        company=clean_text(data.get("keeper_name")),
        manager=clean_text(data.get("manager_name")),
        risk_level=clean_text(data.get("risk_level")),
        found_date=normalize_date(data.get("found_date")),
        scale=parse_scale(data.get("totshare")),
        scale_date=None,
        status=clean_text(data.get("fund_status")) or clean_text(data.get("fd_status")),
        raw=data,
    )


class DanjuanSource(Source):
    name = "danjuan"
    display_name = "蛋卷基金"
    supports_change_pct = True
    page_size = 100
    default_headers = {"Referer": "https://danjuanfunds.com/"}

    def iter_nav(
        self,
        code: str,
        *,
        since: str | None = None,
        until: str | None = None,
        stop_when: StopPredicate | None = None,
    ) -> Iterator[list[NavPoint]]:
        # 该接口只支持分页，不支持日期过滤，靠 stop_when 提前结束
        page = 1
        total_pages: int | None = None
        while page <= 1000:
            payload = self.http.get_json(
                NAV_URL.format(code=code),
                params={"page": page, "size": self.page_size},
                headers=self._request_headers(),
            )
            if payload.get("result_code") not in (0, None):
                raise self._fail(code, "接口返回错误")

            data = payload.get("data") or {}
            items = data.get("items") or []
            points = [
                point
                for point in (parse_nav_item(code, item) for item in items)
                if point is not None
            ]
            if points:
                yield points

            if total_pages is None:
                total_pages = int(data.get("total_pages") or 0)
            if not items or (total_pages and page >= total_pages):
                break
            if stop_when is not None and points and stop_when(points):
                break
            page += 1

    def fetch_info(self, code: str) -> FundInfo:
        payload = self.http.get_json(
            INFO_URL.format(code=code), headers=self._request_headers()
        )
        data = payload.get("data")
        if not data:
            raise self._fail(code, "未获取到基金信息")
        return parse_info_payload(code, data)
