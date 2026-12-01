"""新浪财经数据源。

净值：/CaihuiFundInfoService.getNav
信息：/CaihuiFundInfoService.getFundInfo

注意：净值接口不返回日增长率，同步时由相邻净值补算。
"""

from __future__ import annotations

from typing import Any, Iterator

from ..models import FundInfo, NavPoint
from ..utils import clean_text, normalize_date
from .base import Source, SourceError, StopPredicate

_API = "https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/CaihuiFundInfoService"
NAV_URL = f"{_API}.getNav"
INFO_URL = f"{_API}.getFundInfo"


def _check_result(payload: dict[str, Any], code: str, source: str) -> dict[str, Any]:
    result = payload.get("result") or {}
    status = result.get("status") or {}
    if status.get("code") not in (0, None):
        raise SourceError(source, code, f"接口返回错误 {status.get('msg') or status.get('code')}")
    return result.get("data") or {}


def parse_nav_item(code: str, item: dict[str, Any]) -> NavPoint | None:
    date = normalize_date(item.get("fbrq"))
    nav = clean_text(item.get("jjjz"))
    if not date or not nav:
        return None
    return NavPoint(
        code=code,
        date=date,
        nav=nav,
        acc_nav=clean_text(item.get("ljjz")),
        change_pct=None,
    )


def parse_info_payload(code: str, data: dict[str, Any]) -> FundInfo:
    return FundInfo(
        code=code,
        source="sina",
        name=clean_text(data.get("jjjc")),
        full_name=clean_text(data.get("jjqc")),
        fund_type=None,
        company=clean_text(data.get("glrdm")),
        manager=clean_text(data.get("jjjl")),
        risk_level=None,
        found_date=normalize_date(data.get("clrq")),
        scale=None,
        scale_date=None,
        status=None,
        raw=data,
    )


class SinaSource(Source):
    name = "sina"
    display_name = "新浪财经"
    supports_change_pct = False
    page_size = 100
    default_headers = {"Referer": "https://finance.sina.com.cn/"}

    def iter_nav(
        self,
        code: str,
        *,
        since: str | None = None,
        until: str | None = None,
        stop_when: StopPredicate | None = None,
    ) -> Iterator[list[NavPoint]]:
        page = 1
        total = 0
        while page <= 1000:
            payload = self.http.get_json(
                NAV_URL,
                params={
                    "symbol": code,
                    "datefrom": since or "",
                    "dateto": until or "",
                    "page": page,
                    "num": self.page_size,
                },
                headers=self._request_headers(),
            )
            data = _check_result(payload, code, self.name)
            items = data.get("data") or []
            points = [
                point
                for point in (parse_nav_item(code, item) for item in items)
                if point is not None
            ]
            if points:
                yield points

            total = int(data.get("total_num") or 0)
            if not items or len(items) < self.page_size:
                break
            if stop_when is not None and points and stop_when(points):
                break
            if total and page * self.page_size >= total:
                break
            page += 1

    def fetch_info(self, code: str) -> FundInfo:
        payload = self.http.get_json(
            INFO_URL,
            params={"symbol": code},
            headers=self._request_headers(),
        )
        data = _check_result(payload, code, self.name)
        if not data:
            raise self._fail(code, "未获取到基金信息")
        return parse_info_payload(code, data)
