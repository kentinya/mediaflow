"""Bounded reusable workers for synchronous SMB I/O."""

from __future__ import annotations

import threading
from collections.abc import Callable
from concurrent.futures import Future, wait
from queue import SimpleQueue
from typing import TypeVar, cast

Result = TypeVar("Result")

# One process-wide ceiling also bounds calls from short-lived browser adapters.
_WORKER_LIMIT = 32
_Worker = SimpleQueue[Callable[[], None]]


class SMBDeadlineExceeded(TimeoutError):
    """The caller stopped waiting; a dispatched call may still be running."""


class _SMBWorkers:
    def __init__(self, limit: int = _WORKER_LIMIT) -> None:
        self._limit = limit
        self._ready = threading.Condition()
        self._idle: list[_Worker] = []
        self._count = 0

    def acquire(self, timeout: float, release: Callable[[], None]) -> SMBIOLease:
        with self._ready:
            if not self._ready.wait_for(lambda: self._idle or self._count < self._limit, timeout):
                raise SMBDeadlineExceeded
            if self._idle:
                worker = self._idle.pop()
            else:
                worker = SimpleQueue()
                threading.Thread(
                    target=self._run, args=(worker,), name="mediaflow-smb", daemon=True
                ).start()
                self._count += 1

        def return_worker() -> None:
            try:
                release()
            finally:
                with self._ready:
                    self._idle.append(worker)
                    self._ready.notify()

        return SMBIOLease(worker, return_worker)

    @staticmethod
    def _run(worker: _Worker) -> None:
        while True:
            job = worker.get()
            job()
            del job


class SMBIOLease:
    """A caller or open stream reserves one worker until its last call has settled."""

    def __init__(self, worker: _Worker, release: Callable[[], None]) -> None:
        self._worker = worker
        self._release = release
        self._lock = threading.Lock()
        self._busy = False
        self._closing = False

    def __enter__(self) -> SMBIOLease:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def call(
        self,
        operation: Callable[[], Result],
        timeout: float,
        *,
        discard: Callable[[Result | None], None] | None = None,
        always_run: bool = False,
    ) -> Result:
        result: Future[Result] = Future()
        abandoned = False
        with self._lock:
            if self._closing or self._busy:
                raise RuntimeError("SMB I/O lease is unavailable")
            self._busy = True

        def run() -> None:
            value: Result | None = None
            error: BaseException | None = None
            with self._lock:
                should_run = always_run or not abandoned
            if should_run:
                try:
                    value = operation()
                except BaseException as caught:
                    error = caught
            with self._lock:
                if not abandoned:
                    self._busy = False
                    if error is not None:
                        result.set_exception(error)
                    else:
                        result.set_result(cast(Result, value))
                    release = self._closing
                else:
                    release = False
            if abandoned:
                try:
                    if discard is not None:
                        discard(value)
                except Exception:
                    # A late close cannot replace the timeout already reported to the caller.
                    pass
                finally:
                    with self._lock:
                        self._busy = False
                        release = self._closing
            if release:
                self._release()

        self._worker.put(run)
        wait((result,), timeout=timeout)
        with self._lock:
            if not result.done():
                abandoned = True
                raise SMBDeadlineExceeded
        return result.result()

    def close(self) -> None:
        with self._lock:
            if self._closing:
                return
            self._closing = True
            if self._busy:
                return
        self._release()


SMB_WORKERS = _SMBWorkers()
