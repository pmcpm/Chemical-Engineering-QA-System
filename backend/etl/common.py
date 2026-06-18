# -*- coding: utf-8 -*-
"""
断点续传 + 进度 公共工具。

设计：
- Checkpoint：把"已处理"的主键（如 source_block_id / node_id / chain_id）持久化到
  一个纯文本文件，一行一个 id。重启任务时先把它读进内存集合，跳过已完成项。
  追加写入用 'a' 模式，崩溃后已落盘的部分依然有效，从而实现断点续传。
- 进度：用 tqdm（若未安装则降级为简单百分比打印）。
- 多批次：新批数据到来时复用同一 checkpoint，天然按 id 去重，不会重复导入。
"""
from __future__ import annotations

import threading
from pathlib import Path
from typing import Iterable

try:
    from tqdm import tqdm  # type: ignore
except Exception:  # noqa: BLE001
    tqdm = None  # type: ignore


class Checkpoint:
    """基于 id 集合的断点续传记录。线程/协程安全（加锁）。"""

    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._done: set[str] = set()
        self._lock = threading.Lock()
        self._fh = None
        if self.path.exists():
            with self.path.open("r", encoding="utf-8") as f:
                for line in f:
                    key = line.strip()
                    if key:
                        self._done.add(key)

    def __contains__(self, key: str) -> bool:
        return key in self._done

    def __len__(self) -> int:
        return len(self._done)

    def _ensure_fh(self):
        if self._fh is None:
            self._fh = self.path.open("a", encoding="utf-8")

    def add(self, key: str) -> None:
        with self._lock:
            if key in self._done:
                return
            self._done.add(key)
            self._ensure_fh()
            self._fh.write(key + "\n")

    def add_many(self, keys: Iterable[str]) -> None:
        with self._lock:
            self._ensure_fh()
            for key in keys:
                if key in self._done:
                    continue
                self._done.add(key)
                self._fh.write(key + "\n")

    def flush(self) -> None:
        with self._lock:
            if self._fh is not None:
                self._fh.flush()

    def close(self) -> None:
        with self._lock:
            if self._fh is not None:
                self._fh.flush()
                self._fh.close()
                self._fh = None


class Progress:
    """统一进度封装：有 tqdm 用 tqdm，否则每 2% 打印一次。"""

    def __init__(self, total: int, desc: str, initial: int = 0):
        self.total = max(total, 1)
        self.desc = desc
        self.n = initial
        self._last_pct = -1
        self._bar = None
        if tqdm is not None:
            self._bar = tqdm(total=total, initial=initial, desc=desc, unit="rec")

    def update(self, k: int = 1) -> None:
        self.n += k
        if self._bar is not None:
            self._bar.update(k)
            return
        pct = int(self.n * 100 / self.total)
        if pct != self._last_pct and pct % 2 == 0:
            self._last_pct = pct
            print(f"[{self.desc}] {pct}%  ({self.n}/{self.total})", flush=True)

    def close(self) -> None:
        if self._bar is not None:
            self._bar.close()
        else:
            print(f"[{self.desc}] done ({self.n}/{self.total})", flush=True)
