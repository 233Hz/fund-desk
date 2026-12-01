"""天天基金（东方财富）数据源。

净值：https://api.fund.eastmoney.com/f10/lsjz（分页，单页最多 20 条）
信息：https://fundf10.eastmoney.com/jbgk_{code}.html（主）
      https://fundmobapi.eastmoney.com/.../FundMNNBasicInformation（补充，易被限流）
"""

from __future__ import annotations

import html as html_lib
import re
import time
from dataclasses import replace
from typing import Any, Iterator

from ..http import HttpError
from ..models import FundInfo, NavPoint
from ..utils import clean_text, normalize_date
from .base import Source, SourceError, StopPredicate

NAV_URL = "https://api.fund.eastmoney.com/f10/lsjz"
INFO_URL = "https://fundmobapi.eastmoney.com/FundMNewApi/FundMNNBasicInformation"
INFO_HTML_URL = "https://fundf10.eastmoney.com/jbgk_{code}.html"

_TABLE_RE = re.compile(r'<table class="info w790".*?</table>', re.S)
_CELL_RE = re.compile(r"<(th|td)[^>]*>(.*?)(?=<(?:th|td|/tr)[^>]*>)", re.S)
_TAG_RE = re.compile(r"<[^>]+>")
_CN_DATE_RE = re.compile(r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日")
_SCALE_RE = re.compile(r"([\d.]+)\s*亿元?")
_SCALE_DATE_RE = re.compile(r"截止至[：:]\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日")


def _cell_text(raw: str) -> str:
    text = _TAG_RE.sub("", raw)
    text = html_lib.unescape(text).replace("\xa0", " ")
    return re.sub(r"\s+", " ", text).strip()


def _cn_date(text: str | None) -> str | None:
    if not text:
        return None
    match = _CN_DATE_RE.search(text)
    if not match:
        return None
    year, month, day = match.groups()
    return f"{int(year):04d}-{int(month):02d}-{int(day):02d}"


def parse_info_html(code: str, page: str) -> FundInfo:
    """解析 F10 基础信息页的表格。"""
    table = _TABLE_RE.search(page)
    if not table:
        raise ValueError("页面中未找到基础信息表格")

    cells = _CELL_RE.findall(table.group(0))
    pairs: dict[str, str] = {}
    index = 0
    while index < len(cells):
        tag, raw = cells[index]
        if tag == "th" and index + 1 < len(cells) and cells[index + 1][0] == "td":
            pairs[_cell_text(raw)] = _cell_text(cells[index + 1][1])
            index += 2
            continue
        index += 1

    if "基金全称" not in pairs and "基金简称" not in pairs:
        raise ValueError("基础信息表格内容不完整")

    scale = None
    scale_date = None
    scale_text = pairs.get("净资产规模") or pairs.get("资产规模")
    if scale_text:
        found = _SCALE_RE.search(scale_text)
        if found:
            scale = found.group(1)
        found_date = _SCALE_DATE_RE.search(scale_text)
        if found_date:
            year, month, day = found_date.groups()
            scale_date = f"{int(year):04d}-{int(month):02d}-{int(day):02d}"

    return FundInfo(
        code=code,
        source="eastmoney",
        name=clean_text(pairs.get("基金简称")),
        full_name=clean_text(pairs.get("基金全称")),
        fund_type=clean_text(pairs.get("基金类型")),
        company=clean_text(pairs.get("基金管理人")),
        manager=clean_text(pairs.get("基金经理人")),
        risk_level=None,
        found_date=_cn_date(pairs.get("成立日期/规模")),
        scale=scale,
        scale_date=scale_date,
        status=None,
        raw=pairs,
    )


def parse_nav_item(code: str, item: dict[str, Any]) -> NavPoint | None:
    date = normalize_date(item.get("FSRQ"))
    nav = clean_text(item.get("DWJZ"))
    if not date or not nav:
        return None
    return NavPoint(
        code=code,
        date=date,
        nav=nav,
        acc_nav=clean_text(item.get("LJJZ")),
        change_pct=clean_text(item.get("JZZZL")),
    )


def parse_info_payload(code: str, datas: dict[str, Any]) -> FundInfo:
    """解析移动端接口返回的基础信息。"""
    scale = None
    end_nav = clean_text(datas.get("ENDNAV"))
    if end_nav:
        try:
            scale = f"{float(end_nav) / 1e8:.2f}"
        except ValueError:
            scale = end_nav

    status_parts = [
        clean_text(datas.get("SGZT")),
        clean_text(datas.get("SHZT")),
    ]
    status = " / ".join(part for part in status_parts if part) or None

    return FundInfo(
        code=code,
        source="eastmoney",
        name=clean_text(datas.get("SHORTNAME")),
        full_name=clean_text(datas.get("SHORTNAME")),
        fund_type=clean_text(datas.get("FTYPE")),
        company=clean_text(datas.get("JJGS")),
        manager=None,  # 该接口不返回基金经理
        risk_level=clean_text(datas.get("RISKLEVEL")),
        found_date=normalize_date(datas.get("ESTABDATE")),
        scale=scale,
        scale_date=normalize_date(datas.get("FEGMRQ")),
        status=status,
        raw=datas,
    )


class EastmoneySource(Source):
    name = "eastmoney"
    display_name = "天天基金"
    supports_change_pct = True
    page_size = 20
    default_headers = {"Referer": "https://fundf10.eastmoney.com/"}

    def _request(
        self, code: str, url: str, params: dict[str, Any], *, attempts: int = 3
    ) -> dict[str, Any]:
        """东财接口在突发请求后常返回"网络繁忙"（ErrCode 非 0），需要应用层重试。"""
        delay = 1.0
        last_message = "接口返回错误"
        for attempt in range(attempts):
            try:
                payload = self.http.get_json(
                    url, params=params, headers=self._request_headers()
                )
            except HttpError as exc:
                last_message = str(exc)
            else:
                if isinstance(payload, dict) and payload.get("ErrCode") in (0, None):
                    return payload
                if isinstance(payload, dict):
                    last_message = (
                        payload.get("ErrMsg") or f"ErrCode={payload.get('ErrCode')}"
                    )
                else:
                    last_message = "响应格式异常"
            if attempt < attempts - 1:
                time.sleep(delay)
                delay *= 2
        raise self._fail(code, last_message)

    def iter_nav(
        self,
        code: str,
        *,
        since: str | None = None,
        until: str | None = None,
        stop_when: StopPredicate | None = None,
    ) -> Iterator[list[NavPoint]]:
        page = 1
        while page <= 1000:
            payload = self._request(
                code,
                NAV_URL,
                params={
                    "fundCode": code,
                    "pageIndex": page,
                    "pageSize": self.page_size,
                    "startDate": since or "",
                    "endDate": until or "",
                },
            )

            data = payload.get("Data") or {}
            items = data.get("LSJZList") or []
            points = [
                point
                for point in (parse_nav_item(code, item) for item in items)
                if point is not None
            ]
            if points:
                yield points

            total = int(payload.get("TotalCount") or 0)
            if not items or len(items) < self.page_size:
                break
            if stop_when is not None and points and stop_when(points):
                break
            if total and page * self.page_size >= total:
                break
            page += 1

    # -------------------------------------------------------------------- info
    def _fetch_info_html(self, code: str) -> FundInfo:
        page = self.http.get_text(
            INFO_HTML_URL.format(code=code), headers=self._request_headers()
        )
        return parse_info_html(code, page)

    def _fetch_info_mobile(self, code: str) -> FundInfo:
        payload = self._request(
            code,
            INFO_URL,
            params={
                "FCODE": code,
                "deviceid": "1",
                "plat": "Android",
                "product": "EFund",
                "version": "6.2.8",
                "_": str(int(time.time() * 1000)),
            },
            attempts=1,
        )
        datas = payload.get("Datas")
        if not datas:
            raise self._fail(code, payload.get("ErrMsg") or "未获取到基金信息")
        return parse_info_payload(code, datas)

    def fetch_info(self, code: str) -> FundInfo:
        """F10 页面为主（稳定、含基金经理），移动端接口单次尝试做补充（风险等级、申赎状态）。"""
        errors: list[str] = []
        html_info: FundInfo | None = None
        mobile_info: FundInfo | None = None

        try:
            html_info = self._fetch_info_html(code)
        except (SourceError, HttpError, ValueError) as exc:
            errors.append(f"F10 页面：{exc}")

        try:
            mobile_info = self._fetch_info_mobile(code)
        except (SourceError, HttpError) as exc:
            errors.append(f"移动端：{exc}")

        if html_info is None and mobile_info is None:
            raise self._fail(code, "；".join(errors) or "未获取到基金信息")
        if html_info is None:
            return mobile_info  # type: ignore[return-value]
        if mobile_info is None:
            return html_info

        return replace(
            html_info,
            risk_level=html_info.risk_level or mobile_info.risk_level,
            status=html_info.status or mobile_info.status,
            raw={**html_info.raw, "_mobile": mobile_info.raw},
        )
