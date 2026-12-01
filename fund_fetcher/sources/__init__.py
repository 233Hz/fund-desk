"""数据源注册表。新增数据源只需实现 ``Source`` 并在此登记。"""

from __future__ import annotations

from ..http import HttpClient
from .base import Source, SourceError
from .danjuan import DanjuanSource
from .eastmoney import EastmoneySource
from .sina import SinaSource

REGISTRY: dict[str, type[Source]] = {
    EastmoneySource.name: EastmoneySource,
    DanjuanSource.name: DanjuanSource,
    SinaSource.name: SinaSource,
}

DEFAULT_SOURCES = list(REGISTRY)


def available_sources() -> list[str]:
    return list(REGISTRY)


def resolve_source_names(raw: list[str] | None) -> list[str]:
    """展开 ``all`` 别名并校验数据源名称。"""
    if not raw:
        return []
    names: list[str] = []
    for item in raw:
        name = item.strip().lower()
        if name in {"all", "*"}:
            for available in available_sources():
                if available not in names:
                    names.append(available)
            continue
        if name not in REGISTRY:
            raise ValueError(
                f"未知数据源：{item}，可选：{', '.join(available_sources())}"
            )
        if name not in names:
            names.append(name)
    return names


def create_source(
    name: str, http: HttpClient, *, page_size: int | None = None
) -> Source:
    try:
        cls = REGISTRY[name]
    except KeyError as exc:  # pragma: no cover - 上层已校验
        raise ValueError(f"未知数据源：{name}") from exc
    return cls(http, page_size=page_size)


__all__ = [
    "Source",
    "SourceError",
    "REGISTRY",
    "DEFAULT_SOURCES",
    "available_sources",
    "resolve_source_names",
    "create_source",
]
