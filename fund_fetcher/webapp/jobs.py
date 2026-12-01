"""网页端后台同步任务：启动、进度快照、取消。"""

from __future__ import annotations

import logging
import threading
import uuid
from dataclasses import dataclass, field
from typing import Any, Sequence

from ..config import AppConfig
from ..sync import run_sync
from ..utils import now_iso

log = logging.getLogger(__name__)


@dataclass
class JobTask:
    source: str
    code: str
    status: str = "pending"  # pending | running | ok | failed | cancelled
    fetched: int = 0
    inserted: int = 0
    updated: int = 0
    latest_date: str | None = None
    error: str | None = None
    elapsed: float = 0.0


@dataclass
class SyncJob:
    id: str
    mode: str
    codes: list[str]
    sources: list[str]
    status: str = "running"  # running | done | failed | cancelled
    started_at: str = field(default_factory=now_iso)
    finished_at: str | None = None
    error: str | None = None
    tasks: dict[tuple[str, str], JobTask] = field(default_factory=dict)


class JobManager:
    """同一时间只允许一个同步任务，避免并发写库和触发上游限流。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._job: SyncJob | None = None
        self._cancel = threading.Event()

    # ------------------------------------------------------------------ query
    def is_running(self) -> bool:
        with self._lock:
            return bool(self._job and self._job.status == "running")

    def snapshot(self) -> dict[str, Any] | None:
        with self._lock:
            return self._snapshot_locked()

    def _snapshot_locked(self) -> dict[str, Any] | None:
        job = self._job
        if job is None:
            return None
        tasks = [
            {
                "source": task.source,
                "code": task.code,
                "status": task.status,
                "fetched": task.fetched,
                "inserted": task.inserted,
                "updated": task.updated,
                "latest_date": task.latest_date,
                "error": task.error,
                "elapsed": round(task.elapsed, 1),
            }
            for task in job.tasks.values()
        ]
        completed = sum(1 for task in tasks if task["status"] in {"ok", "failed", "cancelled"})
        return {
            "id": job.id,
            "mode": job.mode,
            "codes": job.codes,
            "sources": job.sources,
            "status": job.status,
            "started_at": job.started_at,
            "finished_at": job.finished_at,
            "error": job.error,
            "total": len(tasks),
            "completed": completed,
            "summary": {
                "ok": sum(1 for task in tasks if task["status"] == "ok"),
                "failed": sum(1 for task in tasks if task["status"] == "failed"),
                "cancelled": sum(1 for task in tasks if task["status"] == "cancelled"),
                "inserted": sum(task["inserted"] for task in tasks),
                "updated": sum(task["updated"] for task in tasks),
            },
            "tasks": tasks,
        }

    # ------------------------------------------------------------------ start
    def start(
        self,
        cfg: AppConfig,
        codes: Sequence[str],
        sources: Sequence[str],
        mode: str,
    ) -> dict[str, Any] | None:
        with self._lock:
            if self._job is not None and self._job.status == "running":
                return None
            job = SyncJob(
                id=uuid.uuid4().hex[:12],
                mode=mode,
                codes=list(codes),
                sources=list(sources),
            )
            for source in job.sources:
                for code in job.codes:
                    job.tasks[(source, code)] = JobTask(source=source, code=code)
            self._job = job
            self._cancel.clear()

        thread = threading.Thread(
            target=self._run,
            args=(job, cfg, list(codes), list(sources), mode),
            name=f"sync-job-{job.id}",
            daemon=True,
        )
        thread.start()
        return self.snapshot()

    def _run(
        self,
        job: SyncJob,
        cfg: AppConfig,
        codes: list[str],
        sources: list[str],
        mode: str,
    ) -> None:
        def on_start(source: str, code: str) -> None:
            with self._lock:
                task = job.tasks.get((source, code))
                if task is not None:
                    task.status = "running"

        def on_result(result: Any) -> None:
            with self._lock:
                task = job.tasks.get((result.source, result.code))
                if task is None:
                    return
                task.status = result.status
                task.fetched = result.fetched
                task.inserted = result.inserted
                task.updated = result.updated
                task.latest_date = result.latest_date
                task.error = result.error
                task.elapsed = result.elapsed

        error: str | None = None
        try:
            run_sync(
                cfg,
                codes,
                sources,
                mode=mode,
                on_start=on_start,
                on_result=on_result,
                should_cancel=self._cancel.is_set,
            )
        except Exception as exc:  # noqa: BLE001 - 任务失败要落盘给前端
            log.exception("同步任务 %s 失败", job.id)
            error = str(exc)

        with self._lock:
            cancelled = self._cancel.is_set()
            failed = any(task.status == "failed" for task in job.tasks.values())
            if cancelled:
                job.status = "cancelled"
            elif error or failed:
                job.status = "failed"
            else:
                job.status = "done"
            job.error = error
            job.finished_at = now_iso()

    # ----------------------------------------------------------------- cancel
    def cancel(self) -> bool:
        with self._lock:
            if self._job is None or self._job.status != "running":
                return False
            self._cancel.set()
            return True
