"""基金历史净值与基础信息采集工具。

按数据源分库存储（data/<source>.db），支持全量 / 增量两种拉取模式。
"""

from __future__ import annotations

import warnings

# 部分环境的 urllib3 / charset_normalizer 版本不匹配会刷屏，与业务无关
warnings.filterwarnings("ignore", message=".*doesn't match a supported version.*")

__version__ = "0.1.0"

__all__ = ["__version__"]
