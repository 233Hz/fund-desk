"""按数据源分库的 SQLite 存储层。

每个数据源一个独立数据库文件（data/<source>.db），互不干扰。
净值以原始字符串保存，需要计算时在 SQL 中 CAST。
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
from collections import defaultdict
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Iterable, Sequence

from .models import FundInfo, NavPoint
from .utils import now_iso

log = logging.getLogger(__name__)

SCHEMA_VERSION = 1
_CHUNK = 400


def _diff_from_spark(spark: Sequence[str | None]) -> str | None:
    """用最后两个净值点补算日涨跌幅，保留两位小数。"""
    values = [_decimal(item) for item in spark[-2:]]
    if len(values) < 2 or values[0] is None or values[1] is None or values[0] == 0:
        return None
    pct = ((values[1] - values[0]) / values[0] * 100).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )
    return str(pct)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS nav (
    code       TEXT NOT NULL,
    date       TEXT NOT NULL,
    nav        TEXT,
    acc_nav    TEXT,
    change_pct TEXT,
    PRIMARY KEY (code, date)
);
CREATE INDEX IF NOT EXISTS idx_nav_code_date ON nav (code, date);

CREATE TABLE IF NOT EXISTS fund (
    code       TEXT PRIMARY KEY,
    name       TEXT,
    full_name  TEXT,
    fund_type  TEXT,
    company    TEXT,
    manager    TEXT,
    risk_level TEXT,
    found_date TEXT,
    scale      TEXT,
    scale_date TEXT,
    status     TEXT,
    raw_json   TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_state (
    code         TEXT PRIMARY KEY,
    latest_date  TEXT,
    last_sync_at TEXT,
    last_mode    TEXT,
    last_status  TEXT,
    row_count    INTEGER DEFAULT 0,
    last_error   TEXT,
    pending_note TEXT
);

CREATE TABLE IF NOT EXISTS sync_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT,
    mode        TEXT,
    started_at  TEXT,
    finished_at TEXT,
    fetched     INTEGER DEFAULT 0,
    inserted    INTEGER DEFAULT 0,
    updated     INTEGER DEFAULT 0,
    status      TEXT,
    message     TEXT
);
"""


def _decimal(value: str | None) -> Decimal | None:
    if value is None:
        return None
    try:
        return Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None


class SourceStore:
    """单个数据源的数据库封装，内部锁保证同一连接上的读写串行。"""

    def __init__(self, db_path: str | Path, source: str):
        self.source = source
        self.path = Path(db_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(
            str(self.path), check_same_thread=False, timeout=30.0
        )
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            version = self._conn.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                raise RuntimeError(
                    f"{self.path} 的数据库版本 {version} 高于程序支持的 {SCHEMA_VERSION}，"
                    "请升级 fund_fetcher"
                )
            self._conn.executescript(_SCHEMA)
            if version < SCHEMA_VERSION:
                self._conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def __enter__(self) -> "SourceStore":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # -------------------------------------------------------------------- nav
    def _existing_dates(self, code: str, dates: Iterable[str]) -> set[str]:
        date_list = list(dates)
        found: set[str] = set()
        for start in range(0, len(date_list), _CHUNK):
            chunk = date_list[start : start + _CHUNK]
            placeholders = ",".join("?" * len(chunk))
            rows = self._conn.execute(
                f"SELECT date FROM nav WHERE code = ? AND date IN ({placeholders})",
                [code, *chunk],
            ).fetchall()
            found.update(row[0] for row in rows)
        return found

    def upsert_nav(self, points: Sequence[NavPoint]) -> tuple[int, int]:
        """写入净值，返回 (新增条数, 更新条数)。同批次内按日期去重，后写优先。"""
        if not points:
            return 0, 0

        grouped: dict[str, dict[str, NavPoint]] = defaultdict(dict)
        for point in points:
            if not point.date:
                continue
            grouped[point.code][point.date] = point

        inserted = updated = 0
        with self._lock, self._conn:
            for code, by_date in grouped.items():
                existing = self._existing_dates(code, by_date)
                rows = [
                    (code, day, p.nav, p.acc_nav, p.change_pct)
                    for day, p in sorted(by_date.items())
                ]
                self._conn.executemany(
                    """
                    INSERT INTO nav (code, date, nav, acc_nav, change_pct)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(code, date) DO UPDATE SET
                        nav        = COALESCE(excluded.nav, nav),
                        acc_nav    = COALESCE(excluded.acc_nav, nav.acc_nav),
                        change_pct = COALESCE(excluded.change_pct, nav.change_pct)
                    """,
                    rows,
                )
                hits = len(existing & by_date.keys())
                inserted += len(by_date) - hits
                updated += hits
        return inserted, updated

    def latest_date(self, code: str) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT MAX(date) FROM nav WHERE code = ?", (code,)
            ).fetchone()
        return row[0] if row and row[0] else None

    def earliest_date(self, code: str) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT MIN(date) FROM nav WHERE code = ?", (code,)
            ).fetchone()
        return row[0] if row and row[0] else None

    def nav_count(self, code: str) -> int:
        with self._lock:
            row = self._conn.execute(
                "SELECT COUNT(*) FROM nav WHERE code = ?", (code,)
            ).fetchone()
        return int(row[0]) if row else 0

    def fetch_nav(
        self, code: str, start: str | None = None, end: str | None = None
    ) -> list[sqlite3.Row]:
        clauses = ["code = ?"]
        params: list[Any] = [code]
        if start:
            clauses.append("date >= ?")
            params.append(start)
        if end:
            clauses.append("date <= ?")
            params.append(end)
        sql = f"SELECT date, nav, acc_nav, change_pct FROM nav WHERE {' AND '.join(clauses)} ORDER BY date"
        with self._lock:
            return self._conn.execute(sql, params).fetchall()

    def fill_missing_change_pct(self, code: str) -> int:
        """用相邻两日净值补算缺失的日增长率（如新浪不返回该字段）。"""
        with self._lock:
            rows = self._conn.execute(
                "SELECT date, nav, change_pct FROM nav WHERE code = ? ORDER BY date",
                (code,),
            ).fetchall()

            updates: list[tuple[str, str, str]] = []
            previous: Decimal | None = None
            for row in rows:
                current = _decimal(row["nav"])
                if (
                    current is not None
                    and previous is not None
                    and previous != 0
                    and row["change_pct"] is None
                ):
                    pct = ((current - previous) / previous * 100).quantize(
                        Decimal("0.01"), rounding=ROUND_HALF_UP
                    )
                    updates.append((str(pct), code, row["date"]))
                if current is not None:
                    previous = current

            if not updates:
                return 0
            with self._conn:
                self._conn.executemany(
                    "UPDATE nav SET change_pct = ? WHERE code = ? AND date = ? "
                    "AND change_pct IS NULL",
                    updates,
                )
            return len(updates)

    def codes(self) -> list[str]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT DISTINCT code FROM nav UNION SELECT code FROM fund ORDER BY code"
            ).fetchall()
        return [row[0] for row in rows]

    # ------------------------------------------------------------------- fund
    def upsert_fund(self, info: FundInfo) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO fund (code, name, full_name, fund_type, company, manager,
                                  risk_level, found_date, scale, scale_date, status,
                                  raw_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(code) DO UPDATE SET
                    name       = COALESCE(excluded.name, fund.name),
                    full_name  = COALESCE(excluded.full_name, fund.full_name),
                    fund_type  = COALESCE(excluded.fund_type, fund.fund_type),
                    company    = COALESCE(excluded.company, fund.company),
                    manager    = COALESCE(excluded.manager, fund.manager),
                    risk_level = COALESCE(excluded.risk_level, fund.risk_level),
                    found_date = COALESCE(excluded.found_date, fund.found_date),
                    scale      = COALESCE(excluded.scale, fund.scale),
                    scale_date = COALESCE(excluded.scale_date, fund.scale_date),
                    status     = COALESCE(excluded.status, fund.status),
                    raw_json   = excluded.raw_json,
                    updated_at = excluded.updated_at
                """,
                (
                    info.code,
                    info.name,
                    info.full_name,
                    info.fund_type,
                    info.company,
                    info.manager,
                    info.risk_level,
                    info.found_date,
                    info.scale,
                    info.scale_date,
                    info.status,
                    json.dumps(info.raw, ensure_ascii=False),
                    now_iso(),
                ),
            )

    def get_fund(self, code: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM fund WHERE code = ?", (code,)
            ).fetchone()
        return dict(row) if row else None

    def funds(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM fund ORDER BY code").fetchall()
        return [dict(row) for row in rows]

    def nav_stats(self) -> dict[str, dict[str, Any]]:
        """一次查询拿到每个基金的记录数、起止日期，避免 N+1。"""
        with self._lock:
            rows = self._conn.execute(
                "SELECT code, COUNT(*) AS rows, MIN(date) AS start, MAX(date) AS end "
                "FROM nav GROUP BY code"
            ).fetchall()
        return {
            row["code"]: {
                "rows": int(row["rows"]),
                "start": row["start"],
                "end": row["end"],
            }
            for row in rows
        }

    def fund_quotes(self, points: int = 30) -> dict[str, dict[str, Any]]:
        """一次查询拿到每只基金最新净值、日涨跌和最近净值点，供首页列表使用。"""
        limit = max(int(points), 2)
        with self._lock:
            rows = self._conn.execute(
                """
                WITH ranked AS (
                    SELECT code, date, nav, change_pct,
                           ROW_NUMBER() OVER (
                               PARTITION BY code ORDER BY date DESC
                           ) AS rn
                    FROM nav
                )
                SELECT code, date, nav, change_pct, rn
                FROM ranked
                WHERE rn <= ?
                ORDER BY code, rn ASC
                """,
                (limit,),
            ).fetchall()

        quotes: dict[str, dict[str, Any]] = {}
        for row in rows:
            quote = quotes.setdefault(
                row["code"],
                {
                    "latest": None,
                    "latest_nav": None,
                    "change_pct": None,
                    "spark": [],
                },
            )
            if row["rn"] == 1:
                quote["latest"] = row["date"]
                quote["latest_nav"] = row["nav"]
                quote["change_pct"] = row["change_pct"]
            quote["spark"].append(row["nav"])

        for quote in quotes.values():
            quote["spark"].reverse()
            if quote["change_pct"] is None:
                quote["change_pct"] = _diff_from_spark(quote["spark"])
        return quotes

    def recent_logs(self, limit: int = 30) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM sync_log ORDER BY id DESC LIMIT ?", (int(limit),)
            ).fetchall()
        return [dict(row) for row in rows]

    def delete_fund(self, code: str) -> dict[str, int]:
        """删除某只基金在本数据源下的全部记录，返回各表删除行数。"""
        counts: dict[str, int] = {}
        with self._lock, self._conn:
            for table in ("nav", "fund", "sync_state", "sync_log"):
                cursor = self._conn.execute(
                    f"DELETE FROM {table} WHERE code = ?", (code,)
                )
                counts[table] = cursor.rowcount
        return counts

    # ------------------------------------------------------------------ state
    def set_state(
        self,
        code: str,
        *,
        latest_date: str | None,
        mode: str,
        status: str,
        row_count: int,
        error: str | None = None,
        note: str | None = None,
    ) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO sync_state (code, latest_date, last_sync_at, last_mode,
                                        last_status, row_count, last_error, pending_note)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(code) DO UPDATE SET
                    latest_date  = excluded.latest_date,
                    last_sync_at = excluded.last_sync_at,
                    last_mode    = excluded.last_mode,
                    last_status  = excluded.last_status,
                    row_count    = excluded.row_count,
                    last_error   = excluded.last_error,
                    pending_note = excluded.pending_note
                """,
                (code, latest_date, now_iso(), mode, status, row_count, error, note),
            )

    def get_state(self, code: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM sync_state WHERE code = ?", (code,)
            ).fetchone()
        return dict(row) if row else None

    def states(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM sync_state ORDER BY code"
            ).fetchall()
        return [dict(row) for row in rows]

    def log_run(
        self,
        *,
        code: str,
        mode: str,
        started_at: str,
        fetched: int,
        inserted: int,
        updated: int,
        status: str,
        message: str | None = None,
    ) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO sync_log (code, mode, started_at, finished_at,
                                      fetched, inserted, updated, status, message)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    code,
                    mode,
                    started_at,
                    now_iso(),
                    fetched,
                    inserted,
                    updated,
                    status,
                    message,
                ),
            )
