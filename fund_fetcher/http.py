"""统一的 HTTP 访问层：线程独立会话、按源限速、重试退避。"""

from __future__ import annotations

import json
import logging
import random
import threading
import time
from typing import Any
from urllib.parse import urlparse

import requests

from .config import HttpConfig

log = logging.getLogger(__name__)

RETRY_STATUS = {408, 425, 429, 500, 502, 503, 504}


class HttpError(RuntimeError):
    """网络请求最终失败。"""


class HttpClient:
    """一个客户端对应一个数据源，内部按源做全局限速与重试。

    每个线程持有独立的 ``requests.Session``，避免共享连接池带来的并发问题。
    """

    def __init__(self, cfg: HttpConfig, *, base_headers: dict[str, str] | None = None):
        self.cfg = cfg
        self._headers = {
            "User-Agent": cfg.user_agent,
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
            "Connection": "keep-alive",
            "Referer": "https://fund.eastmoney.com/",
        }
        if base_headers:
            self._headers.update(base_headers)
        self._local = threading.local()
        self._throttle_lock = threading.Lock()
        self._last_request = 0.0
        self._sessions: list[requests.Session] = []
        self._sessions_lock = threading.Lock()

    # ---------------------------------------------------------------- session
    @property
    def _session(self) -> requests.Session:
        session = getattr(self._local, "session", None)
        if session is None:
            session = requests.Session()
            session.headers.update(self._headers)
            self._local.session = session
            with self._sessions_lock:
                self._sessions.append(session)
        return session

    def close(self) -> None:
        with self._sessions_lock:
            sessions, self._sessions = self._sessions, []
        for session in sessions:
            session.close()
        self._local.session = None

    # --------------------------------------------------------------- throttle
    def _throttle(self) -> None:
        interval = self.cfg.rate_limit
        if interval <= 0:
            return
        with self._throttle_lock:
            wait = interval - (time.monotonic() - self._last_request)
            if wait > 0:
                time.sleep(wait)
            self._last_request = time.monotonic()

    # ------------------------------------------------------------------- core
    def get(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> requests.Response:
        timeout = self.cfg.timeout if timeout is None else timeout
        last_error: Exception | None = None

        for attempt in range(self.cfg.retries + 1):
            self._throttle()
            try:
                response = self._session.get(
                    url, params=params, headers=headers, timeout=timeout
                )
                if response.status_code in RETRY_STATUS:
                    raise HttpError(
                        f"HTTP {response.status_code} {response.reason or ''}".strip()
                    )
                if response.status_code >= 400:
                    raise HttpError(
                        f"HTTP {response.status_code} {response.reason or ''}".strip()
                    )
                return response
            except (requests.RequestException, HttpError) as exc:
                last_error = exc
                if attempt >= self.cfg.retries:
                    break
                backoff = self.cfg.backoff * (2**attempt)
                backoff += random.uniform(0, 0.3)
                log.warning(
                    "请求失败（第 %d/%d 次）：%s -> %s，%.1fs 后重试",
                    attempt + 1,
                    self.cfg.retries + 1,
                    urlparse(url).netloc,
                    exc,
                    backoff,
                )
                time.sleep(backoff)

        raise HttpError(f"请求失败：{urlparse(url).netloc}{urlparse(url).path} -> {last_error}")

    @staticmethod
    def _decode(response: requests.Response) -> str:
        content_type = response.headers.get("Content-Type", "")
        if "charset" in content_type.lower():
            return response.text
        return response.content.decode("utf-8", errors="replace")

    def get_text(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> str:
        return self._decode(
            self.get(url, params=params, headers=headers, timeout=timeout)
        )

    def get_json(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
        jsonp: bool = False,
    ) -> Any:
        text = self.get_text(url, params=params, headers=headers, timeout=timeout).strip()
        if jsonp:
            start = text.find("(")
            end = text.rfind(")")
            if start != -1 and end > start:
                text = text[start + 1 : end].strip()
        if not text:
            raise HttpError("响应内容为空")
        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            snippet = text[:120].replace("\n", " ")
            raise HttpError(f"响应不是合法 JSON：{snippet}") from exc
