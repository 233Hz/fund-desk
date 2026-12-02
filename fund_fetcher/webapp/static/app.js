/* =========================================================
   基金数据台 — 前端逻辑（原生 JS + ECharts）
   ========================================================= */
(() => {
  'use strict';

  const STATIC_MODE = Boolean(window.FUND_STATIC);
  const API_ROOT = STATIC_MODE ? 'api' : '/api';
  const staticUrl = (path) => `${API_ROOT}/${path}`;
  const API = {
    overview: STATIC_MODE ? staticUrl('overview.json') : '/api/overview',
    manifest: staticUrl('manifest.json'),
    fund: (s, c) =>
      STATIC_MODE
        ? staticUrl(`fund/${encodeURIComponent(s)}/${encodeURIComponent(c)}.json`)
        : `/api/fund/${encodeURIComponent(s)}/${encodeURIComponent(c)}`,
    nav: (s, c) =>
      STATIC_MODE
        ? staticUrl(`nav/${encodeURIComponent(s)}/${encodeURIComponent(c)}.json`)
        : `/api/nav/${encodeURIComponent(s)}/${encodeURIComponent(c)}`,
    compare: (c) =>
      STATIC_MODE
        ? staticUrl(`compare/${encodeURIComponent(c)}.json`)
        : `/api/compare?code=${encodeURIComponent(c)}`,
    status: STATIC_MODE ? staticUrl('status.json') : '/api/status',
    exportCsv: (s, c) =>
      STATIC_MODE
        ? staticUrl(`export/${encodeURIComponent(s)}/${encodeURIComponent(c)}.csv`)
        : `/api/export/${encodeURIComponent(s)}/${encodeURIComponent(c)}.csv`,
    config: '/api/config',
    configFunds: '/api/config/funds',
    sync: '/api/sync',
    jobCurrent: STATIC_MODE ? staticUrl('jobs/current.json') : '/api/jobs/current',
    jobCancel: '/api/jobs/cancel',
    settings: STATIC_MODE ? staticUrl('settings.json') : '/api/settings',
    portfolio: '/api/portfolio',
    portfolioDetail: (c) => `/api/portfolio/${encodeURIComponent(c)}`,
    portfolioImport: '/api/portfolio/import',
    portfolioTransactions: '/api/portfolio/transactions',
    portfolioTx: (id) => `/api/portfolio/transaction/${encodeURIComponent(id)}`,
    portfolioClear: (c) => `/api/portfolio/${encodeURIComponent(c)}`,
    deleteFund: (s, c) => `/api/fund/${encodeURIComponent(s)}/${encodeURIComponent(c)}`,
    deleteFundAll: (c) => `/api/fund/${encodeURIComponent(c)}`,
  };

  const RANGE_DAYS = { '1M': 31, '3M': 92, '6M': 183, '1Y': 366, '3Y': 1096, ALL: null };
  const RANGE_LABELS = { '1M': '近1月', '3M': '近3月', '6M': '近6月', '1Y': '近1年', '3Y': '近3年', ALL: '成立来' };
  const SOURCE_COLOR = { eastmoney: '#f5a623', danjuan: '#1677ff', sina: '#722ed1' };
  const SERIES_COLOR = { nav: '#1677ff', acc: '#1677ff', ret: '#1677ff' };
  const STATUS_CLASS = { '正常': 'ok', '待更新': '待更新', '失败': '失败', '未同步': '未同步', '无数据': '无数据' };
  const PAGE_SIZE = 50;

  const state = {
    overview: null,
    activeSource: '',
    query: '',
    chart: null,
    fund: null,
    fundCache: new Map(),
    range: '1Y',
    mode: 'nav',
    page: 1,
    config: null,
    pool: [],
    poolDirty: false,
    job: null,
    jobPoll: null,
    portfolio: null,
    portfolioCode: '',
    portfolioDetail: null,
    importResult: null,
    importBusy: false,
    manifest: null,
    navCache: new Map(),
    authEmail: '',
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const view = () => document.getElementById('view');

  /* ------------------------------------------------------------ utils */
  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

  const UNKNOWN_NAME = '未获取名称';
  const displayName = (name) => {
    const text = name === null || name === undefined ? '' : String(name).trim();
    return text && text !== '-' ? text : UNKNOWN_NAME;
  };

  function num(value, digits = 4) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed.toFixed(digits) : '—';
  }

  function int(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed.toLocaleString('zh-CN') : '0';
  }

  function signed(value, digits = 2) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return '—';
    return `${parsed > 0 ? '+' : ''}${parsed.toFixed(digits)}%`;
  }

  function money(value, digits = 2) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return '—';
    return parsed.toLocaleString('zh-CN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function signedMoney(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return '—';
    const sign = parsed > 0 ? '+' : parsed < 0 ? '-' : '';
    return `${sign}${Math.abs(parsed).toLocaleString('zh-CN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  function yuan(value) {
    return `¥${money(Math.abs(Number(value) || 0))}`;
  }

  function signedYuan(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return '—';
    return `${parsed > 0 ? '+' : parsed < 0 ? '-' : ''}¥${money(Math.abs(parsed))}`;
  }

  function signClass(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed === 0) return 'flat';
    return parsed > 0 ? 'up' : 'down';
  }

  function shortTime(value) {
    if (!value) return '—';
    return String(value).replace('T', ' ').slice(0, 16);
  }

  function hexA(hex, alpha) {
    const value = hex.replace('#', '');
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function dayOffset(dateStr, days) {
    const date = new Date(`${dateStr}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function sliceRange(rows, range) {
    if (!rows.length) return [];
    const days = RANGE_DAYS[range];
    if (!days) return rows;
    const start = dayOffset(rows[rows.length - 1][0], -days);
    return rows.filter((row) => row[0] >= start);
  }

  // 稀疏显示完整日期，避免长区间把"2026-01"重复标成同一个月份
  function axisLabelConfig(dates) {
    return {
      color: '#86909c',
      fontSize: 10,
      interval: Math.max(0, Math.ceil(dates.length / 8) - 1),
      formatter: (value) => String(value),
    };
  }

  function statusPill(label) {
    return `<span class="pill status-${STATUS_CLASS[label] || '未同步'}">${esc(label)}</span>`;
  }

  function sourcePill(source, label) {
    return `<span class="pill source-${esc(source)}">${esc(label)}</span>`;
  }

  async function request(url, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.body) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, { ...options, headers });
    let payload = null;
    try {
      payload = await response.json();
    } catch (_) {
      payload = null;
    }
    if (!response.ok) {
      throw new Error((payload && payload.error) || `请求失败（HTTP ${response.status}）`);
    }
    return payload;
  }

  const api = (url) => request(url);

  function toast(message, kind = 'info') {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const node = document.createElement('div');
    node.className = `toast ${kind}`;
    node.textContent = message;
    root.appendChild(node);
    setTimeout(() => node.classList.add('leaving'), 2600);
    setTimeout(() => node.remove(), 3200);
  }

  function disposeChart() {
    if (state.chart) {
      state.chart.dispose();
      state.chart = null;
    }
  }

  function errorBox(error) {
    return `<div class="error-box">加载失败：${esc(error && error.message ? error.message : error)}</div>`;
  }

  /* ------------------------------------------------------------ boot */
  async function boot() {
    bindEvents();
    if (STATIC_MODE) {
      const configTab = document.querySelector('.tabs a[data-tab="config"]');
      if (configTab) configTab.hidden = true;
      if (window.FundCloud && window.FundCloud.isConfigured()) {
        try {
          const session = await window.FundCloud.getSession();
          state.authEmail = (session && session.user && session.user.email) || '';
        } catch (_) {
          /* 没有会话不阻塞公开数据加载 */
        }
        window.FundCloud.onAuthChange((_event, session) => {
          state.authEmail = (session && session.user && session.user.email) || '';
          if (currentRoute().name === 'portfolio') route();
        });
      }
    }
    try {
      const settings = await api(API.settings);
      if (settings && settings.active_source) state.activeSource = settings.active_source;
    } catch (_) {
      /* 设置接口不可用时退回到第一个有数据的数据源 */
    }
    await refreshOverview();
    window.addEventListener('hashchange', route);
    await route();
    try {
      const job = await api(API.jobCurrent);
      if (job) {
        state.job = job;
        renderJobBadge(job);
        renderJobPanel(job);
        if (job.status === 'running') startJobPolling();
      }
    } catch (_) {
      /* 后台任务状态不可用时不影响页面 */
    }
  }

  async function refreshOverview(spin = false) {
    const button = document.getElementById('refresh-btn');
    if (spin && button) button.classList.add('spinning');
    try {
      state.overview = await api(API.overview);
      state.fundCache.clear();
      renderSidebar();
      renderTopMeta();
    } catch (error) {
      const hint = document.getElementById('sync-hint');
      if (hint) hint.textContent = '加载失败';
      console.error(error);
    } finally {
      if (spin && button) setTimeout(() => button.classList.remove('spinning'), 400);
    }
  }

  /* --------------------------------------------------------- sidebar */
  function sourceInfo(name = state.activeSource, overview = state.overview) {
    if (!overview) return null;
    return overview.sources.find((source) => source.name === name) || null;
  }

  function resolveActiveSource() {
    if (state.activeSource && sourceInfo(state.activeSource)) return state.activeSource;
    const overview = state.overview;
    if (!overview) return '';
    const withData = overview.sources.find((source) => source.available && source.funds.length);
    const available = overview.sources.find((source) => source.available);
    const fallback = withData || available || overview.sources[0];
    return fallback ? fallback.name : '';
  }

  function activeSourceData() {
    return sourceInfo(resolveActiveSource());
  }

  function activeFunds() {
    const source = activeSourceData();
    if (!source || !source.available) return [];
    return source.funds.map((fund) => ({
      ...fund,
      source: source.name,
      sourceLabel: source.label,
    }));
  }

  function allFunds(overview = state.overview) {
    if (!overview) return [];
    const items = [];
    for (const source of overview.sources) {
      for (const fund of source.funds) {
        items.push({ ...fund, source: source.name, sourceLabel: source.label });
      }
    }
    return items;
  }

  function renderSidebar() {
    const overview = state.overview;
    const list = document.getElementById('fund-list');
    if (!overview) {
      list.innerHTML = '<div class="group-label">暂无数据</div>';
      return;
    }

    const source = activeSourceData();
    if (!source) {
      list.innerHTML = '<div class="group-label">还没有选择数据源</div>';
      return;
    }
    if (!source.available) {
      list.innerHTML = `<div class="group-label">${esc(source.label)} 暂无本地数据</div>`;
      return;
    }

    const query = state.query.trim().toLowerCase();
    const funds = source.funds.filter(
      (fund) =>
        !query ||
        fund.code.includes(query) ||
        (fund.name || '').toLowerCase().includes(query)
    );

    const blocks = [`<div class="group-label">${esc(source.label)} · ${funds.length}</div>`];
    for (const fund of funds) {
      blocks.push(`
        <button class="fund-item" data-source="${esc(source.name)}" data-code="${esc(fund.code)}" title="${esc(fund.name || fund.code)}">
          <span class="dot ${esc(source.name)}"></span>
          <span class="name">${esc(displayName(fund.name))}</span>
          <span class="code">${esc(fund.code)}</span>
        </button>`);
    }
    list.innerHTML = blocks.length > 1 ? blocks.join('') : '<div class="group-label">没有匹配的基金</div>';
    highlightActive();
  }

  function highlightActive() {
    const parts = currentRoute();
    const activeSource = parts.name === 'fund' ? parts.parts[1] : null;
    const activeCode = parts.name === 'fund' ? parts.parts[2] : null;
    document.querySelectorAll('.fund-item').forEach((item) => {
      const on = item.dataset.source === activeSource && item.dataset.code === activeCode;
      item.classList.toggle('active', on);
    });
  }

  function renderTopMeta() {
    const overview = state.overview;
    const target = document.getElementById('topbar-meta');
    if (!overview || !target) return;
    const source = activeSourceData();
    const label = source ? source.label : '未选择数据源';
    const funds = source ? source.funds.length : 0;
    const rows = source ? source.funds.reduce((sum, fund) => sum + (fund.rows || 0), 0) : 0;
    const lastSync = source
      ? source.funds.reduce(
          (acc, fund) => (fund.last_sync && (!acc || fund.last_sync > acc) ? fund.last_sync : acc),
          null
        )
      : null;
    target.textContent = `${label} · ${int(funds)} 只基金 · ${int(rows)} 条记录 · 最近同步 ${shortTime(lastSync)}`;
    const hint = document.getElementById('sync-hint');
    if (hint) hint.textContent = `预期最新交易日 ${overview.expected_date}`;
  }

  /* ---------------------------------------------------------- router */
  function currentRoute() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [path, query = ''] = raw.split('?');
    const parts = path.split('/').filter(Boolean);
    return {
      name: parts[0] || 'overview',
      parts,
      params: new URLSearchParams(query),
    };
  }

  async function route() {
    if (!state.overview) await refreshOverview();
    const route = currentRoute();
    disposeChart();
    document.querySelectorAll('.tabs a').forEach((link) => {
      const tab = link.dataset.tab;
      const active =
        tab === route.name || (route.name === 'fund' && tab === 'overview');
      link.classList.toggle('active', active);
    });
    highlightActive();
    view().innerHTML = '<div class="loading">加载中…</div>';

    if (route.name === 'fund' && route.parts[1] && route.parts[2]) {
      const modeParam = route.params.get('mode');
      const rangeParam = route.params.get('range');
      if (modeParam && ['nav', 'acc'].includes(modeParam)) {
        state.mode = modeParam;
      }
      if (rangeParam && RANGE_DAYS[rangeParam] !== undefined) {
        state.range = rangeParam;
      }
      renderFund(route.parts[1], route.parts[2]);
    } else if (route.name === 'compare') {
      renderCompare(route.parts[1] || '');
    } else if (route.name === 'portfolio') {
      renderPortfolio(route.parts[1] || '');
    } else if (route.name === 'status') {
      renderStatus();
    } else if (route.name === 'config') {
      if (STATIC_MODE) {
        location.hash = '#/overview';
        return;
      }
      renderConfig();
    } else {
      renderOverview();
    }
  }

  /* -------------------------------------------------------- overview */
  async function renderOverview() {
    if (!state.overview) await refreshOverview();
    const overview = state.overview;
    const root = view();
    const source = activeSourceData();

    if (!overview || !source) {
      root.innerHTML = `
        <div class="page-head"><div><h1 class="page-title">概览</h1><p class="page-sub">${STATIC_MODE ? '还没有可展示的静态数据' : '还没有选择数据源'}</p></div></div>
        <div class="card"><div class="empty">
          <h3>${STATIC_MODE ? '等待第一次同步' : '先去配置页选一个数据源'}</h3>
          <p>${STATIC_MODE ? 'GitHub Actions 完成同步并部署后，这里会出现基金数据。' : '数据源在「配置」页统一管理，首页只展示选中的那一个。'}</p>
          ${STATIC_MODE ? '' : '<a class="btn primary" href="#/config">打开配置</a>'}
        </div></div>`;
      return;
    }

    if (!source.available || !source.funds.length) {
      root.innerHTML = `
        <div class="page-head">
          <div><h1 class="page-title">概览</h1><p class="page-sub">当前数据源：${esc(source.label)}</p></div>
          ${STATIC_MODE ? '' : '<a class="btn" href="#/config">切换数据源</a>'}
        </div>
        <div class="card"><div class="empty">
          <h3>${esc(source.label)} 还没有数据</h3>
          <p>${STATIC_MODE ? '等待 GitHub Actions 完成同步并重新部署。' : '可以在「配置」页一键同步，或运行命令：'}</p>
          ${STATIC_MODE ? '' : '<code>python -m fund_fetcher sync --all</code>'}
        </div></div>`;
      return;
    }

    const funds = source.funds.slice().sort((a, b) => a.code.localeCompare(b.code));
    const rowsCount = funds.reduce((sum, fund) => sum + (fund.rows || 0), 0);
    const lastSync = funds.reduce(
      (acc, fund) => (fund.last_sync && (!acc || fund.last_sync > acc) ? fund.last_sync : acc),
      null
    );
    const latest = funds.reduce(
      (acc, fund) => (fund.latest && (!acc || fund.latest > acc) ? fund.latest : acc),
      null
    );

    const cards = [
      ['数据源', source.label, `共 ${overview.sources.filter((item) => item.available).length} 个可用`],
      ['基金数量', int(funds.length), '当前数据源'],
      ['净值记录', int(rowsCount), '当前数据源'],
      ['最近同步', shortTime(lastSync), `最新净值日 ${latest || '—'}`],
    ];

    const rows = funds
      .map(
        (fund) => `<tr>
          <td class="num muted">${esc(fund.code)}</td>
          <td>${esc(displayName(fund.name))}</td>
          <td class="num">${esc(fund.latest || '—')}</td>
          <td class="num">${int(fund.rows)}</td>
          <td>${statusPill(fund.status)}</td>
          <td>${esc(shortTime(fund.last_sync))}</td>
          <td><a class="link" href="#/fund/${esc(source.name)}/${esc(fund.code)}">查看</a>
              &nbsp;<a class="link" href="#/compare/${esc(fund.code)}">对比</a></td>
        </tr>`
      )
      .join('');

    root.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">概览</h1>
          <p class="page-sub">当前数据源：${esc(source.label)}${STATIC_MODE ? ' · 静态数据' : ` · 数据目录 ${esc(overview.data_dir)}`}</p>
        </div>
        ${STATIC_MODE ? '' : '<a class="btn" href="#/config">切换数据源</a>'}
      </div>
      <div class="stat-grid">${cards
        .map(
          ([label, value, hint]) => `<div class="card stat-card">
            <div class="label">${esc(label)}</div>
            <div class="value">${esc(value)}</div>
            <div class="hint">${esc(hint)}</div>
          </div>`
        )
        .join('')}</div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">基金清单</span>
          <span class="panel-sub">${esc(source.label)} · ${funds.length} 只</span>
          <div class="panel-actions"><a class="btn" href="#/status">查看同步状态</a></div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th class="num">代码</th><th>名称</th><th class="num">最新净值日</th><th class="num">记录数</th><th>状态</th><th>上次同步</th><th>操作</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
  }

  /* ------------------------------------------------------------ fund */
  async function loadFund(source, code) {
    const key = `${source}:${code}`;
    if (state.fundCache.has(key)) return state.fundCache.get(key);
    const [detail, nav] = await Promise.all([api(API.fund(source, code)), api(API.nav(source, code))]);
    const payload = { source, code, detail, rows: nav.rows };
    state.fundCache.set(key, payload);
    return payload;
  }

  async function renderFund(source, code) {
    try {
      const payload = await loadFund(source, code);
      state.fund = payload;
      state.page = 1;
      paintFund();
    } catch (error) {
      view().innerHTML = errorBox(error);
    }
  }

  function paintFund() {
    disposeChart();
    const payload = state.fund;
    if (!payload) return;
    const { detail, rows, source } = payload;
    const info = detail.info || {};
    const latest = detail.latest || {};
    const stats = detail.stats || {};
    const label = detail.label || source;
    const accDiffers = rows.some(
      (row) =>
        row[1] !== null &&
        row[1] !== undefined &&
        row[2] !== null &&
        row[2] !== undefined &&
        Number(row[1]) !== Number(row[2])
    );
    if (state.mode === 'acc' && !accDiffers) state.mode = 'nav';
    if (state.mode !== 'acc') state.mode = 'nav';
    const freshness =
      detail.state && detail.state.last_status === 'failed'
        ? '失败'
        : !stats.end
          ? '无数据'
          : stats.end < detail.expected_date
            ? '待更新'
            : '正常';

    const change = latest.change_pct;
    const name = displayName(info.name);
    const pins = [
      ['基金代码', detail.code, true],
      ['基金类型', info.fund_type || '—'],
      ['基金经理', info.manager || '—'],
      ['基金公司', info.company || '—'],
      ['成立日期', info.found_date || '—', true],
      ['资产规模', info.scale ? `${info.scale} 亿元` : '—'],
      ['风险等级', info.risk_level ? `R${info.risk_level}` : '—'],
      ['数据区间', stats.start ? `${stats.start} ~ ${stats.end}` : '—', true],
    ];

    const rangeButtons = Object.keys(RANGE_DAYS)
      .map(
        (range) =>
          `<button data-range="${range}" class="${state.range === range ? 'active' : ''}">${RANGE_LABELS[range] || range}</button>`
      )
      .join('');

    const modeButtons = `
      <button data-mode="nav" class="${state.mode === 'nav' ? 'active' : ''}">单位净值</button>
      <button data-mode="acc" class="${state.mode === 'acc' ? 'active' : ''}" ${accDiffers ? '' : 'disabled title="该基金累计净值与单位净值相同或数据源不提供"'}>累计净值</button>`;

    view().innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">基金详情</h1>
          <p class="page-sub">${esc(label)} · ${esc(detail.code)}</p>
        </div>
        <div class="form-row">
          ${STATIC_MODE ? '' : `<button class="btn danger" data-action="delete-source" data-source="${esc(source)}" data-code="${esc(detail.code)}">删除本源数据</button>`}
          <a class="btn" href="#/compare/${esc(detail.code)}">与其他数据源对比</a>
        </div>
      </div>

      <div class="card fund-head">
        <div>
          <div class="fund-title-row">
            <h1>${esc(name)}</h1>
            ${sourcePill(source, label)}
            ${statusPill(freshness)}
          </div>
          <div class="fund-sub">
            <span>${esc(detail.code)}</span><span class="sep">/</span>
            <span>${esc(info.fund_type || '—')}</span><span class="sep">/</span>
            <span>${esc(info.company || '—')}</span>
            ${info.full_name ? `<span class="sep">/</span><span>${esc(info.full_name)}</span>` : ''}
          </div>
        </div>
        <div class="latest-box">
          <div class="label">最新单位净值</div>
          <div class="value">${num(latest.nav)}</div>
          <div class="change ${signClass(change)}">${change === null || change === undefined ? '—' : signed(change)}</div>
          <div class="date">${esc(latest.date || '—')}</div>
        </div>
      </div>

      <div class="card panel">
        <div class="info-grid">
          ${pins
        .map(
          ([key, value, mono]) => `<div class="info-item">
                <div class="k">${esc(key)}</div>
                <div class="v ${mono ? 'mono' : ''}">${esc(value)}</div>
              </div>`
        )
        .join('')}
        </div>
      </div>

      <div class="card panel">
        <div class="toolbar">
          <div class="seg">${rangeButtons}</div>
          <div class="seg">${modeButtons}</div>
          <div class="spacer"></div>
          <a class="btn" href="${API.exportCsv(source, detail.code)}" download>导出 CSV</a>
        </div>
        <div id="nav-chart" class="chart"></div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">净值明细</span>
          <span class="panel-sub" id="table-sub"></span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>日期</th><th class="num">单位净值</th><th class="num">累计净值</th><th class="num">日增长率</th></tr></thead>
            <tbody id="nav-table-body"></tbody>
          </table>
        </div>
        <div class="pagination" id="pagination"></div>
      </div>`;

    drawNavChart();
    paintTable();
  }

  function drawNavChart() {
    const container = document.getElementById('nav-chart');
    if (!container) return;
    if (!window.echarts) {
      container.innerHTML = '<div class="empty"><h3>图表库未加载</h3><p>需要访问 CDN 才能渲染图表，数据表格仍可正常查看。</p></div>';
      return;
    }
    const rows = sliceRange(state.fund.rows, state.range);
    const dates = rows.map((row) => row[0]);
    const nav = rows.map((row) => (row[1] === null ? null : Number(row[1])));
    const acc = rows.map((row) => (row[2] === null ? null : Number(row[2])));
    const accDiffers = rows.some(
      (row) => row[1] !== null && row[2] !== null && Number(row[1]) !== Number(row[2])
    );
    const useAcc = state.mode === 'acc' && accDiffers;

    const chart = echarts.init(container, null, { renderer: 'canvas' });
    state.chart = chart;
    chart.setOption({
      animationDuration: 350,
      grid: { left: 12, right: 16, top: 18, bottom: 38, containLabel: true },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(255,255,255,.98)',
        borderColor: '#e5e6eb',
        padding: [8, 12],
        textStyle: { color: '#1a1a1a', fontSize: 12 },
        axisPointer: { type: 'line', lineStyle: { color: '#d9dde3' } },
        formatter: (params) => {
          if (!params || !params.length) return '';
          const row = rows[params[0].dataIndex];
          if (!row) return '';
          const [date, navValue, accValue, pct] = row;
          const line = (label, value, color) => `<div style="display:flex;gap:24px;justify-content:space-between;line-height:1.75">
            <span><span style="display:inline-block;width:7px;height:7px;border-radius:2px;background:${color};margin-right:6px"></span>${label}</span>
            <b style="font-family:var(--mono)">${value}</b>
          </div>`;
          const lines = [
            `<div style="color:#86909c;font-size:11px;margin-bottom:5px">${esc(date)}</div>`,
          ];
          lines.push(line('单位净值', navValue === null || navValue === undefined ? '—' : num(navValue), SERIES_COLOR.nav));
          if (accDiffers) {
            lines.push(line('累计净值', accValue === null || accValue === undefined ? '—' : num(accValue), SERIES_COLOR.acc));
          }
          const hasPct = pct !== null && pct !== undefined && pct !== '';
          lines.push(
            line(
              '日涨跌幅',
              hasPct ? signed(pct) : '—',
              hasPct ? (Number(pct) >= 0 ? '#f53f3f' : '#00b578') : '#86909c'
            )
          );
          return lines.join('');
        },
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: '#e5e6eb' } },
        axisTick: { show: false },
        axisLabel: axisLabelConfig(dates),
      },
      yAxis: [
        {
          type: 'value',
          scale: true,
          position: 'left',
          axisLabel: { color: '#86909c', fontSize: 10 },
          splitLine: { lineStyle: { color: '#f2f3f5' } },
          axisLine: { show: false },
        },
      ],
      series: [
        useAcc
          ? lineSeries('累计净值', acc, SERIES_COLOR.acc, true)
          : lineSeries('单位净值', nav, SERIES_COLOR.nav, true),
      ],
    });
  }

  function lineSeries(name, data, color, area) {
    return {
      name,
      type: 'line',
      data,
      showSymbol: false,
      symbol: 'circle',
      symbolSize: 5,
      connectNulls: false,
      lineStyle: { width: 2, color },
      itemStyle: { color },
      emphasis: { focus: 'series' },
      areaStyle: area
        ? {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: hexA(color, 0.26) },
            { offset: 1, color: hexA(color, 0) },
          ]),
        }
        : undefined,
    };
  }

  function paintTable() {
    const payload = state.fund;
    if (!payload) return;
    const rows = sliceRange(payload.rows, state.range).slice().reverse();
    const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    state.page = Math.min(Math.max(1, state.page), totalPages);
    const pageRows = rows.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);

    const body = document.getElementById('nav-table-body');
    const pagination = document.getElementById('pagination');
    const sub = document.getElementById('table-sub');
    if (!body || !pagination) return;

    body.innerHTML = pageRows
      .map((row) => {
        const [date, nav, acc, pct] = row;
        return `<tr>
          <td>${esc(date)}</td>
          <td class="num">${num(nav)}</td>
          <td class="num muted">${acc === null || acc === undefined ? '—' : num(acc)}</td>
          <td class="num ${signClass(pct)}">${pct === null || pct === undefined ? '—' : signed(pct)}</td>
        </tr>`;
      })
      .join('');

    if (sub) sub.textContent = `${state.range === 'ALL' ? '全部' : state.range} · ${int(rows.length)} 条`;

    pagination.innerHTML = `
      <span>第 ${state.page} / ${totalPages} 页 · 共 ${int(rows.length)} 条</span>
      <span class="pages">
        <button data-page="first" ${state.page <= 1 ? 'disabled' : ''}>首页</button>
        <button data-page="prev" ${state.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="next" ${state.page >= totalPages ? 'disabled' : ''}>下一页</button>
        <button data-page="last" ${state.page >= totalPages ? 'disabled' : ''}>末页</button>
      </span>`;
  }

  /* --------------------------------------------------------- compare */
  function uniqueCodes() {
    const map = new Map();
    for (const fund of allFunds()) {
      if (!map.has(fund.code)) map.set(fund.code, displayName(fund.name));
    }
    return Array.from(map, ([code, name]) => ({ code, name })).sort((a, b) => a.code.localeCompare(b.code));
  }

  async function renderCompare(code) {
    const codes = uniqueCodes();
    const active = code || (codes[0] && codes[0].code) || '';

    view().innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">数据源对比</h1>
          <p class="page-sub">同一只基金在不同数据源下的净值走势与一致性</p>
        </div>
      </div>
      <div class="card panel">
        <div class="panel-body">
          <form class="compare-form" id="compare-form">
            <input id="compare-code" list="compare-codes" value="${esc(active)}" placeholder="输入 6 位基金代码" autocomplete="off" spellcheck="false">
            <datalist id="compare-codes">
              ${codes.map((item) => `<option value="${esc(item.code)}">${esc(item.name)}</option>`).join('')}
            </datalist>
            <button class="btn primary" type="submit">对比</button>
            <span class="panel-sub">收益率以各源自身最早净值为基准</span>
          </form>
        </div>
      </div>
      <div id="compare-body"></div>`;

    const form = document.getElementById('compare-form');
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const value = (document.getElementById('compare-code').value || '').trim();
        if (!/^\d{6}$/.test(value)) {
          document.getElementById('compare-body').innerHTML = '<div class="error-box">请输入 6 位数字基金代码</div>';
          return;
        }
        location.hash = `#/compare/${value}`;
      });
    }

    if (!active) {
      document.getElementById('compare-body').innerHTML =
        '<div class="card"><div class="empty"><h3>还没有可对比的数据</h3><p>先同步至少一个数据源。</p></div></div>';
      return;
    }

    await loadCompare(active);
  }

  async function loadCompare(code) {
    const body = document.getElementById('compare-body');
    if (!body) return;
    body.innerHTML = '<div class="loading">加载中…</div>';
    try {
      const data = await api(API.compare(code));
      if (!data.sources.length) {
        body.innerHTML = `<div class="card"><div class="empty"><h3>没有 ${esc(code)} 的数据</h3><p>该代码尚未在任何数据源中同步。</p></div></div>`;
        return;
      }
      paintCompare(data);
    } catch (error) {
      body.innerHTML = errorBox(error);
    }
  }

  function paintCompare(data) {
    const body = document.getElementById('compare-body');
    const sourceSeries = data.sources.map((item) => {
      const map = new Map(item.rows.map(([date, nav]) => [date, Number(nav)]));
      const base = Number(item.rows[0][1]);
      return { ...item, map, base };
    });

    const union = Array.from(
      new Set(sourceSeries.flatMap((item) => item.rows.map((row) => row[0])))
    ).sort();

    const charts = sourceSeries.map((item) => ({
      name: item.label,
      source: item.source,
      isBaseline: item.source === data.baseline,
      data: union.map((date) => {
        const value = item.map.get(date);
        return value !== undefined && item.base ? (value / item.base - 1) * 100 : null;
      }),
      color: SOURCE_COLOR[item.source] || '#1677ff',
      dash: { eastmoney: 'solid', danjuan: [8, 5], sina: [3, 4] }[item.source] || 'solid',
    }));

    const deviations = sourceSeries
      .map((item) => (item.vs_baseline ? item.vs_baseline.max_diff_pct : null))
      .filter((value) => value !== null && value !== undefined);
    const maxDeviation = deviations.length ? Math.max(...deviations) : null;
    const consistency =
      maxDeviation === null
        ? '仅一个数据源'
        : maxDeviation <= 0.1
          ? `数据一致（最大偏差 ${maxDeviation.toFixed(3)}%）`
          : `存在差异（最大偏差 ${maxDeviation.toFixed(3)}%）`;

    const statsRows = sourceSeries
      .map((item) => {
        const vs = item.vs_baseline;
        const diff =
          vs && vs.max_diff_pct !== null && vs.max_diff_pct !== undefined
            ? `${vs.max_diff_pct.toFixed(3)}% <span class="muted">(${esc(vs.max_diff_date || '')})</span>`
            : '基准';
        return `<tr>
          <td>${sourcePill(item.source, item.label)}</td>
          <td>${esc(displayName(item.name))}</td>
          <td class="num">${int(item.stats.count)}</td>
          <td class="num">${esc(item.stats.start)}</td>
          <td class="num">${esc(item.stats.end)}</td>
          <td class="num">${num(item.stats.latest_nav)}</td>
          <td class="num">${diff}</td>
        </tr>`;
      })
      .join('');

    body.innerHTML = `
      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">${esc(data.code)} 累计收益率对比</span>
          <span class="panel-sub">${union.length} 个交易日</span>
          <div class="panel-actions">
            <span class="pill ${maxDeviation !== null && maxDeviation <= 0.1 ? 'status-ok' : 'status-待更新'}">${esc(consistency)}</span>
          </div>
        </div>
        <div class="toolbar">
          <div class="legend-list">
            ${sourceSeries
        .map(
          (item) =>
            `<span><i class="dot ${esc(item.source)}" style="display:inline-block"></i>${esc(item.label)}</span>`
        )
        .join('')}
          </div>
        </div>
        <div id="compare-chart" class="chart"></div>
        <div class="note-line">偏差 = 与基准源（${esc(data.baseline || '—')}）在共同交易日上的最大相对差异，单位净值四舍五入等正常误差一般在 0.1% 内。</div>
      </div>

      <div class="card panel">
        <div class="panel-head"><span class="panel-title">数据源统计</span></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>数据源</th><th>名称</th><th class="num">记录数</th><th class="num">起始</th><th class="num">最新</th><th class="num">最新净值</th><th class="num">相对基准最大偏差</th></tr></thead>
            <tbody>${statsRows}</tbody>
          </table>
        </div>
      </div>`;

    drawCompareChart(charts, union);
  }

  function drawCompareChart(charts, dates) {
    const container = document.getElementById('compare-chart');
    if (!container) return;
    if (!window.echarts) {
      container.innerHTML = '<div class="empty">图表库未加载，无法渲染对比曲线。</div>';
      return;
    }
    const chart = echarts.init(container, null, { renderer: 'canvas' });
    state.chart = chart;
    const longRange = dates.length > 240;
    chart.setOption({
      animationDuration: 350,
      grid: { left: 12, right: 20, top: 24, bottom: longRange ? 62 : 42, containLabel: true },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(255,255,255,.98)',
        borderColor: '#e5e6eb',
        textStyle: { color: '#1a1a1a', fontSize: 12 },
        formatter: (params) => {
          if (!params || !params.length) return '';
          const lines = [
            `<div style="color:#86909c;font-size:11px;margin-bottom:5px">${esc(params[0].axisValue)}</div>`,
          ];
          for (const item of params) {
            if (item.value === null || item.value === undefined) continue;
            lines.push(
              `<div style="display:flex;gap:16px;justify-content:space-between;line-height:1.7">
                <span><span style="display:inline-block;width:7px;height:7px;border-radius:2px;background:${item.color};margin-right:6px"></span>${esc(item.seriesName)}</span>
                <b style="font-family:var(--mono)">${signed(item.value)}</b>
              </div>`
            );
          }
          return lines.join('');
        },
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: '#e5e6eb' } },
        axisTick: { show: false },
        axisLabel: axisLabelConfig(dates),
      },
      yAxis: [{
        type: 'value',
        scale: true,
        axisLabel: { color: '#86909c', fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: '#f2f3f5' } },
        axisLine: { show: false },
      }],
      dataZoom: [
        { type: 'inside', throttle: 50 },
        ...(longRange
          ? [{
            type: 'slider',
            height: 16,
            bottom: 8,
            borderColor: 'transparent',
            backgroundColor: '#f5f6f8',
            fillerColor: 'rgba(22,119,255,.15)',
            handleStyle: { color: '#1677ff' },
            textStyle: { color: '#86909c', fontSize: 10 },
          }]
          : []),
      ],
      series: charts.map((item) => ({
        name: item.name,
        type: 'line',
        data: item.data,
        showSymbol: false,
        connectNulls: false,
        // 基准源画成半透明粗线铺底，其余源用虚线叠在上面，重合时也能看清
        z: item.isBaseline ? 1 : 5,
        lineStyle: {
          width: item.isBaseline ? 2.4 : 1.5,
          type: item.dash,
          color: item.color,
          opacity: item.isBaseline ? 0.45 : 1,
        },
        itemStyle: { color: item.color },
        emphasis: { focus: 'series', lineStyle: { width: 3, opacity: 1 } },
      })),
    });
  }

  /* ---------------------------------------------------------- status */
  async function renderStatus() {
    let data;
    try {
      data = await api(API.status);
    } catch (error) {
      view().innerHTML = errorBox(error);
      return;
    }

    const sections = data.sources
      .map((source) => {
        if (!source.available) {
          return `<div class="card panel">
            <div class="panel-head"><span class="panel-title">${esc(source.label)}</span><span class="panel-sub">暂无本地数据</span></div>
            <div class="empty"><p>运行同步命令后这里会显示进度。</p><code>python -m fund_fetcher sync --codes 000001 --sources ${esc(source.name)}</code></div>
          </div>`;
        }
        const rows = source.states.length
          ? source.states
            .map(
              (item) => `<tr>
                  <td class="num muted">${esc(item.code)}</td>
                  <td>${esc(displayName(item.name))}</td>
                  <td class="num">${esc(item.latest_date || '—')}</td>
                  <td class="num">${int(item.row_count)}</td>
                  <td>${statusPill(item.status)}</td>
                  <td class="num muted">${esc(shortTime(item.last_sync_at))}</td>
                  <td class="muted">${esc(item.pending_note || item.last_error || '')}</td>
                </tr>`
            )
            .join('')
          : '<tr><td colspan="7" class="muted">还没有同步记录</td></tr>';
        return `<div class="card panel">
          <div class="panel-head">
            <span class="panel-title">${esc(source.label)}</span>
            <span class="panel-sub">${source.states.length} 只基金</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th class="num">代码</th><th>名称</th><th class="num">最新净值日</th><th class="num">条数</th><th>状态</th><th class="num">上次同步</th><th>备注</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </div>`;
      })
      .join('');

    const logs = [];
    for (const source of data.sources) {
      for (const log of source.logs || []) {
        logs.push({ ...log, source: source.name, label: source.label });
      }
    }
    logs.sort((a, b) => String(b.finished_at).localeCompare(String(a.finished_at)));

    const logRows = logs.length
      ? logs
        .slice(0, 40)
        .map(
          (log) => `<tr>
              <td>${sourcePill(log.source, log.label)}</td>
              <td class="num muted">${esc(log.code)}</td>
              <td>${esc(log.mode === 'full' ? '全量' : '增量')}</td>
              <td class="num">${esc(shortTime(log.finished_at))}</td>
              <td class="num">${int(log.fetched)} / ${int(log.inserted)} / ${int(log.updated)}</td>
              <td>${log.status === 'ok' ? '<span class="pill status-ok">成功</span>' : '<span class="pill status-失败">失败</span>'}</td>
              <td class="muted">${esc(log.message || '')}</td>
            </tr>`
        )
        .join('')
      : '<tr><td colspan="7" class="muted">还没有任务日志</td></tr>';

    view().innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">同步状态</h1>
          <p class="page-sub">预期最新交易日 ${esc(data.expected_date)}（20:00 前按上一交易日计算，未内置节假日表）</p>
        </div>
        <a class="btn" href="#/overview">返回概览</a>
      </div>
      ${sections}
      <div class="card panel">
        <div class="panel-head"><span class="panel-title">最近任务日志</span><span class="panel-sub">拉取 / 新增 / 更新</span></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>数据源</th><th class="num">代码</th><th>模式</th><th class="num">完成时间</th><th class="num">拉取/新增/更新</th><th>结果</th><th>消息</th></tr></thead>
            <tbody>${logRows}</tbody>
          </table>
        </div>
      </div>`;
  }

  function formatSize(bytes) {
    const value = Number(bytes) || 0;
    if (value <= 0) return '—';
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  }

  /* -------------------------------------------------------- portfolio */
  async function renderPortfolio(code) {
    if (STATIC_MODE) return renderStaticPortfolio(code);
    let list;
    try {
      list = await api(API.portfolio);
    } catch (error) {
      view().innerHTML = errorBox(error);
      return;
    }
    state.portfolio = list;
    const root = view();

    if (!list.items.length) {
      paintEmptyPortfolio();
      return;
    }

    const selected = code || state.portfolioCode || list.items[0].code;
    state.portfolioCode = selected;
    let detail;
    try {
      detail = await api(API.portfolioDetail(selected));
    } catch (error) {
      root.innerHTML = errorBox(error);
      return;
    }
    state.portfolioDetail = detail;
    paintPortfolio(detail, list);
  }

  function paintEmptyPortfolio() {
    const importHead = STATIC_MODE
      ? ''
      : '<button class="btn primary" id="portfolio-import">导入支付宝截图</button>';
    const importPanel = STATIC_MODE
      ? ''
      : `<div id="import-slot"></div>
        <div class="card"><div class="empty">
          <h3>还没有交易记录</h3>
          <p>在支付宝「基金 → 交易记录」页截长图上传，识别买入/卖出后自动计算；也可以先在下方手动添加一笔。</p>
          <input type="file" id="import-file" accept="image/*" hidden>
          <button class="btn primary" id="portfolio-import-2">选择截图</button>
        </div></div>`;
    view().innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">持仓</h1>
          <p class="page-sub">${STATIC_MODE ? '手动录入买入 / 卖出，自动计算持仓成本与收益' : '导入支付宝交易截图，自动计算持仓成本与收益'}</p>
        </div>
        ${importHead ? `<div class="form-row">${importHead}</div>` : ''}
      </div>
      ${importPanel}
      ${STATIC_MODE && state.authEmail ? `<div class="hint-line" style="margin-bottom:12px">已登录：${esc(state.authEmail)} <button class="link" data-action="logout" style="margin-left:8px">退出登录</button></div>` : ''}
      <div class="card panel">
        <div class="panel-head"><span class="panel-title">手动添加交易</span><span class="panel-sub">${STATIC_MODE ? '输入基金代码和交易信息' : '识别不全时可以手工补录'}</span></div>
        <div class="panel-body">
          <form class="form-row" id="tx-form">
            <input id="tx-code" class="input" maxlength="6" inputmode="numeric" placeholder="基金代码">
            <select id="tx-type" class="select"><option value="buy">买入</option><option value="sell">卖出</option></select>
            <input id="tx-amount" class="input" type="number" min="0" step="0.01" placeholder="金额（元）">
            <input id="tx-time" class="input" type="datetime-local">
            <button class="btn primary" type="submit">添加</button>
          </form>
          <div class="hint-line">需要先确定是哪只基金：输入 6 位基金代码；代码需要已同步净值，否则只能保存交易、无法计算持仓。</div>
        </div>
      </div>`;
    bindPortfolioEvents();
    if (!STATIC_MODE) renderImportPanel();
  }

  function paintLogin(mode = 'login', message = '') {
    const register = mode === 'register';
    view().innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">持仓</h1>
          <p class="page-sub">${register ? '注册后即可管理自己的持仓' : '登录后查看和管理个人持仓'}</p>
        </div>
      </div>
      <div class="card panel" style="max-width:460px;margin:0 auto">
        <div class="panel-head">
          <span class="panel-title">${register ? '邮箱注册' : '邮箱登录'}</span>
          <span class="panel-sub">个人数据仅自己可见</span>
        </div>
        <div class="panel-body">
          <form id="login-form" class="form-row" style="flex-direction:column;align-items:stretch">
            <input id="login-email" class="input" type="email" autocomplete="username" placeholder="邮箱">
            <input id="login-password" class="input" type="password" autocomplete="${register ? 'new-password' : 'current-password'}" placeholder="密码">
            ${register ? '<input id="login-password-confirm" class="input" type="password" autocomplete="new-password" placeholder="确认密码">' : ''}
            <button class="btn primary" type="submit">${register ? '注册' : '登录'}</button>
            <div id="login-error" class="hint-line" style="color:var(--danger)">${esc(message)}</div>
            <button type="button" class="link" id="auth-switch" style="align-self:center;background:none;border:0;cursor:pointer">
              ${register ? '已有账号？去登录' : '没有账号？立即注册'}
            </button>
          </form>
        </div>
      </div>`;
    const form = document.getElementById('login-form');
    const switchButton = document.getElementById('auth-switch');
    if (switchButton) {
      switchButton.addEventListener('click', () => paintLogin(register ? 'login' : 'register'));
    }
    if (!form) return;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const email = (document.getElementById('login-email').value || '').trim();
      const password = document.getElementById('login-password').value || '';
      const confirm = document.getElementById('login-password-confirm');
      const errorNode = document.getElementById('login-error');
      if (errorNode) errorNode.textContent = '';
      if (!email || !password) {
        if (errorNode) errorNode.textContent = '请输入邮箱和密码';
        return;
      }
      if (register) {
        if (password.length < 6) {
          if (errorNode) errorNode.textContent = '密码至少 6 位';
          return;
        }
        if (confirm && confirm.value !== password) {
          if (errorNode) errorNode.textContent = '两次输入的密码不一致';
          return;
        }
      }
      const button = form.querySelector('button[type="submit"]');
      if (button) button.disabled = true;
      try {
        if (!window.FundCloud || !window.FundCloud.isConfigured()) {
          throw new Error('当前站点未配置 Supabase');
        }
        if (register) {
          const data = await window.FundCloud.signUp(email, password);
          if (data && data.session) {
            await renderPortfolio('');
          } else if (
            data &&
            data.user &&
            Array.isArray(data.user.identities) &&
            data.user.identities.length === 0
          ) {
            paintLogin('login', '该邮箱可能已经注册，请直接登录或重置密码。');
          } else {
            paintLogin('login', '注册成功，请先到邮箱确认，然后登录。');
          }
        } else {
          await window.FundCloud.signIn(email, password);
          await renderPortfolio('');
        }
      } catch (error) {
        if (errorNode) errorNode.textContent = error.message || (register ? '注册失败' : '登录失败');
      } finally {
        if (button) button.disabled = false;
      }
    });
  }

  async function loadManifest() {
    if (state.manifest) return state.manifest;
    state.manifest = await api(API.manifest);
    return state.manifest;
  }

  async function loadStaticNav(code, manifest) {
    const item = (manifest.funds || []).find((fund) => fund.code === code);
    if (!item || !item.source) {
      return { source: null, name: null, series: [] };
    }
    const key = `${item.source}:${code}`;
    if (!state.navCache.has(key)) {
      state.navCache.set(key, api(API.nav(item.source, code)));
    }
    const payload = await state.navCache.get(key);
    return {
      source: item.source,
      name: item.name,
      series: (payload.rows || [])
        .filter((row) => row[1] !== null && row[1] !== undefined)
        .map((row) => [row[0], Number(row[1])]),
    };
  }

  async function renderStaticPortfolio(code) {
    if (!window.FundCloud || !window.FundCloud.isConfigured()) {
      view().innerHTML = `
        <div class="page-head"><div><h1 class="page-title">持仓</h1></div></div>
        <div class="card"><div class="empty">
          <h3>持仓功能尚未配置</h3>
          <p>GitHub Pages 构建时未提供 SUPABASE_URL / SUPABASE_ANON_KEY。</p>
        </div></div>`;
      return;
    }

    let session;
    try {
      session = await window.FundCloud.getSession();
    } catch (error) {
      view().innerHTML = errorBox(error);
      return;
    }
    if (!session) {
      paintLogin();
      return;
    }
    state.authEmail = (session.user && session.user.email) || '';

    try {
      const transactions = await window.FundCloud.listTransactions();
      const groups = new Map();
      for (const tx of transactions) {
        if (!groups.has(tx.code)) groups.set(tx.code, []);
        groups.get(tx.code).push(tx);
      }
      const manifest = await loadManifest();
      const items = [];
      for (const [fundCode, rows] of groups) {
        const navInfo = await loadStaticNav(fundCode, manifest);
        const holdings = window.FundCalc.computeHoldings(rows, navInfo.series);
        const summary = { ...holdings };
        delete summary.detail;
        items.push({
          code: fundCode,
          name: navInfo.name,
          source: navInfo.source,
          transactions: rows.length,
          holdings: summary,
        });
      }
      items.sort(
        (left, right) =>
          (right.holdings.market_value || 0) - (left.holdings.market_value || 0)
      );
      const list = { items };
      state.portfolio = list;
      if (!items.length) {
        paintEmptyPortfolio();
        return;
      }

      const requested =
        code && groups.has(code)
          ? code
          : state.portfolioCode && groups.has(state.portfolioCode)
            ? state.portfolioCode
            : items[0].code;
      const selected = requested;
      state.portfolioCode = selected;
      const rows = groups.get(selected);
      const navInfo = await loadStaticNav(selected, manifest);
      const holdings = window.FundCalc.computeHoldings(rows, navInfo.series);
      const byId = new Map(
        (holdings.detail || [])
          .filter((row) => row.id !== null && row.id !== undefined)
          .map((row) => [String(row.id), row])
      );
      const detailHoldings = { ...holdings };
      delete detailHoldings.detail;
      const enriched = rows.map((tx) => {
        const extra = byId.get(String(tx.id)) || {};
        return {
          ...tx,
          trade_time: window.FundCalc.formatTradeTime(tx.trade_time),
          nav_date: extra.nav_date,
          nav: extra.nav,
          shares: extra.shares,
        };
      });
      paintPortfolio(
        {
          code: selected,
          name: navInfo.name,
          source: navInfo.source,
          holdings: detailHoldings,
          transactions: enriched,
        },
        list
      );
    } catch (error) {
      view().innerHTML = errorBox(error);
    }
  }

  function paintPortfolio(detail, list) {
    const holdings = detail.holdings;
    const sourceMeta =
      state.overview && state.overview.sources
        ? state.overview.sources.find((item) => item.name === detail.source)
        : null;
    const sourceLabel = sourceMeta ? sourceMeta.label : detail.source || '—';
    const noNav = !holdings.latest_nav;
    const showImport = !STATIC_MODE;
    const nowLocal = window.FundCalc
      ? window.FundCalc.formatTradeTime(new Date()).slice(0, 16).replace(' ', 'T')
      : new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);

    const chips = list.items
      .map(
        (item) => `<a class="chip ${item.code === detail.code ? 'active' : ''}" href="#/portfolio/${esc(item.code)}">
          <span class="dot"></span>${esc(item.code)} ${esc(displayName(item.name))}
        </a>`
      )
      .join('');

    const costGap = holdings.invested - holdings.redeemed - holdings.market_value;

    const rows = detail.transactions
      .map(
        (tx) => `<tr>
          <td>${esc(tx.trade_time)}</td>
          <td>${tx.type === 'buy' ? '<span class="pill type-buy">买入</span>' : '<span class="pill type-sell">卖出</span>'}</td>
          <td class="num">${money(tx.amount)}</td>
          <td class="num muted">${tx.nav ? `${num(tx.nav, 4)}<div class="muted-inline">${esc(tx.nav_date || '')}</div>` : '—'}</td>
          <td class="num">${tx.shares ? `${tx.shares < 0 ? '-' : ''}${money(Math.abs(tx.shares))}` : '—'}</td>
          <td><button class="btn danger" data-action="portfolio-tx-delete" data-id="${esc(tx.id)}">删除</button></td>
        </tr>`
      )
      .join('');

    view().innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">持仓</h1>
          <p class="page-sub">净值来源 ${esc(sourceLabel)} · 最新 ${esc(holdings.latest_date || '—')}</p>
        </div>
        ${STATIC_MODE
          ? `<div class="form-row"><span class="muted-inline">${esc(state.authEmail || '已登录')}</span><button class="btn" data-action="logout">退出登录</button></div>`
          : `<a class="link" href="#/config" style="font-size:13px;color:var(--accent)">切换数据源</a>`}
      </div>

      ${list.items.length > 1 ? `<div class="source-chips" style="margin-bottom:14px">${chips}</div>` : ''}
      ${showImport ? '<div id="import-slot"></div>' : ''}

      ${noNav ? `<div class="error-box" style="margin-bottom:14px">该基金还没有净值数据，暂时无法计算持仓。${STATIC_MODE ? '请先把代码加入基金池并等待同步。' : '请先在「配置」页同步。'}</div>` : ''}

      <div class="card asset-card">
        <div class="asset-head">
          <div>
            <h2>${esc(displayName(detail.name))}</h2>
            <div class="asset-sub"><span>${esc(detail.code)}</span><span>·</span><span>${esc(sourceLabel)}</span></div>
          </div>
          ${detail.source ? `<a class="link" href="#/fund/${esc(detail.source)}/${esc(detail.code)}">详情</a>` : ''}
        </div>

        <div class="asset-amount">
          <div class="asset-label">金额(元)</div>
          <div class="asset-value">${money(holdings.market_value)}</div>
        </div>

        <div class="asset-metrics">
          <div class="metric">
            <span>当日收益(元)</span>
            <b class="${signClass(holdings.today_profit)}">${signedMoney(holdings.today_profit)}</b>
          </div>
          <div class="metric">
            <span>持仓收益(元)</span>
            <b class="${signClass(holdings.profit)}">${signedMoney(holdings.profit)}</b>
          </div>
          <div class="metric">
            <span>持仓收益率</span>
            <b class="${signClass(holdings.profit_pct)}">${signed(holdings.profit_pct)}</b>
          </div>
        </div>

        <div class="asset-info">
          <div><span>持仓成本价</span><b>${num(holdings.avg_cost, 4)}</b></div>
          <div><span>持仓份额</span><b>${money(holdings.shares)}</b></div>
          <div><span>最新净值</span><b>${num(holdings.latest_nav, 4)}</b></div>
          <div><span>持有天数</span><b>${int(holdings.holding_days)} 天</b></div>
          <div><span>累计买入</span><b>${yuan(holdings.invested)}</b></div>
          <div><span>累计卖出</span><b>${yuan(holdings.redeemed)}</b></div>
          <div><span>净投入</span><b>${yuan(holdings.invested - holdings.redeemed)}</b></div>
          <div><span>成本差额</span><b>${yuan(costGap)}</b></div>
        </div>

        <div class="note-line" style="padding:0 22px 12px">
          最新净值 ${num(holdings.latest_nav, 4)}（${esc(holdings.latest_date || '—')}）
          · 已实现收益 ${signedYuan(holdings.realized)}
          · 成本按移动加权平均计算，未计手续费
          · 「成本差额」= 净投入 − 当前持仓金额
        </div>

        <div class="asset-actions">
          ${showImport ? '<button class="btn primary" id="portfolio-import">导入支付宝截图</button>' : ''}
          <button class="btn" data-action="portfolio-manual">手动添加</button>
          <button class="btn danger" data-action="portfolio-clear">清空该基金</button>
          ${showImport ? '<input type="file" id="import-file" accept="image/*" hidden>' : ''}
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">交易记录</span>
          <span class="panel-sub">${detail.transactions.length} 条 · 交易关闭 / 已撤销的不计入持仓</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>时间</th><th>类型</th><th class="num">金额（元）</th><th class="num">确认净值</th><th class="num">份额</th><th>操作</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="6" class="muted">没有交易记录</td></tr>'}</tbody>
          </table>
        </div>
      </div>

      <div class="card panel" id="manual-card">
        <div class="panel-head"><span class="panel-title">手动添加交易</span><span class="panel-sub">${STATIC_MODE ? '为当前基金补录交易' : '识别遗漏时可以补录'}</span></div>
        <div class="panel-body">
          <form class="form-row" id="tx-form">
            <select id="tx-type" class="select"><option value="buy">买入</option><option value="sell">卖出</option></select>
            <input id="tx-amount" class="input" type="number" min="0" step="0.01" placeholder="金额（元）">
            <input id="tx-time" class="input" type="datetime-local" value="${esc(nowLocal)}">
            <button class="btn primary" type="submit">添加</button>
          </form>
        </div>
      </div>`;

    bindPortfolioEvents();
    if (showImport) renderImportPanel();
  }

  function renderImportPanel() {
    const slot = document.getElementById('import-slot');
    if (!slot) return;
    if (state.importBusy) {
      slot.innerHTML = `
        <div class="card panel">
          <div class="panel-head">
            <span class="panel-title">正在识别截图</span>
            <span class="panel-sub">约需 30–60 秒，请勿关闭页面</span>
          </div>
          <div class="progress" style="margin:4px 18px 14px">
            <div class="progress-bar" style="width:55%"></div>
          </div>
        </div>`;
      return;
    }
    const result = state.importResult;
    if (!result) {
      slot.innerHTML = '';
      return;
    }
    const best = (result.candidates && result.candidates[0] && result.candidates[0].code) || '';
    const options = (result.candidates || [])
      .map((item) => `<option value="${esc(item.code)}">${esc(item.code)} ${esc(item.name)}</option>`)
      .join('');
    const rows = result.records
      .map(
        (record, index) => `<tr>
          <td><input type="checkbox" data-import-index="${index}" checked></td>
          <td>${record.type === 'buy' ? '买入' : '卖出'}</td>
          <td class="num">${money(record.amount)}</td>
          <td class="num">${esc(record.trade_time)}</td>
        </tr>`
      )
      .join('');
    slot.innerHTML = `
      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">识别结果</span>
          <span class="panel-sub">识别到 ${result.records.length} 条有效交易${result.ignored ? ` · 已忽略 ${result.ignored} 条交易关闭` : ''} · ${esc(result.detected_name || '未识别到基金名称')}</span>
        </div>
        <div class="panel-body">
          <div class="form-row">
            <input id="import-code" class="input" list="import-code-list" maxlength="6" placeholder="基金代码" value="${esc(best)}">
            <datalist id="import-code-list">${options}</datalist>
            <span class="muted-inline">选择或输入基金代码，确认后写入交易记录</span>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th></th><th>类型</th><th class="num">金额（元）</th><th class="num">交易时间</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="pagination">
          <span>交易关闭的记录已自动忽略</span>
          <span class="pages">
            <button class="btn" data-action="portfolio-import-cancel">取消</button>
            <button class="btn primary" data-action="portfolio-import-confirm">确认导入</button>
          </span>
        </div>
      </div>`;
  }

  function bindPortfolioEvents() {
    const input = document.getElementById('import-file');
    for (const id of ['portfolio-import', 'portfolio-import-2']) {
      const button = document.getElementById(id);
      if (button && input) button.addEventListener('click', () => input.click());
    }
    if (input) {
      input.addEventListener('change', () => {
        importScreenshot(input.files && input.files[0]);
        input.value = '';
      });
    }
    const form = document.getElementById('tx-form');
    if (form) form.addEventListener('submit', addManualTransaction);
  }

  async function importScreenshot(file) {
    if (!file) return;
    state.importBusy = true;
    state.importResult = null;
    renderImportPanel();
    const form = new FormData();
    form.append('file', file);
    try {
      const response = await fetch(API.portfolioImport, { method: 'POST', body: form });
      let payload = null;
      try {
        payload = await response.json();
      } catch (_) {
        payload = null;
      }
      if (!response.ok) {
        throw new Error((payload && payload.error) || `识别失败（HTTP ${response.status}）`);
      }
      state.importResult = payload;
      toast(`识别到 ${payload.records.length} 条记录`, 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      state.importBusy = false;
      renderImportPanel();
    }
  }

  async function confirmImport() {
    const input = document.getElementById('import-code');
    const code = (input && input.value ? input.value : '').trim();
    if (!/^\d{6}$/.test(code)) {
      toast('请填写 6 位基金代码', 'error');
      return;
    }
    const checks = [...document.querySelectorAll('[data-import-index]:checked')];
    const records = checks
      .map((element) => state.importResult.records[Number(element.dataset.importIndex)])
      .filter(Boolean);
    if (!records.length) {
      toast('至少勾选一条记录', 'error');
      return;
    }
    try {
      const result = await request(API.portfolioTransactions, {
        method: 'POST',
        body: JSON.stringify({
          code,
          transactions: records.map((record) => ({
            type: record.type,
            amount: record.amount,
            trade_time: record.trade_time,
            status: record.status,
            source: 'alipay',
          })),
        }),
      });
      toast(
        `已导入 ${result.saved} 条${result.skipped ? `，跳过重复 ${result.skipped} 条` : ''}`,
        'success'
      );
      state.importResult = null;
      state.portfolioCode = code;
      await renderPortfolio(code);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function addManualTransaction(event) {
    event.preventDefault();
    const codeInput = document.getElementById('tx-code');
    const code = (state.portfolioCode || (codeInput && codeInput.value) || '').trim();
    if (!/^\d{6}$/.test(code)) {
      toast('请输入 6 位基金代码', 'error');
      return;
    }
    const type = document.getElementById('tx-type').value;
    const amount = Number(document.getElementById('tx-amount').value);
    const tradeTime = document.getElementById('tx-time').value;
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('请输入正确的金额', 'error');
      return;
    }
    if (!tradeTime) {
      toast('请选择交易时间', 'error');
      return;
    }
    try {
      let result;
      if (STATIC_MODE) {
        result = await window.FundCloud.addTransactions(code, [
          { type, amount, trade_time: tradeTime, status: 'ok', source: 'manual' },
        ]);
      } else {
        result = await request(API.portfolioTransactions, {
          method: 'POST',
          body: JSON.stringify({
            code,
            transactions: [
              { type, amount, trade_time: tradeTime, status: 'ok', source: 'manual' },
            ],
          }),
        });
      }
      toast(result.saved ? '已添加交易' : '该交易已存在', result.saved ? 'success' : 'info');
      state.portfolioCode = code;
      await renderPortfolio(code);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function deletePortfolioTransaction(id) {
    if (!window.confirm('确定删除这条交易记录？')) return;
    try {
      if (STATIC_MODE) await window.FundCloud.deleteTransaction(id);
      else await request(API.portfolioTx(id), { method: 'DELETE' });
      toast('已删除', 'success');
      await renderPortfolio(state.portfolioCode);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function clearPortfolio() {
    const code = state.portfolioCode;
    if (!code) return;
    if (!window.confirm(`确定清空 ${code} 的全部交易记录？`)) return;
    try {
      if (STATIC_MODE) await window.FundCloud.deleteCode(code);
      else await request(API.portfolioClear(code), { method: 'DELETE' });
      state.portfolioCode = '';
      toast('已清空', 'success');
      await renderPortfolio('');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  /* ---------------------------------------------------------- config */
  async function renderConfig() {
    let data;
    try {
      data = await api(API.config);
    } catch (error) {
      view().innerHTML = errorBox(error);
      return;
    }
    state.config = data;
    if (!state.poolDirty) state.pool = data.funds.slice();
    if (!state.overview) await refreshOverview();

    const storageRows =
      data.storage
        .map(
          (item) => `<tr>
            <td>${sourcePill(item.name, item.label)}</td>
            <td>${item.exists ? '<span class="pill status-ok">已就绪</span>' : '<span class="pill status-未同步">无数据</span>'}</td>
            <td class="num">${int(item.funds)}</td>
            <td class="num">${int(item.rows)}</td>
            <td class="num muted">${formatSize(item.size)}</td>
          </tr>`
        )
        .join('');

    const params = [
      ['配置文件', data.config_path || '未关联'],
      ['数据目录', data.data_dir],
      ['版本', data.version],
      ['启用数据源', (data.sources.length ? data.sources : ['全部']).join(' / ')],
      ['请求超时', `${data.http.timeout}s`],
      ['重试 / 退避', `${data.http.retries} 次 / ${data.http.backoff}s`],
      ['限速 / 并发', `${data.http.rate_limit}s / ${data.http.workers} 线程`],
      ['增量回补', `${data.incremental.overlap_days} 天`],
      ['最大翻页', `${data.incremental.max_pages} 页`],
      ['单页条数', Object.entries(data.incremental.page_size).map(([key, value]) => `${key}:${value}`).join(' · ')],
      ['预期交易日', (state.overview && state.overview.expected_date) || '—'],
    ];

    const byCode = new Map();
    for (const fund of allFunds()) {
      if (!byCode.has(fund.code)) {
        byCode.set(fund.code, { code: fund.code, name: fund.name, entries: [] });
      }
      const entry = byCode.get(fund.code);
      if (!entry.name && fund.name) entry.name = fund.name;
      entry.entries.push(fund);
    }
    const manageRows = byCode.size
      ? [...byCode.values()]
        .map(
          (item) => `<tr>
              <td class="num muted">${esc(item.code)}</td>
              <td>${esc(displayName(item.name))}</td>
              <td>${item.entries
              .map(
                (entry) => `<button class="source-tag" data-action="delete-source" data-source="${esc(entry.source)}" data-code="${esc(item.code)}" title="删除该数据源下的数据">
                    <span class="dot ${esc(entry.source)}"></span>${esc(entry.sourceLabel)} · ${int(entry.rows)}<span class="x">×</span>
                  </button>`
              )
              .join('')}</td>
              <td><button class="btn danger" data-action="delete-all" data-code="${esc(item.code)}">全部删除</button></td>
            </tr>`
        )
        .join('')
      : '<tr><td colspan="4" class="muted">还没有任何本地数据</td></tr>';

    const sourceChecks = data.available_sources
      .map(
        (source) => `<label class="check-chip">
          <input type="checkbox" value="${esc(source.name)}" ${data.sources.includes(source.name) ? 'checked' : ''}>
          <span class="dot ${esc(source.name)}"></span>${esc(source.label)}
        </label>`
      )
      .join('');

    view().innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">配置与数据管理</h1>
          <p class="page-sub">${esc(data.config_path || '未关联配置文件')} · 数据目录 ${esc(data.data_dir)}</p>
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">当前数据源</span>
          <span class="panel-sub">首页、侧栏和基金详情只显示选中的这一个数据源</span>
        </div>
        <div class="panel-body">
          <div class="source-checks">
            ${data.available_sources
              .map(
                (source) => `<label class="check-chip">
                  <input type="radio" name="active-source" value="${esc(source.name)}" ${data.active_source === source.name ? 'checked' : ''}>
                  <span class="dot ${esc(source.name)}"></span>${esc(source.label)}
                </label>`
              )
              .join('')}
          </div>
          <div class="hint-line">切换后立即生效；各源的数据量见下方「数据源与存储」。</div>
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">基金池</span>
          <span class="panel-sub">保存后写入 config.yaml，供 --all 一键同步使用</span>
          <div class="panel-actions"><span class="pill" id="pool-state">已保存</span></div>
        </div>
        <div class="panel-body">
          <div class="pool-chips" id="pool-chips"></div>
          <div class="form-row" style="margin-top:12px">
            <input id="pool-input" class="input" maxlength="6" placeholder="输入 6 位基金代码" inputmode="numeric">
            <button class="btn" id="pool-add">添加</button>
            <button class="btn primary" id="pool-save">保存基金池</button>
            <button class="btn" id="pool-save-sync">保存并增量拉取</button>
          </div>
          <div class="hint-line">提示：同步时若某只基金还没有基础信息，会自动补拉一次。</div>
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">一键同步</span>
          <span class="panel-sub">后台执行，可切换页面查看进度</span>
        </div>
        <div class="panel-body">
          <div class="form-row">
            <div class="seg" id="sync-mode">
              <button data-sync-mode="incremental" class="active">增量更新</button>
              <button data-sync-mode="full">全量拉取</button>
            </div>
            <select id="sync-scope" class="select">
              <option value="pool">基金池</option>
              <option value="local">全部本地基金</option>
            </select>
            <div class="source-checks" id="sync-sources">${sourceChecks}</div>
            <button class="btn primary" id="sync-start">开始同步</button>
          </div>
          <div class="hint-line">增量会回补最近 ${data.incremental.overlap_days} 天；全量会重新翻完所有历史页，耗时较长。</div>
        </div>
        <div id="job-panel"></div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">运行参数</span>
          <span class="panel-sub">修改请编辑 config.yaml 后重启服务</span>
        </div>
        <div class="info-grid config-grid">
          ${params
        .map(
          ([key, value]) => `<div class="info-item">
                <div class="k">${esc(key)}</div>
                <div class="v ${key === '配置文件' || key === '数据目录' ? 'mono' : ''}">${esc(value)}</div>
              </div>`
        )
        .join('')}
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">数据源与存储</span>
          <span class="panel-sub">每个数据源一个独立 SQLite 文件</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>数据源</th><th>状态</th><th class="num">基金数</th><th class="num">净值记录</th><th class="num">文件大小</th></tr></thead>
            <tbody>${storageRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">数据管理</span>
          <span class="panel-sub">点击数据源标签可单独删除，删除后需重新同步</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th class="num">代码</th><th>名称</th><th>各源数据</th><th>操作</th></tr></thead>
            <tbody>${manageRows}</tbody>
          </table>
        </div>
      </div>`;

    renderPoolChips();
    bindConfigEvents();
    renderJobPanel(state.job);
  }

  function renderPoolChips() {
    const container = document.getElementById('pool-chips');
    const badge = document.getElementById('pool-state');
    if (container) {
      container.innerHTML = state.pool.length
        ? state.pool
          .map(
            (code) => `<span class="pool-chip">${esc(code)}<button data-action="pool-remove" data-code="${esc(code)}" title="移除">×</button></span>`
          )
          .join('')
        : '<span class="muted-inline">基金池为空，添加代码后保存</span>';
    }
    if (badge) {
      badge.textContent = state.poolDirty ? '未保存' : '已保存';
      badge.className = `pill ${state.poolDirty ? 'status-待更新' : 'status-ok'}`;
    }
  }

  function addPoolCode() {
    const input = document.getElementById('pool-input');
    if (!input) return;
    const code = (input.value || '').trim();
    if (!/^\d{6}$/.test(code)) {
      toast('请输入 6 位数字基金代码', 'error');
      return;
    }
    if (state.pool.includes(code)) {
      toast('该代码已在基金池中');
      return;
    }
    state.pool.push(code);
    state.poolDirty = true;
    input.value = '';
    renderPoolChips();
  }

  async function savePool(andSync) {
    try {
      const result = await request(API.configFunds, {
        method: 'PUT',
        body: JSON.stringify({ funds: state.pool }),
      });
      state.pool = result.funds;
      state.poolDirty = false;
      if (state.config) state.config.funds = result.funds;
      renderPoolChips();
      toast('基金池已保存到 config.yaml', 'success');
      if (andSync) await startSync();
      return true;
    } catch (error) {
      toast(error.message, 'error');
      return false;
    }
  }

  function bindConfigEvents() {
    document.querySelectorAll('input[name="active-source"]').forEach((input) => {
      input.addEventListener('change', async () => {
        if (!input.checked) return;
        try {
          await request(API.settings, {
            method: 'PUT',
            body: JSON.stringify({ active_source: input.value }),
          });
          state.activeSource = input.value;
          state.fundCache.clear();
          await refreshOverview();
          const meta = ((state.config && state.config.available_sources) || []).find(
            (item) => item.name === input.value
          );
          toast(`已切换到 ${meta ? meta.label : input.value}`, 'success');
          await renderConfig();
        } catch (error) {
          toast(error.message, 'error');
        }
      });
    });

    const add = document.getElementById('pool-add');
    if (add) add.addEventListener('click', addPoolCode);
    const input = document.getElementById('pool-input');
    if (input) {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          addPoolCode();
        }
      });
    }
    const save = document.getElementById('pool-save');
    if (save) save.addEventListener('click', () => savePool(false));
    const saveSync = document.getElementById('pool-save-sync');
    if (saveSync) saveSync.addEventListener('click', () => savePool(true));
    const start = document.getElementById('sync-start');
    if (start) start.addEventListener('click', startSync);
  }

  async function startSync() {
    const active = document.querySelector('[data-sync-mode].active');
    const mode = active ? active.dataset.syncMode : 'incremental';
    const scopeEl = document.getElementById('sync-scope');
    const scope = scopeEl ? scopeEl.value : 'pool';
    const sources = [...document.querySelectorAll('#sync-sources input:checked')].map(
      (input) => input.value
    );
    if (!sources.length) {
      toast('请至少选择一个数据源', 'error');
      return;
    }
    const codes =
      scope === 'local'
        ? [...new Set(allFunds().map((fund) => fund.code))]
        : state.pool.slice();
    if (!codes.length) {
      toast('没有可同步的基金代码', 'error');
      return;
    }
    try {
      const job = await request(API.sync, {
        method: 'POST',
        body: JSON.stringify({ mode, codes, sources }),
      });
      state.job = job;
      renderJobBadge(job);
      renderJobPanel(job);
      startJobPolling();
      toast(
        `已开始${mode === 'full' ? '全量' : '增量'}同步：${codes.length} 只 × ${sources.length} 个源`,
        'success'
      );
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function renderJobBadge(job) {
    const badge = document.getElementById('job-badge');
    if (!badge) return;
    if (job && job.status === 'running') {
      badge.hidden = false;
      badge.textContent = `同步中 ${job.completed}/${job.total}`;
    } else {
      badge.hidden = true;
    }
  }

  function renderJobPanel(job) {
    const panel = document.getElementById('job-panel');
    if (!panel) return;
    if (!job) {
      panel.innerHTML = '<div class="note-line">还没有同步任务</div>';
      return;
    }
    const label = { running: '运行中', done: '已完成', failed: '失败', cancelled: '已取消' }[job.status] || job.status;
    const cls =
      job.status === 'done' ? 'status-ok' : job.status === 'running' ? 'status-待更新' : 'status-失败';
    const pct = job.total ? Math.round((job.completed / job.total) * 100) : 0;
    const taskLabel = { pending: '等待', running: '拉取中', ok: '成功', failed: '失败', cancelled: '已取消' };
    const taskCls = {
      ok: 'status-ok',
      failed: 'status-失败',
      running: 'status-待更新',
      cancelled: 'status-未同步',
      pending: 'status-未同步',
    };
    const sources = (state.config && state.config.available_sources) || [];
    const rows = job.tasks
      .map((task) => {
        const meta = sources.find((item) => item.name === task.source);
        return `<tr>
          <td>${sourcePill(task.source, meta ? meta.label : task.source)}</td>
          <td class="num muted">${esc(task.code)}</td>
          <td><span class="pill ${taskCls[task.status] || 'status-未同步'}">${taskLabel[task.status] || task.status}</span></td>
          <td class="num">${int(task.inserted)}</td>
          <td class="num">${int(task.updated)}</td>
          <td class="num muted">${esc(task.latest_date || '—')}</td>
          <td class="num muted">${task.elapsed ? `${task.elapsed}s` : '—'}</td>
          <td class="muted">${esc(task.error || '')}</td>
        </tr>`;
      })
      .join('');

    panel.innerHTML = `
      <div class="job-head">
        <span class="pill ${cls}">${label}</span>
        <span class="job-meta">${job.mode === 'full' ? '全量' : '增量'} · ${job.completed}/${job.total} · 新增 ${int(job.summary.inserted)} · 更新 ${int(job.summary.updated)}</span>
        ${job.status === 'running' ? '<button class="btn" data-action="job-cancel">取消</button>' : ''}
      </div>
      <div class="progress"><div class="progress-bar" style="width:${pct}%"></div></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>数据源</th><th class="num">代码</th><th>状态</th><th class="num">新增</th><th class="num">更新</th><th class="num">最新净值日</th><th class="num">耗时</th><th>消息</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="note-line">开始于 ${esc(shortTime(job.started_at))}${job.finished_at ? ` · 结束于 ${esc(shortTime(job.finished_at))}` : ''}${job.error ? ` · ${esc(job.error)}` : ''}</div>`;

    const running = job.status === 'running';
    for (const id of ['sync-start', 'pool-save', 'pool-save-sync', 'pool-add']) {
      const button = document.getElementById(id);
      if (button) button.disabled = running;
    }
  }

  function startJobPolling() {
    if (state.jobPoll) return;
    const tick = async () => {
      let job = null;
      try {
        job = await api(API.jobCurrent);
      } catch (_) {
        job = state.job;
      }
      state.job = job;
      renderJobBadge(job);
      renderJobPanel(job);
      if (job && job.status === 'running') {
        state.jobPoll = setTimeout(tick, 1200);
        return;
      }
      state.jobPoll = null;
      if (job) await afterJobFinished(job);
    };
    state.jobPoll = setTimeout(tick, 500);
  }

  async function afterJobFinished(job) {
    state.fundCache.clear();
    await refreshOverview();
    const here = currentRoute();
    if (here.name === 'config') await renderConfig();
    else if (here.name === 'overview') await renderOverview();
    else if (here.name === 'status') await renderStatus();
    else if (here.name === 'fund') await route();

    if (job.status === 'done') {
      toast(`同步完成：新增 ${int(job.summary.inserted)} 条，更新 ${int(job.summary.updated)} 条`, 'success');
    } else if (job.status === 'failed') {
      toast('同步任务存在失败项，请查看任务列表', 'error');
    } else if (job.status === 'cancelled') {
      toast('同步任务已取消');
    }
  }

  async function cancelJob() {
    try {
      await request(API.jobCancel, { method: 'POST' });
      toast('已发送取消请求，当前任务结束后停止');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function deleteSourceFund(source, code) {
    if (!window.confirm(`确定删除「${source}」下 ${code} 的全部数据？\n删除后需要重新同步才能恢复。`)) {
      return;
    }
    try {
      const result = await request(API.deleteFund(source, code), { method: 'DELETE' });
      toast(`已删除 ${source} / ${code}，共 ${int((result.deleted || {}).nav || 0)} 条净值`, 'success');
      await afterDelete(code);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function deleteAllFund(code) {
    if (!window.confirm(`确定删除 ${code} 在所有数据源中的全部数据？\n删除后需要重新同步才能恢复。`)) {
      return;
    }
    try {
      const result = await request(API.deleteFundAll(code), { method: 'DELETE' });
      const count = Object.keys(result.sources || {}).length;
      toast(`已删除 ${code} 在 ${count} 个数据源中的数据`, 'success');
      await afterDelete(code);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function afterDelete(code) {
    state.fundCache.clear();
    await refreshOverview();
    const here = currentRoute();
    if (here.name === 'fund' && here.parts[2] === code) {
      location.hash = '#/overview';
      return;
    }
    if (here.name === 'config') await renderConfig();
    else await route();
  }

  function handleAction(action, dataset) {
    if (action === 'pool-remove') {
      state.pool = state.pool.filter((code) => code !== dataset.code);
      state.poolDirty = true;
      renderPoolChips();
      return true;
    }
    if (action === 'job-cancel') {
      cancelJob();
      return true;
    }
    if (action === 'delete-source') {
      deleteSourceFund(dataset.source, dataset.code);
      return true;
    }
    if (action === 'delete-all') {
      deleteAllFund(dataset.code);
      return true;
    }
    if (action === 'portfolio-tx-delete') {
      deletePortfolioTransaction(dataset.id);
      return true;
    }
    if (action === 'portfolio-clear') {
      clearPortfolio();
      return true;
    }
    if (action === 'portfolio-import-confirm') {
      confirmImport();
      return true;
    }
    if (action === 'portfolio-import-cancel') {
      state.importResult = null;
      renderImportPanel();
      return true;
    }
    if (action === 'portfolio-manual') {
      const card = document.getElementById('manual-card');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return true;
    }
    if (action === 'logout') {
      if (!window.FundCloud) return true;
      window.FundCloud.signOut()
        .then(() => {
          state.authEmail = '';
          state.portfolioCode = '';
          return renderPortfolio('');
        })
        .catch((error) => toast(error.message, 'error'));
      return true;
    }
    return false;
  }

  /* ---------------------------------------------------------- events */
  function bindEvents() {
    document.getElementById('fund-list').addEventListener('click', (event) => {
      const item = event.target.closest('.fund-item');
      if (!item) return;
      location.hash = `#/fund/${item.dataset.source}/${item.dataset.code}`;
    });

    const search = document.getElementById('search-input');
    search.addEventListener('input', () => {
      state.query = search.value;
      renderSidebar();
    });

    document.getElementById('refresh-btn').addEventListener('click', async () => {
      await refreshOverview(true);
      route();
    });

    view().addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (action && handleAction(action.dataset.action, action.dataset)) return;
      const syncMode = event.target.closest('[data-sync-mode]');
      if (syncMode) {
        document
          .querySelectorAll('[data-sync-mode]')
          .forEach((button) => button.classList.toggle('active', button === syncMode));
        return;
      }
      const rangeButton = event.target.closest('[data-range]');
      if (rangeButton) {
        state.range = rangeButton.dataset.range;
        state.page = 1;
        paintFund();
        return;
      }
      const modeButton = event.target.closest('[data-mode]');
      if (modeButton && !modeButton.disabled) {
        state.mode = modeButton.dataset.mode;
        paintFund();
        return;
      }
      const pageButton = event.target.closest('[data-page]');
      if (pageButton && !pageButton.disabled) {
        const rows = sliceRange(state.fund.rows, state.range);
        const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
        const action = pageButton.dataset.page;
        if (action === 'first') state.page = 1;
        else if (action === 'last') state.page = totalPages;
        else if (action === 'prev') state.page = Math.max(1, state.page - 1);
        else if (action === 'next') state.page = Math.min(totalPages, state.page + 1);
        paintTable();
      }
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.chart) state.chart.resize();
      }, 120);
    });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
