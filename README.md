# fund_fetcher

按数据源分库拉取公募基金**历史净值**与**基础信息**，支持全量与增量同步。

## 特性

- 配置 6 位公募基金代码，支持 `--codes` 临时指定或 `--all` 使用配置列表
- 内置 3 个数据源，**每个数据源一个独立 SQLite 库**，互不干扰
- 全量 / 增量两种模式，增量自动回补最近 N 天以吸收分红、拆分导致的净值修正
- 单基金、单数据源失败互不影响；失败原因写入数据库并汇总到退出码
- 当日净值未发布只提示"待更新"，不算失败（不内置节假日表）
- 净值以原始字符串存储，不做浮点转换，保留 `1.0460` 这类尾零

## 安装

```bash
pip install -r requirements.txt
```

Python 3.10+（开发环境 3.12）。

## 快速开始

```bash
# 1. 首次全量拉取（按配置文件的基金池与数据源）
python -m fund_fetcher sync --all --mode full

# 2. 之后增量更新
python -m fund_fetcher sync --all

# 3. 查看本地状态
python -m fund_fetcher status

# 4. 导出给 Excel / pandas 用
python -m fund_fetcher export --source eastmoney --code 000001 --format csv
```

## 命令

| 命令 | 说明 |
|---|---|
| `sync` | 拉取净值。`--mode full\|incremental`（默认 incremental）、`--since`/`--until`、`--dry-run` |
| `info` | 只拉取基金基础信息（名称、类型、经理、公司、规模、风险等级等） |
| `status` | 查看各数据源各基金的最新净值日、条数、状态、上次错误 |
| `export` | 导出为 CSV / JSON，默认写入 `data/exports/` |
| `sources` | 列出可用数据源 |
| `web` | 启动数据浏览网站（`--host` / `--port` / `--no-open`） |

通用参数：`--codes 000001,110022`、`--all`、`--sources eastmoney,danjuan`、`--workers 4`、`--config config.yaml`。

## 数据源

| 名称 | 说明 | 日增长率 | 备注 |
|---|---|---|---|
| `eastmoney` | 天天基金 | 接口直出 | 单页最多 20 条；不返回基金经理 |
| `danjuan` | 蛋卷基金 | 接口直出 | 不返回累计净值 |
| `sina` | 新浪财经 | 否，自动用相邻净值补算 | 信息字段较少，适合交叉校验 |

新增数据源：在 `fund_fetcher/sources/` 下实现 `Source` 的两个方法，并在 `sources/__init__.py` 的 `REGISTRY` 注册即可。

## 存储结构

```
data/
  eastmoney.db      # 每个数据源一个库
  danjuan.db
  sina.db
  exports/
```

每个库包含 4 张表：

```sql
nav         (code, date, nav, acc_nav, change_pct)   -- 主键 (code, date)
fund        (code, name, full_name, fund_type, company, manager,
             risk_level, found_date, scale, scale_date, status, raw_json, updated_at)
sync_state  (code, latest_date, last_sync_at, last_mode, last_status,
             row_count, last_error, pending_note)
sync_log    (id, code, mode, started_at, finished_at,
             fetched, inserted, updated, status, message)
```

- `nav` 与 `acc_nav` 是 **TEXT**，需要计算时用 `CAST(nav AS REAL)`。
- `scale` 统一为**亿元**（新浪不提供）。
- 写入使用 `INSERT ... ON CONFLICT DO UPDATE`，重复执行天然幂等。

常用查询：

```sql
-- 最近 30 个交易日的净值
SELECT date, nav, acc_nav, change_pct FROM nav
WHERE code = '000001' ORDER BY date DESC LIMIT 30;

-- 某基金各数据源对比（分别打开不同库）
ATTACH 'data/danjuan.db' AS dj;
SELECT a.date, a.nav AS em_nav, b.nav AS dj_nav
FROM nav a LEFT JOIN dj.nav b ON a.date = b.date
WHERE a.code = '000001' ORDER BY a.date DESC LIMIT 10;
```

## 全量与增量

- **full**：从最新一页翻到最早一页，`--since/--until` 可限定区间。
- **incremental**：读取本地最新净值日，从最新页往前翻到 `最新日 - overlap_days`；本地无数据时自动退化为全量。
- `overlap_days`（默认 7）用于覆盖基金分红、拆分后对历史净值的修正。
- `max_pages` 防止接口异常时无限翻页；触顶会记录警告。
- 同步新基金时会顺带补拉一次基础信息，`--no-info` 可关闭。

## 退出码

| 码 | 含义 |
|---|---|
| 0 | 全部成功（含"当日净值未发布"的待更新状态） |
| 1 | 有任务失败（网络 / 解析 / 数据源无数据） |
| 2 | 配置或参数错误 |

## 网页查看

```bash
python -m fund_fetcher web            # 默认 http://127.0.0.1:8000/，自动打开浏览器
python -m fund_fetcher web --port 9000 --no-open
python -m fund_fetcher web --host 0.0.0.0     # 局域网访问（无鉴权，勿暴露公网）
```

页面能力（逐屏字段与交互见 [docs/界面说明.md](docs/界面说明.md)）：

- **首页（持仓 Dashboard）**：只展示「配置」页选中的那一个数据源；顶部是累计买入、当前市值、净投入、总收益/收益率、当日收益、已实现收益；下方为持仓收益走势（总资产 + 累计收益，近3月/近6月/近1年/成立来）、资产配置环图、全部基金列表（日涨跌、持仓金额、持仓收益、占比、30日迷你走势，支持筛选/搜索/排序）、今日收益贡献、基金池涨跌榜、持仓集中度、数据健康和近3个月收益日历。
- **基金详情（已合并持仓）**：左侧基础信息、净值走势（区间 / 单位净值 / 累计净值切换、悬停显示净值与日涨跌幅）、日线明细分页、CSV 下载；右侧直接展示该基金持仓金额、当日/持仓收益、成本价、份额、持有天数、交易记录，并支持手动补录、编辑、逐条删除、清空。截图 / CSV 导入从顶栏「导入」进入。
- **设置弹窗**：顶部设置按钮打开弹窗，内含「基金池与同步」「数据源与存储」「数据源对比」「同步状态」「账户与云同步」五个标签页；静态站点隐藏「基金池与同步」并默认打开「数据源与存储」。
- **数据源对比**：同一代码在各源的累计收益率曲线与一致性偏差统计。
- **同步状态**：各源各基金的最新日期、状态、最近任务日志；静态版改为只读数据快照，不显示同步时间和任务日志。
- **配置与数据管理**：
  - 切换当前数据源（全局生效，持久化到 `data/settings.json`）
  - 基金池增删并保存回 `config.yaml`（保留注释，首次写入留 `.bak`）
  - 一键增量更新 / 全量拉取，后台线程执行、页面实时进度、可取消；关闭弹窗不中断
  - 查看运行参数、各数据源文件大小与记录数
  - 按数据源或整只基金删除本地数据（同步进行中会拒绝删除）

技术栈：Flask + 原生 JS + ECharts + GSAP + Supabase JS（ECharts、GSAP 与 Supabase JS 已内置在 `static/vendor/`，无需 CDN）。
界面为 Stitch「fund-desk」视觉体系：中性浅灰画布 `#f9fafb`、白色描边卡片 `#e5e7eb`、墨黑主色 `#18181b`、涨红跌绿；标题用 Baskervville 衬线、正文 PT Sans、数字 Source Code Pro，图标为自托管的 Material Symbols Outlined 子集；圆角按控件尺寸分 6/10/14/18px 与胶囊档，并使用 superellipse(2) 连续圆角（不支持 corner-shape 的浏览器自动回退普通圆角）、120ms ease-out；内容宽度 1440px，移动端 390px 起可用。
读接口直接查 `data/<source>.db`；写操作只有三个：改基金池、触发同步、删除数据。

| 接口 | 说明 |
|---|---|
| `GET /api/overview` | 总览、基金池、基金快照（最新净值 / 日涨跌 / 近30日净值点）与基金清单 |
| `GET /api/fund/<source>/<code>` | 单基金信息与最新净值 |
| `GET /api/nav/<source>/<code>?start=&end=` | 净值序列 |
| `GET /api/compare?code=` | 多源对比与偏差 |
| `GET /api/status` | 同步状态与日志 |
| `GET /api/export/<source>/<code>.csv` | 导出 CSV |
| `GET /api/config` | 配置快照、存储概况 |
| `GET /api/settings` | 当前数据源 |
| `PUT /api/settings` | 切换当前数据源（`{active_source}`） |
| `PUT /api/config/funds` | 保存基金池到 config.yaml |
| `POST /api/sync` | 启动后台同步（`{mode, codes, sources}`） |
| `GET /api/jobs/current` | 当前/最近一次同步任务进度 |
| `POST /api/jobs/cancel` | 取消排队中的任务 |
| `DELETE /api/fund/<source>/<code>` | 删除某只基金在单个数据源的数据 |
| `DELETE /api/fund/<code>` | 删除某只基金在所有数据源的数据 |

同步任务同一时间只允许一个；`/api/sync` 在已有任务运行时返回 409。网页关闭不影响后台任务，重新打开会接着显示进度。

基金详情支持深链接到指定视图，例如 `#/fund/eastmoney/000001?mode=acc&range=1Y`
（`mode`：`nav` / `acc`，`range`：`1M` / `3M` / `6M` / `1Y` / `3Y` / `ALL`）。
旧地址 `#/portfolio/<code>` 会自动跳转到对应基金详情；`#/config`、`#/status`、`#/compare/<code>` 会打开设置弹窗中的对应标签。

## 持仓（截图 / CSV 导入）

> GitHub Pages 静态版不支持服务端 OCR，但支持登录后导入 CSV 并写入 Supabase 持仓；支付宝截图识别仍只在本地 Flask 中可用。

本地版顶栏「导入」直接进入 `#/import`，支持两种方式；云端版只显示 CSV：

- **支付宝截图（仅本地版）**：上传后自动识别买入 / 卖出 / 转换并匹配基金代码；本地基金池没有时会按名称到天天基金搜索。交易关闭 / 已撤销的记录直接过滤；确认前可修改基金代码。
- **CSV 交易明细（本地版 / 云端版）**：先选择关联基金，再进入 `#/import/csv/<source>/<code>` 的简易 Excel 表格直接填写、增删行，支持从 Excel 粘贴多行；也可以上传已有 CSV 填充表格继续编辑，或先下载模板填写。云端版确认后写入当前 Supabase 账号的持仓。

CSV 格式：

```csv
交易时间,类型,金额,状态
2026-01-05 14:30:00,买入,1000.00,
2026-02-10 10:00:00,卖出,500.00,
2026-03-02,买入,800.00,
```

类型支持 买入/买/申购/认购/定投/buy 与 卖出/卖/赎回/sell；时间支持 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:MM[:SS]`；状态填「交易关闭」「已撤销」「cancelled」等会跳过；金额可带 `¥` 与千分位逗号。

持仓指标与支付宝口径一致：持仓金额、持仓成本价、持仓份额、持仓收益 / 收益率、当日收益 / 收益率；另外展示累计买入、累计卖出、净投入（买入 − 卖出）和「净投入 − 当前持仓金额」的成本差额。

- 成本用移动加权平均；卖出按确认净值折算份额并冲减成本
- 确认净值规则：交易日 15:00 前算当日，15:00 后算下一交易日，非交易日顺延
- 交易关闭不计入持仓；未计手续费（C 类一般为 0）
- 支持手动补录、逐条删除、按基金清空
- 「持有天数」按首次买入计算，支付宝「持仓时长」口径可能不同

截图识别依赖（可选）：

```bash
pip install -r requirements-ocr.txt   # paddleocr + paddlepaddle，体积较大
```

未安装时导入接口返回 503 并提示安装，手动录入仍可用。

数据存放：`data/portfolio.db`（与数据源无关）。

| 接口 | 说明 |
|---|---|
| `GET /api/portfolio` | 各基金持仓汇总 |
| `GET /api/portfolio/<code>` | 单基金持仓指标与交易流水 |
| `POST /api/portfolio/import` | 上传截图，返回识别结果（multipart `file`） |
| `POST /api/portfolio/transactions` | 批量写入交易 |
| `DELETE /api/portfolio/transaction/<id>` | 删除单条交易 |
| `DELETE /api/portfolio/<code>` | 清空某只基金的全部交易 |

## 部署到 GitHub Pages

项目支持把公开基金数据导出成静态站点：

```bash
python -m fund_fetcher static-export --out site
```

生成 `site/api/*.json`、`site/api/*.csv` 和静态页面，可直接部署到 GitHub Pages。静态模式保留只读行情、持仓录入/编辑和 CSV 导入；配置修改、同步触发、删除市场数据会被隐藏。

### Supabase 持仓

手机/公网持仓使用 Supabase Auth + RLS，不再依赖本地 SQLite：

1. 执行 `supabase/migrations/20261202000000_portfolio.sql`
2. 在 Supabase Auth 中关闭公开注册；账号由管理员在 Users 页面手动创建
3. 每个账号的持仓由 RLS 隔离，登录界面不提供自助注册入口
4. 在 Auth → URL Configuration 中把 Site URL 设为 Pages 地址
5. 在 GitHub 仓库 Secrets 中配置：
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
6. Pages 构建时 `static-export` 会生成 `site/static/supabase-config.js`

本地预览静态站时，也可以临时设置同名环境变量后再执行 `static-export`。`SUPABASE_ANON_KEY` 是公开密钥，真正的数据保护依赖 RLS。

### 本地登录与云同步

本地 Flask 支持用 Supabase 账号登录（与 Pages 同一账号），把本地交易和基金池同步到云端：

1. 执行 `supabase/migrations/20261204000000_user_settings.sql`（新增 `user_settings` 表，保存基金池）
2. 在项目根目录创建 `.env`（可复制 `.env.example`），填写 `SUPABASE_URL` 和 `SUPABASE_ANON_KEY`
3. 重启 `python -m fund_fetcher web`，顶栏会出现「登录云端」
4. 设置中心 →「账户与云同步」登录后：
   - **上传本地到云端**：以本地交易和基金池覆盖云端（先删除云端交易，再写入本地数据）
   - **从云端恢复到本地**：把云端交易合并到本地 SQLite（重复自动跳过），并用云端基金池覆盖 `config.yaml`
5. 静态版登录后会读取云端基金池，覆盖构建时的基金池列表

本地同步只使用 anon key + 登录用户 JWT，依赖 RLS 隔离；`service_role key` 仍然只用于脚本迁移，不能放进前端。

如需把旧数据一次性迁移到 Supabase，也可以继续使用脚本：

```bash
SUPABASE_URL=... \
SUPABASE_SERVICE_ROLE_KEY=... \
SUPABASE_USER_ID=... \
python scripts/migrate_portfolio_to_supabase.py --config config.yaml
```

`service_role key` 只允许在本地迁移脚本或私有后端使用，不能放进前端。

### SQLite 种子库

首次在本地跑一次全量，然后导出可提交的市场数据种子库：

```bash
python -m fund_fetcher sync --all --mode full
python scripts/export_seed_dbs.py --out seed
```

提交 `seed/eastmoney.db`、`seed/danjuan.db`、`seed/sina.db`。这些文件只包含公开基金数据，不包含 `portfolio.db`。Actions 恢复缓存后，如果某个市场数据库不存在，会自动从 `seed/` 复制，再执行增量同步，避免缓存丢失时从零全量。

### 自动更新

`.github/workflows/update-data.yml` 每天按 UTC 运行一次：

- 恢复 `data/*.db` 缓存
- 缓存缺失时用 `seed/*.db` 作为基线
- 执行增量同步
- 重新导出完整静态 JSON/CSV
- 部署到 GitHub Pages

JSON 每次都是完整快照，不在文件末尾直接追加；增量合并发生在 SQLite 的 `nav` 表中。

定时时间使用 UTC；默认 `0 22 * * *` 对应北京时间次日 06:00。首次使用时需要在仓库 Settings → Pages 中选择 “GitHub Actions” 作为部署源。

## 测试

```bash
pip install -r requirements-dev.txt
python -m pytest -q
```

解析逻辑用三家真实响应快照（`tests/fixtures/`）做离线测试，不联网。
