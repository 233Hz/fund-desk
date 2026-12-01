"""数据源抽象基类与统一异常。"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Callable, Iterator

from ..http import HttpClient
from ..models import FundInfo, NavPoint

# 返回 True 表示"已经覆盖到本地已有区间，可以停止翻页"
StopPredicate = Callable[[list[NavPoint]], bool]


class SourceError(RuntimeError):
    """数据源层面的错误（接口报错、基金不存在等）。"""

    def __init__(self, source: str, code: str, message: str):
        self.source = source
        self.code = code
        self.message = message
        super().__init__(f"[{source}] {code}: {message}")


class Source(ABC):
    """一个数据源适配器。

    实现约定：
    - ``iter_nav`` 按时间**从新到旧**逐页产出 ``NavPoint``，调用方可随时中断；
    - 同一天的多条记录由存储层按 ``(code, date)`` 去重合并。
    """

    name: str = ""
    display_name: str = ""
    #: 该源是否直接提供日增长率；为 False 时同步流程会用相邻净值补算
    supports_change_pct: bool = True
    #: 默认每页条数，可被配置覆盖
    page_size: int = 50
    #: 该源请求需要携带的额外请求头
    default_headers: dict[str, str] = {}

    def __init__(self, http: HttpClient, *, page_size: int | None = None):
        self.http = http
        if page_size:
            self.page_size = int(page_size)

    @abstractmethod
    def iter_nav(
        self,
        code: str,
        *,
        since: str | None = None,
        until: str | None = None,
        stop_when: StopPredicate | None = None,
    ) -> Iterator[list[NavPoint]]:
        """逐页产出净值。``since``/``until`` 为闭区间日期字符串。"""

    @abstractmethod
    def fetch_info(self, code: str) -> FundInfo:
        """拉取基金基础信息。"""

    # ------------------------------------------------------------------ helper
    def _fail(self, code: str, message: str) -> SourceError:
        return SourceError(self.name, code, message)

    def _request_headers(self) -> dict[str, str]:
        return dict(self.default_headers)
