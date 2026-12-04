"""配置文件加载与校验。"""

from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

log = logging.getLogger(__name__)

CODE_RE = re.compile(r"^\d{6}$")


def load_env_file(path: str | Path) -> None:
    """读取简单的 ``KEY=VALUE`` .env 文件，不覆盖已存在的环境变量。"""
    env_path = Path(path)
    if not env_path.is_file():
        return
    try:
        content = env_path.read_text(encoding="utf-8")
    except OSError:
        return
    for raw in content.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        if not key:
            continue
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)


class ConfigError(ValueError):
    """配置有误。"""


@dataclass(slots=True)
class HttpConfig:
    timeout: float = 20.0
    retries: int = 3
    backoff: float = 1.5
    rate_limit: float = 0.5
    workers: int = 4
    user_agent: str = DEFAULT_USER_AGENT


@dataclass(slots=True)
class IncrementalConfig:
    overlap_days: int = 7
    max_pages: int = 500
    page_size: dict[str, int] = field(
        default_factory=lambda: {"eastmoney": 20, "danjuan": 100, "sina": 100}
    )


@dataclass(slots=True)
class AppConfig:
    funds: list[str] = field(default_factory=list)
    sources: list[str] = field(default_factory=list)
    data_dir: Path = Path("data")
    log_dir: Path | None = None
    http: HttpConfig = field(default_factory=HttpConfig)
    incremental: IncrementalConfig = field(default_factory=IncrementalConfig)
    config_path: Path | None = None


def normalize_code(value: object) -> str:
    """校验并归一化 6 位公募基金代码。

    YAML 可能把未加引号的 ``000001`` 解析成整数 1，这里补齐前导零并在
    位数不足时给出明确报错。
    """
    if isinstance(value, bool):
        raise ConfigError(f"非法基金代码：{value!r}")
    if isinstance(value, int):
        text = str(value).zfill(6)
    else:
        text = str(value).strip()
    if not CODE_RE.match(text):
        raise ConfigError(f"非法基金代码：{value!r}，只支持 6 位数字的公募基金代码")
    return text


def parse_code_list(raw: Any, *, field_name: str = "codes") -> list[str]:
    """解析逗号分隔字符串或列表形式的代码集合，保持顺序去重。"""
    if raw is None:
        return []
    if isinstance(raw, str):
        items: list[Any] = [item for item in raw.replace("，", ",").split(",")]
    elif isinstance(raw, (list, tuple, set)):
        items = list(raw)
    else:
        items = [raw]

    result: list[str] = []
    for item in items:
        if item is None or (isinstance(item, str) and not item.strip()):
            continue
        code = normalize_code(item)
        if code not in result:
            result.append(code)
    if not result and items:
        raise ConfigError(f"{field_name} 中没有有效的基金代码")
    return result


def parse_source_list(raw: Any) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, str):
        items = [item.strip() for item in raw.replace("，", ",").split(",")]
    else:
        items = [str(item).strip() for item in raw]
    return [item for item in items if item]


def _merge_known(target: Any, data: dict[str, Any], section: str) -> None:
    if not isinstance(data, dict):
        raise ConfigError(f"配置项 {section} 必须是键值表")
    for key, value in data.items():
        if not hasattr(target, key):
            log.warning("忽略未知配置项 %s.%s", section, key)
            continue
        setattr(target, key, value)


def load_config(path: str | Path) -> AppConfig:
    config_path = Path(path).expanduser()
    if not config_path.is_file():
        raise ConfigError(
            f"找不到配置文件：{config_path}（可从 config.yaml 复制一份，或用 --config 指定）"
        )
    config_path = config_path.resolve()

    try:
        raw = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
    except yaml.YAMLError as exc:  # pragma: no cover - 依赖具体输入
        raise ConfigError(f"配置文件解析失败：{exc}") from exc

    if not isinstance(raw, dict):
        raise ConfigError("配置文件顶层必须是键值表")

    allowed = {"funds", "sources", "data_dir", "log_dir", "http", "incremental"}
    for key in raw:
        if key not in allowed:
            log.warning("忽略未知配置项 %s", key)

    cfg = AppConfig()
    cfg.config_path = config_path

    cfg.funds = parse_code_list(raw.get("funds"), field_name="funds")
    cfg.sources = parse_source_list(raw.get("sources"))

    if "data_dir" in raw:
        cfg.data_dir = Path(str(raw["data_dir"]))
    if "log_dir" in raw and raw["log_dir"]:
        cfg.log_dir = Path(str(raw["log_dir"]))

    # 相对路径按配置文件所在目录解析，避免受当前工作目录影响
    base = config_path.parent
    if not cfg.data_dir.is_absolute():
        cfg.data_dir = (base / cfg.data_dir).resolve()
    if cfg.log_dir is not None and not cfg.log_dir.is_absolute():
        cfg.log_dir = (base / cfg.log_dir).resolve()

    _merge_known(cfg.http, raw.get("http") or {}, "http")
    _merge_known(cfg.incremental, raw.get("incremental") or {}, "incremental")

    if cfg.http.timeout <= 0:
        raise ConfigError("http.timeout 必须大于 0")
    if cfg.http.retries < 0:
        raise ConfigError("http.retries 不能为负数")
    if cfg.http.rate_limit < 0:
        raise ConfigError("http.rate_limit 不能为负数")
    if cfg.http.workers < 1:
        raise ConfigError("http.workers 至少为 1")
    if cfg.incremental.overlap_days < 0:
        raise ConfigError("incremental.overlap_days 不能为负数")
    if cfg.incremental.max_pages < 1:
        raise ConfigError("incremental.max_pages 至少为 1")

    page_size = cfg.incremental.page_size
    if not isinstance(page_size, dict):
        raise ConfigError("incremental.page_size 必须是 数据源 -> 每页条数 的键值表")
    cfg.incremental.page_size = {str(k): int(v) for k, v in page_size.items()}

    if not cfg.funds:
        log.warning("配置文件中没有配置任何基金代码，只能通过 --codes 临时指定")

    return cfg


_FUNDS_KEY_RE = re.compile(r"^funds\s*:")
_LIST_ITEM_RE = re.compile(r"^\s*-\s")
_COMMENT_RE = re.compile(r"^\s*#")


def update_config_funds(path: str | Path, funds: list[str]) -> None:
    """只重写 config.yaml 的 ``funds`` 列表，保留其余内容与注释。

    找不到 ``funds`` 键时追加到文件末尾；首次写入前会留一份 ``.bak``。
    """
    config_path = Path(path)
    text = config_path.read_text(encoding="utf-8")
    lines = text.splitlines()

    index = next(
        (i for i, line in enumerate(lines) if _FUNDS_KEY_RE.match(line)), None
    )
    items = [f'  - "{code}"' for code in funds]

    if index is None:
        if lines and lines[-1].strip():
            lines.append("")
        lines.append("funds:")
        lines.extend(items)
        new_text = "\n".join(lines) + "\n"
    elif "[" in lines[index]:
        lines[index : index + 1] = ["funds:", *items]
        new_text = "\n".join(lines) + "\n"
    else:
        # 收集属于 funds 的条目行（允许条目之间夹注释和空行）
        item_indexes: list[int] = []
        cursor = index + 1
        while cursor < len(lines):
            if _LIST_ITEM_RE.match(lines[cursor]):
                item_indexes.append(cursor)
                cursor += 1
                continue
            lookahead = cursor
            while lookahead < len(lines) and (
                not lines[lookahead].strip() or _COMMENT_RE.match(lines[lookahead])
            ):
                lookahead += 1
            if (
                lookahead > cursor
                and lookahead < len(lines)
                and _LIST_ITEM_RE.match(lines[lookahead])
            ):
                cursor = lookahead
                continue
            break

        drop = set(item_indexes)
        rebuilt: list[str] = []
        inserted = False
        for position, line in enumerate(lines):
            if position in drop:
                if not inserted:
                    rebuilt.extend(items)
                    inserted = True
                continue
            rebuilt.append(line)
        if not inserted:
            rebuilt[index + 1 : index + 1] = items
        new_text = "\n".join(rebuilt) + "\n"

    backup = config_path.with_name(config_path.name + ".bak")
    if not backup.exists():
        backup.write_text(text, encoding="utf-8")

    temporary = config_path.with_name(config_path.name + ".tmp")
    temporary.write_text(new_text, encoding="utf-8")
    os.replace(temporary, config_path)
