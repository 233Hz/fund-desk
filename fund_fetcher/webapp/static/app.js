/* =========================================================
   基金数据台 — 前端逻辑（原生 JS + ECharts）
   首页持仓 dashboard / 基金详情 / 设置弹窗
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
    convertAmount: '/api/portfolio/convert-amount',
    portfolioTransactions: '/api/portfolio/transactions',
    portfolioTx: (id) => `/api/portfolio/transaction/${encodeURIComponent(id)}`,
    portfolioClear: (c) => `/api/portfolio/${encodeURIComponent(c)}`,
    deleteFund: (s, c) => `/api/fund/${encodeURIComponent(s)}/${encodeURIComponent(c)}`,
    deleteFundAll: (c) => `/api/fund/${encodeURIComponent(c)}`,
  };

  const RANGE_DAYS = { '1M': 31, '3M': 92, '6M': 183, '1Y': 366, '3Y': 1096, ALL: null };
  const RANGE_LABELS = { '1M': '近1月', '3M': '近3月', '6M': '近6月', '1Y': '近1年', '3Y': '近3年', ALL: '成立来' };
  const HOME_RANGES = ['3M', '6M', '1Y', 'ALL'];
  const SOURCE_COLOR = { eastmoney: '#3d5a8a', danjuan: '#2f6f66', sina: '#6b5b95' };
  const STATUS_CLASS = { '正常': 'ok', '待更新': '待更新', '失败': '失败', '未同步': '未同步', '无数据': '无数据' };
  const PAGE_SIZE = 50;
  const ALLOC_COLORS = ['#18181b', '#343438', '#52525a', '#76767e', '#9c9ca3', '#c4c4ca'];
  const ALLOC_OTHER_COLOR = '#dedee1';
  const CHART_FONT = '"PT Sans", "MiSans", "PingFang SC", "Microsoft YaHei", sans-serif';
  const REDUCED_MOTION = Boolean(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  // 系统关闭动画时默认不动；允许用 ?motion=1 / ?motion=0 显式覆盖，方便预览。
  const MOTION_OVERRIDE = (() => {
    try {
      const value = new URLSearchParams(window.location.search).get('motion');
      if (value === null) return null;
      return ['1', 'on', 'true'].includes(value.toLowerCase());
    } catch (_) {
      return null;
    }
  })();
  const MOTION_ENABLED = MOTION_OVERRIDE === null ? !REDUCED_MOTION : MOTION_OVERRIDE;
  const CHART_ANIMATION = MOTION_ENABLED ? 240 : 0;
  const GSAP = window.gsap || null;
  const CLOUD_READY = Boolean(
    window.FundCloud &&
      window.FundCloud.isConfigured &&
      window.FundCloud.isConfigured()
  );
  const ANIMATE = Boolean(GSAP) && MOTION_ENABLED;
  let viewAnimCtx = null;
  let modalAnimTl = null;
  let skipNextViewAnimation = false;

  /** 页面进入：标题和主要卡片错峰上浮，尊重“减少动态效果”设置。 */
  function animateViewIn(root) {
    if (!ANIMATE || !root) return;
    if (skipNextViewAnimation) {
      skipNextViewAnimation = false;
      return;
    }
    killViewAnimations();
    let targets = [...root.querySelectorAll(
      '.page-head, .kpi-grid > .kpi-card, .dash-top > .card, .dash-main-left > .card, ' +
      '.dash-rail > .card, .detail-left > .card, .detail-right > .card, ' +
      '.auth-stage > *, :scope > .card'
    )];
    if (!targets.length) targets = [...root.children].filter((node) => node.nodeType === 1);
    if (!targets.length) return;
    const each = targets.length > 10 ? 0.03 : 0.05;
    viewAnimCtx = GSAP.context(() => {
      GSAP.from(targets, {
        autoAlpha: 0,
        y: 14,
        duration: 0.5,
        ease: 'power2.out',
        stagger: { each, from: 'start' },
        clearProps: 'opacity,visibility,transform',
      });
    }, root);
  }

  function killViewAnimations() {
    if (!viewAnimCtx) return;
    viewAnimCtx.revert();
    viewAnimCtx = null;
  }

  /** 设置弹窗进出场：背景与对话框同时淡入/缩放。 */
  function animateModalOpen(modal) {
    if (!ANIMATE || !modal) return;
    const dialog = modal.querySelector('.modal-dialog');
    const backdrop = modal.querySelector('.modal-backdrop');
    if (!dialog) return;
    if (modalAnimTl) modalAnimTl.kill();
    // 关闭动画进行到一半又被打开时，先清掉 visibility，避免对话框仍不可见。
    GSAP.set([dialog, backdrop], { clearProps: 'visibility' });
    modalAnimTl = GSAP.timeline({ defaults: { duration: 0.28, ease: 'power2.out' } })
      .fromTo(backdrop, { opacity: 0 }, { opacity: 1, clearProps: 'opacity' }, 0)
      .fromTo(
        dialog,
        { opacity: 0, y: 18, scale: 0.97 },
        { opacity: 1, y: 0, scale: 1, clearProps: 'opacity,transform' },
        0
      );
  }

  function animateModalClose(modal, done) {
    if (!ANIMATE || !modal || modal.hidden) return false;
    const dialog = modal.querySelector('.modal-dialog');
    const backdrop = modal.querySelector('.modal-backdrop');
    if (!dialog) return false;
    if (modalAnimTl) modalAnimTl.kill();
    modalAnimTl = GSAP.timeline({
      defaults: { duration: 0.2, ease: 'power1.in' },
      onComplete: done,
    })
      .to(backdrop, { autoAlpha: 0, clearProps: 'opacity,visibility' }, 0)
      .to(dialog, { autoAlpha: 0, y: 10, scale: 0.98, clearProps: 'opacity,visibility,transform' }, 0);
    return true;
  }

  /** 设置页签内容切换：只动新内容，避免整块弹窗闪烁。 */
  function animateTabIn(root) {
    if (!ANIMATE || !root || !state.settingsOpen) return;
    const items = [...root.children].filter((node) => node.nodeType === 1);
    if (!items.length) return;
    GSAP.from(items, {
      autoAlpha: 0,
      y: 8,
      duration: 0.3,
      ease: 'power2.out',
      stagger: { each: Math.min(0.04, 0.16 / items.length), from: 'start' },
      clearProps: 'opacity,visibility,transform',
    });
  }

  /** 收益日历格子：按日期顺序轻微浮现。 */
  function animateCalendarIn(container) {
    if (!ANIMATE || !container) return;
    const cells = container.querySelectorAll('.calendar-cell');
    if (!cells.length) return;
    GSAP.fromTo(
      cells,
      { autoAlpha: 0, scale: 0.92 },
      {
        autoAlpha: 1,
        scale: 1,
        duration: 0.28,
        ease: 'power1.out',
        stagger: { each: 0.002, from: 'start' },
        clearProps: 'opacity,visibility,transform',
      }
    );
  }

  const state = {
    overview: null,
    activeSource: '',
    chart: null,
    charts: [],
    modalCharts: [],
    fund: null,
    fundHolding: null,
    fundCache: new Map(),
    range: '3M',
    homeRange: '3M',
    mode: 'nav',
    page: 1,
    config: null,
    pool: [],
    poolDirty: false,
    job: null,
    jobPoll: null,
    portfolio: null,
    portfolioCode: '',
    importResult: null,
    importBusy: false,
    importSource: '',
    importCode: '',
    importFileName: '',
    csvSource: '',
    csvCode: '',
    csvFundName: '',
    csvRows: [],
    manifest: null,
    navCache: new Map(),
    authEmail: '',
    cloudUser: null,
    cloudFunds: null,
    homeFilter: 'all',
    homeQuery: '',
    homeSort: 'holding',
    homeFunds: [],
    homeTotals: null,
    homeTrend: null,
    calendarMode: 'amount',
    settingsOpen: false,
    settingsTab: STATIC_MODE ? 'sources' : 'pool',
    settingsCompareCode: '',
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const view = () => document.getElementById('view');
  let lastFocusedElement = null;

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

  function compactMoney(value) {
    const number = Number(value) || 0;
    if (Math.abs(number) >= 1e8) return `${(number / 1e8).toFixed(2)}亿`;
    if (Math.abs(number) >= 1e4) return `${(number / 1e4).toFixed(1)}万`;
    return money(number);
  }

  function yuan(value) {
    return `¥${money(Math.abs(Number(value) || 0))}`;
  }

  function signedYuan(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return '—';
    return `${parsed > 0 ? '+' : parsed < 0 ? '-' : ''}¥${money(Math.abs(parsed))}`;
  }

  // 日历格子里放不下完整金额，用 k/M 英文缩写；精确值放在 title 里
  function compactSignedYuan(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return '—';
    const sign = parsed > 0 ? '+' : parsed < 0 ? '-' : '';
    const abs = Math.abs(parsed);
    if (abs >= 1000000) {
      const millions = abs / 1000000;
      return `${sign}${millions >= 10 ? millions.toFixed(0) : millions.toFixed(1)}M`;
    }
    if (abs >= 1000) {
      const thousands = abs / 1000;
      return `${sign}${thousands >= 10 ? thousands.toFixed(0) : thousands.toFixed(1)}k`;
    }
    return `${sign}${Math.round(abs).toLocaleString('zh-CN')}`;
  }

  function signClass(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed === 0) return 'flat';
    return parsed > 0 ? 'up' : 'down';
  }

  function round2(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Number(parsed.toFixed(2)) : 0;
  }

  function shortTime(value) {
    if (!value) return '—';
    return String(value).replace('T', ' ').slice(0, 16);
  }

  function hexA(hex, alpha) {
    const value = String(hex || '').replace('#', '');
    if (value.length !== 6) return `rgba(24, 24, 27, ${alpha})`;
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

  function slicePoints(points, range) {
    if (!points.length) return [];
    const days = RANGE_DAYS[range];
    if (!days) return points;
    const start = dayOffset(points[points.length - 1].date, -days);
    return points.filter((point) => point.date >= start);
  }

  function axisLabelConfig(dates) {
    const target = window.innerWidth < 640 ? 3 : window.innerWidth < 1100 ? 5 : 6;
    return {
      color: chartTokens().muted,
      fontSize: 10,
      interval: Math.max(0, Math.ceil(dates.length / target) - 1),
      hideOverlap: true,
      formatter: (value) => String(value),
    };
  }

  function tooltipBase(tokens) {
    return {
      backgroundColor: tokens.tooltipBg,
      borderColor: tokens.line,
      borderWidth: 1,
      padding: [10, 12],
      textStyle: { color: tokens.text, fontSize: 12 },
      // 与 CSS 自定义属性共用同一套圆角/连续曲率规则，描边与阴影随轮廓变化
      extraCssText: 'border-radius: var(--radius-control); corner-shape: var(--corner-shape); box-shadow: 0 12px 32px rgba(17, 17, 19, 0.12);',
    };
  }

  function areaGradient(color, alpha = 0.14) {
    if (typeof echarts !== 'undefined' && echarts.graphic && echarts.graphic.LinearGradient) {
      return new echarts.graphic.LinearGradient(0, 0, 0, 1, [
        { offset: 0, color: hexA(color, alpha) },
        { offset: 1, color: hexA(color, 0) },
      ]);
    }
    return hexA(color, alpha * 0.6);
  }

  function statusPill(label) {
    return `<span class="pill status-${STATUS_CLASS[label] || '未同步'}">${esc(label)}</span>`;
  }

  function sourcePill(source, label) {
    return `<span class="pill source-${esc(source)}">${esc(label)}</span>`;
  }

  function materialIcon(name, className = 'panel-icon') {
    return `<span class="material-symbols-outlined ${className}" aria-hidden="true">${name}</span>`;
  }

  function panelIcon(name) {
    return materialIcon(name);
  }

  function chartTokens() {
    const css = getComputedStyle(document.documentElement);
    const read = (name, fallback) => {
      const value = css.getPropertyValue(name);
      return value && value.trim() ? value.trim() : fallback;
    };
    const readPx = (name, fallback) => {
      const value = parseFloat(read(name, ''));
      return Number.isFinite(value) ? value : fallback;
    };
    return {
      text: read('--text', '#111113'),
      muted: read('--muted', '#6b6b73'),
      dim: read('--dim', '#9a9aa2'),
      line: read('--line', 'rgba(17, 17, 19, 0.07)'),
      lineStrong: read('--line-strong', 'rgba(17, 17, 19, 0.14)'),
      panel: read('--panel', '#ffffff'),
      panel2: read('--panel-2', '#fafafa'),
      tooltipBg: read('--tooltip-bg', '#ffffff'),
      accent: read('--accent', '#18181b'),
      up: read('--up', '#b83b38'),
      down: read('--down', '#2f7d62'),
      warning: read('--color-warning', '#b26a1b'),
      radiusCompact: readPx('--radius-compact', 6),
      radiusPill: readPx('--radius-pill', 999),
    };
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
    if (ANIMATE) {
      GSAP.fromTo(
        node,
        { autoAlpha: 0, y: 16, scale: 0.98 },
        {
          autoAlpha: 1,
          y: 0,
          scale: 1,
          duration: 0.28,
          ease: 'power2.out',
          clearProps: 'opacity,visibility,transform',
        }
      );
      setTimeout(() => {
        GSAP.to(node, {
          autoAlpha: 0,
          y: -6,
          duration: 0.22,
          ease: 'power1.in',
          onComplete: () => node.remove(),
        });
      }, 2600);
      setTimeout(() => node.remove(), 3400);
      return;
    }
    setTimeout(() => node.classList.add('leaving'), 2600);
    setTimeout(() => node.remove(), 3200);
  }

  function registerChart(chart, scope = 'page') {
    if (scope === 'modal') state.modalCharts.push(chart);
    else state.charts.push(chart);
    state.chart = chart;
    return chart;
  }

  function initChart(container, scope = 'page') {
    if (container) {
      const existing = echarts.getInstanceByDom(container);
      if (existing) {
        for (const list of [state.charts, state.modalCharts]) {
          const index = list.indexOf(existing);
          if (index >= 0) list.splice(index, 1);
        }
        existing.dispose();
      }
    }
    return registerChart(
      echarts.init(container, { textStyle: { fontFamily: CHART_FONT } }, { renderer: 'canvas' }),
      scope
    );
  }

  function disposeList(list) {
    for (const chart of list) {
      try {
        chart.dispose();
      } catch (_) {
        /* 已销毁 */
      }
    }
    list.length = 0;
  }

  function disposeChart() {
    disposeList(state.charts);
    state.chart = null;
  }

  function disposeModalCharts() {
    disposeList(state.modalCharts);
  }

  function errorBox(error) {
    return `<div class="error-box">加载失败：${esc(error && error.message ? error.message : error)}</div>`;
  }

  /* ------------------------------------------------------------ boot */
  async function boot() {
    bindEvents();
    if (CLOUD_READY) {
      try {
        const session = await window.FundCloud.getSession();
        state.cloudUser = session && session.user ? session.user : null;
        state.authEmail = (session && session.user && session.user.email) || '';
      } catch (_) {
        /* 没有会话不阻塞公开数据加载 */
      }
      window.FundCloud.onAuthChange((_event, session) => {
        state.cloudUser = session && session.user ? session.user : null;
        state.authEmail = (session && session.user && session.user.email) || '';
        renderHeader();
        if (STATIC_MODE) {
          state.portfolio = null;
          state.homeTrend = null;
          if (currentRoute().name === 'fund' || currentRoute().name === 'portfolio') {
            route();
          }
        } else if (state.settingsOpen && state.settingsTab === 'account') {
          renderSettingsTab();
        }
      });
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
        if (job.status === 'running') startJobPolling();
      }
    } catch (_) {
      /* 后台任务状态不可用时不影响页面 */
    }
    renderHeader();
  }

  async function refreshOverview(spin = false) {
    const button = document.getElementById('refresh-btn');
    if (spin && button) button.classList.add('spinning');
    try {
      state.overview = await api(API.overview);
      state.fundCache.clear();
      renderHeader();
    } catch (error) {
      toast(`数据加载失败：${error.message}`, 'error');
      console.error(error);
    } finally {
      if (spin && button) setTimeout(() => button.classList.remove('spinning'), 400);
    }
  }

  /* ------------------------------------------------------- data helpers */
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

  function poolCodes() {
    return (state.overview && state.overview.pool) || [];
  }

  function dashboardUniverse(portfolio) {
    const source = activeSourceData();
    const sourceName = source ? source.name : resolveActiveSource();
    const items = activeFunds();
    const map = new Map(items.map((fund) => [fund.code, { ...fund }]));

    for (const code of poolCodes()) {
      if (!map.has(code)) {
        map.set(code, {
          code,
          name: null,
          latest: null,
          start: null,
          rows: 0,
          status: '未同步',
          last_sync: null,
          note: '',
          latest_nav: null,
          change_pct: null,
          spark: [],
          source: sourceName,
          sourceLabel: source ? source.label : '',
        });
      }
    }

    for (const item of (portfolio && portfolio.items) || []) {
      const existing = map.get(item.code);
      if (existing) {
        existing.holding = item.holdings;
        existing.portfolioSource = item.source || existing.portfolioSource;
        if (!existing.name && item.name) existing.name = item.name;
      } else {
        map.set(item.code, {
          code: item.code,
          name: item.name,
          latest: item.holdings && item.holdings.latest_date,
          start: null,
          rows: 0,
          status: '正常',
          last_sync: null,
          note: '',
          latest_nav: item.holdings && item.holdings.latest_nav,
          change_pct: null,
          spark: [],
          source: item.source || sourceName,
          sourceLabel: '',
          holding: item.holdings,
          portfolioSource: item.source,
        });
      }
    }
    return [...map.values()];
  }

  function dashboardFunds(portfolio) {
    const query = state.homeQuery.trim().toLowerCase();
    let funds = dashboardUniverse(portfolio).filter(
      (fund) =>
        !query ||
        fund.code.includes(query) ||
        (fund.name || '').toLowerCase().includes(query)
    );

    if (state.homeFilter === 'holding') funds = funds.filter((fund) => fund.holding);
    else if (state.homeFilter === 'other') funds = funds.filter((fund) => !fund.holding);

    const sort = state.homeSort;
    funds.sort((left, right) => {
      if (sort === 'change') {
        return (Number(right.change_pct) || 0) - (Number(left.change_pct) || 0);
      }
      if (sort === 'name') {
        return displayName(left.name).localeCompare(displayName(right.name), 'zh-CN');
      }
      const leftValue = left.holding ? Number(left.holding.market_value) || 0 : -1;
      const rightValue = right.holding ? Number(right.holding.market_value) || 0 : -1;
      if (rightValue !== leftValue) return rightValue - leftValue;
      return left.code.localeCompare(right.code);
    });
    return funds;
  }

  function portfolioTotals(items) {
    const totals = {
      invested: 0,
      redeemed: 0,
      net: 0,
      market_value: 0,
      profit: 0,
      profit_pct: 0,
      today: 0,
      today_pct: 0,
      realized: 0,
      cost: 0,
      buys: 0,
    };
    for (const item of items) {
      const h = item.holdings || {};
      totals.invested += Number(h.invested) || 0;
      totals.redeemed += Number(h.redeemed) || 0;
      totals.market_value += Number(h.market_value) || 0;
      totals.realized += Number(h.realized) || 0;
      totals.cost += Number(h.cost) || 0;
      totals.today += Number(h.today_profit) || 0;
      totals.buys += Number(item.transactions) || 0;
    }
    totals.net = totals.invested - totals.redeemed;
    totals.profit = totals.market_value - totals.net;
    totals.profit_pct = totals.net ? (totals.profit / totals.net) * 100 : 0;
    const base = totals.market_value - totals.today;
    totals.today_pct = base ? (totals.today / base) * 100 : 0;
    return totals;
  }

  function fundHref(fund) {
    const source = fund.portfolioSource || fund.source || resolveActiveSource();
    if (!source) return '';
    return `#/fund/${esc(source)}/${esc(fund.code)}`;
  }

  /* ------------------------------------------------------- portfolio io */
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

  async function loadLocalPortfolio() {
    const list = await api(API.portfolio);
    const transactions = new Map();
    const navMap = new Map();
    const details = new Map();

    await Promise.all(
      list.items.map(async (item) => {
        const source = item.source || resolveActiveSource();
        const detailPromise = api(API.portfolioDetail(item.code)).catch(() => null);
        const navPromise = source
          ? api(API.nav(source, item.code)).catch(() => null)
          : Promise.resolve(null);
        const [detail, nav] = await Promise.all([detailPromise, navPromise]);
        if (detail) {
          details.set(item.code, detail);
          transactions.set(item.code, detail.transactions || []);
        }
        if (nav) {
          navMap.set(
            item.code,
            (nav.rows || [])
              .filter((row) => row[1] !== null && row[1] !== undefined)
              .map((row) => [row[0], Number(row[1])])
          );
        }
      })
    );

    return {
      items: list.items,
      transactions,
      navMap,
      details,
      needsLogin: false,
      cloudMissing: false,
      ready: true,
    };
  }

  async function loadStaticPortfolio() {
    if (!window.FundCloud || !window.FundCloud.isConfigured()) {
      return {
        items: [],
        transactions: new Map(),
        navMap: new Map(),
        details: new Map(),
        needsLogin: false,
        cloudMissing: true,
        ready: true,
      };
    }
    const session = await window.FundCloud.getSession();
    if (!session) {
      return {
        items: [],
        transactions: new Map(),
        navMap: new Map(),
        details: new Map(),
        needsLogin: true,
        cloudMissing: false,
        ready: true,
      };
    }
    state.authEmail = (session.user && session.user.email) || '';

    const transactions = await window.FundCloud.listTransactions();
    const groups = new Map();
    for (const tx of transactions) {
      if (!groups.has(tx.code)) groups.set(tx.code, []);
      groups.get(tx.code).push(tx);
    }
    const manifest = await loadManifest();
    const items = [];
    const txMap = new Map();
    const navMap = new Map();
    const details = new Map();

    for (const [code, rows] of groups) {
      const navInfo = await loadStaticNav(code, manifest);
      const holdings = window.FundCalc.computeHoldings(rows, navInfo.series);
      const detailRows = holdings.detail || [];
      const byId = new Map(
        detailRows
          .filter((row) => row.id !== null && row.id !== undefined)
          .map((row) => [String(row.id), row])
      );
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
      const summary = { ...holdings };
      delete summary.detail;
      items.push({
        code,
        name: navInfo.name,
        source: navInfo.source,
        transactions: rows.length,
        holdings: summary,
      });
      txMap.set(code, rows);
      navMap.set(code, navInfo.series);
      details.set(code, {
        code,
        name: navInfo.name,
        source: navInfo.source,
        holdings: summary,
        transactions: enriched,
      });
    }

    items.sort(
      (left, right) =>
        (right.holdings.market_value || 0) - (left.holdings.market_value || 0)
    );
    try {
      const settings = await window.FundCloud.getSettings();
      if (settings && Array.isArray(settings.funds)) {
        const funds = settings.funds.filter((code) => /^\d{6}$/.test(String(code)));
        if (funds.length) {
          state.cloudFunds = funds;
          if (state.overview) state.overview.pool = funds.slice();
        }
      }
    } catch (_) {
      /* 云端配置表未创建时不影响持仓加载 */
    }
    return {
      items,
      transactions: txMap,
      navMap,
      details,
      needsLogin: false,
      cloudMissing: false,
      ready: true,
    };
  }

  async function loadPortfolioData(force = false) {
    if (!force && state.portfolio && state.portfolio.ready) return state.portfolio;
    const data = STATIC_MODE ? await loadStaticPortfolio() : await loadLocalPortfolio();
    state.portfolio = data;
    state.homeTrend = null;
    renderHeader();
    return data;
  }

  /* --------------------------------------------------- portfolio series */
  function buildPortfolioSeries(items, transactions, navMap) {
    const funds = [];
    for (const item of items || []) {
      const series = (navMap.get(item.code) || [])
        .filter(([date, nav]) => date && Number.isFinite(Number(nav)))
        .map(([date, nav]) => [date, Number(nav)])
        .sort((left, right) => left[0].localeCompare(right[0]));
      if (!series.length) continue;

      const txs = (transactions.get(item.code) || [])
        .filter((tx) => (tx.status || 'ok') === 'ok')
        .slice()
        .sort((left, right) =>
          String(left.trade_time).localeCompare(String(right.trade_time))
        );

      const events = new Map();
      for (const tx of txs) {
        const [navDate, nav] = window.FundCalc.confirmNav(series, tx.trade_time);
        const amount = Number(tx.amount) || 0;
        if (!navDate || !nav || !amount) continue;
        if (!events.has(navDate)) events.set(navDate, []);
        events.get(navDate).push({ type: tx.type, amount, nav });
      }
      if (!events.size) continue;

      const navByDate = new Map(series);
      const navDates = series.map((row) => row[0]);
      const firstEvent = [...events.keys()].sort()[0];
      const activeDates = navDates.filter((date) => date >= firstEvent);
      if (!activeDates.length) continue;

      const sharesAt = new Map();
      const flowAt = new Map();
      let shares = 0;
      let invested = 0;
      let redeemed = 0;
      for (const date of activeDates) {
        for (const event of events.get(date) || []) {
          if (event.type === 'buy') {
            shares += event.amount / event.nav;
            invested += event.amount;
          } else {
            const sold = Math.min(event.amount / event.nav, shares);
            shares -= sold;
            redeemed += event.amount;
          }
        }
        sharesAt.set(date, shares);
        flowAt.set(date, { invested, redeemed });
      }

      funds.push({
        code: item.code,
        series,
        navByDate,
        navDates,
        activeDates,
        sharesAt,
        flowAt,
        firstEvent,
        navIdx: 0,
        shareIdx: 0,
        flowIdx: 0,
        nav: null,
        shares: null,
        invested: 0,
        redeemed: 0,
      });
    }

    if (!funds.length) return [];
    const allDates = [...new Set(funds.flatMap((fund) => fund.activeDates))].sort();
    const startDate = funds.map((fund) => fund.firstEvent).sort()[0];
    const points = [];

    for (const date of allDates) {
      if (date < startDate) continue;
      let value = 0;
      let invested = 0;
      let redeemed = 0;
      for (const fund of funds) {
        while (fund.navIdx < fund.navDates.length && fund.navDates[fund.navIdx] <= date) {
          fund.nav = fund.navByDate.get(fund.navDates[fund.navIdx]);
          fund.navIdx += 1;
        }
        while (fund.shareIdx < fund.activeDates.length && fund.activeDates[fund.shareIdx] <= date) {
          fund.shares = fund.sharesAt.get(fund.activeDates[fund.shareIdx]);
          fund.shareIdx += 1;
        }
        while (fund.flowIdx < fund.activeDates.length && fund.activeDates[fund.flowIdx] <= date) {
          const flow = fund.flowAt.get(fund.activeDates[fund.flowIdx]);
          fund.invested = flow.invested;
          fund.redeemed = flow.redeemed;
          fund.flowIdx += 1;
        }
        if (fund.nav === null || fund.shares === null) continue;
        value += fund.shares * fund.nav;
        invested += fund.invested;
        redeemed += fund.redeemed;
      }
      points.push({
        date,
        value: round2(value),
        profit: round2(value + redeemed - invested),
        net: round2(invested - redeemed),
      });
    }
    return points;
  }

  function dailyProfit(points) {
    if (!points.length) return [];
    const latest = points[points.length - 1].date;
    const start = dayOffset(latest, -92);
    const sliced = points.filter((point) => point.date >= start);
    const result = [];
    for (let index = 1; index < sliced.length; index += 1) {
      const value = round2(sliced[index].profit - sliced[index - 1].profit);
      const base = Number(sliced[index - 1].value) || 0;
      result.push({
        date: sliced[index].date,
        value,
        pct: base > 0 ? round2((value / base) * 100) : null,
      });
    }
    return result;
  }

  /* ------------------------------------------------------------- header */
  function renderHeader() {
    const target = document.getElementById('header-status');
    if (target) {
      const overview = state.overview;
      const source = activeSourceData();
      if (!overview || !source) {
        target.innerHTML = '<span class="status-dot off"></span>等待数据';
      } else {
        const funds = source.funds.length;
        const latest = source.funds.reduce(
          (acc, fund) => (fund.latest && (!acc || fund.latest > acc) ? fund.latest : acc),
          null
        );
        const lastSync = source.funds.reduce(
          (acc, fund) => (fund.last_sync && (!acc || fund.last_sync > acc) ? fund.last_sync : acc),
          null
        );
        target.innerHTML = `
          <span class="status-dot ${source.available ? 'ok' : 'off'}"></span>
          <span class="header-source">${esc(source.label)} (${esc(source.name)})</span>
          <span class="header-sep">·</span>
          <span>${int(funds)} 只基金</span>
          <span class="header-sep">·</span>
          <span>最新净值 ${esc(latest || '—')}</span>
          <span class="header-sep">|</span>
          <span class="header-mono">${STATIC_MODE ? `静态快照 · 预期 ${esc(overview.expected_date || '—')}` : `同步 ${esc(shortTime(lastSync))} · 预期 ${esc(overview.expected_date || '—')}`}</span>`;
      }
    }

    const account = document.getElementById('account-slot');
    if (account) {
      const email = (state.cloudUser && state.cloudUser.email) || state.authEmail || '';
      if (STATIC_MODE) {
        if (email) {
          account.innerHTML = `<span class="account-mail" title="${esc(email)}">${esc(email)}</span>
            <button class="link-btn" data-action="logout">退出</button>`;
        } else {
          account.innerHTML = '<span class="account-mail auth-badge"><span class="status-dot off"></span>未登录</span>';
        }
      } else if (email) {
        account.innerHTML = `<button class="link-btn account-mail" data-action="open-cloud" title="${esc(email)}">${esc(email)}</button>
          <button class="link-btn" data-action="open-cloud">云同步</button>
          <button class="link-btn" data-action="logout">退出</button>`;
      } else if (CLOUD_READY) {
        account.innerHTML = '<span class="account-mail mode-badge">本地模式</span>' +
          '<button class="btn btn-sm" data-action="open-cloud">登录云端</button>';
      } else {
        account.innerHTML = '<span class="account-mail mode-badge">本地模式</span>';
      }
    }
  }

  /* ------------------------------------------------------------- router */
  function currentRoute() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [path, query = ''] = raw.split('?');
    const parts = path.split('/').filter(Boolean);
    return {
      name: parts[0] || 'home',
      parts,
      params: new URLSearchParams(query),
    };
  }

  async function route() {
    killViewAnimations();
    if (!state.overview) await refreshOverview();
    const here = currentRoute();
    if (
      state.settingsOpen &&
      !['config', 'status', 'compare'].includes(here.name)
    ) {
      state.settingsOpen = false;
      if (modalAnimTl) {
        modalAnimTl.kill();
        modalAnimTl = null;
      }
      disposeModalCharts();
      const modal = document.getElementById('settings-modal');
      if (modal) modal.hidden = true;
      document.body.classList.remove('modal-open');
    }
    disposeChart();
    disposeModalCharts();
    renderHeader();
    const viewNode = view();
    if (viewNode) viewNode.classList.remove('view-auth', 'view-import');

    if (here.name === 'fund' && here.parts[1] && here.parts[2]) {
      const modeParam = here.params.get('mode');
      const rangeParam = here.params.get('range');
      if (modeParam && ['nav', 'acc'].includes(modeParam)) state.mode = modeParam;
      if (rangeParam && RANGE_DAYS[rangeParam] !== undefined) state.range = rangeParam;
      await renderFund(here.parts[1], here.parts[2]);
      return;
    }

    if (here.name === 'import') {
      if (here.parts[1] === 'csv' && here.parts[2] && here.parts[3]) {
        await renderCsvEditor(here.parts[2], here.parts[3]);
      } else {
        await renderImportPage(here.parts[1] || '', here.parts[2] || '');
      }
      return;
    }

    if (here.name === 'portfolio') {
      await redirectPortfolio(here.parts[1] || '');
      return;
    }

    if (here.name === 'config' || here.name === 'status' || here.name === 'compare') {
      await renderHome();
      const tab = here.name === 'config' ? 'pool' : here.name;
      openSettings(tab, { code: here.parts[1] || '', keepHash: true });
      return;
    }

    await renderHome();
  }

  async function redirectPortfolio(code) {
    try {
      const portfolio = await loadPortfolioData();
      const item = code
        ? portfolio.items.find((entry) => entry.code === code)
        : portfolio.items[0];
      if (item) {
        const source = item.source || resolveActiveSource();
        if (source) {
          location.replace(`#/fund/${encodeURIComponent(source)}/${encodeURIComponent(item.code)}`);
          return;
        }
      }
    } catch (error) {
      console.error(error);
    }
    location.replace('#/home');
  }

  /* --------------------------------------------------------------- home */
  async function renderHome() {
    const root = view();
    root.innerHTML = '<div class="loading">加载中…</div>';
    let portfolio;
    let portfolioError = null;
    try {
      portfolio = await loadPortfolioData();
    } catch (error) {
      portfolioError = error;
      portfolio = {
        items: [],
        transactions: new Map(),
        navMap: new Map(),
        details: new Map(),
      };
    }

    const overview = state.overview;
    const source = activeSourceData();
    if (!overview) {
      root.innerHTML = errorBox(new Error('总览数据不可用'));
      return;
    }

    const totals = portfolioTotals(portfolio.items);
    const funds = dashboardFunds(portfolio);
    state.homeFunds = funds;
    state.homeTotals = totals;

    if (!state.homeTrend) {
      state.homeTrend = buildPortfolioSeries(
        portfolio.items,
        portfolio.transactions || new Map(),
        portfolio.navMap || new Map()
      );
    }
    const trend = state.homeTrend || [];

    const latestNav = funds.reduce(
      (acc, fund) => (fund.latest && (!acc || fund.latest > acc) ? fund.latest : acc),
      null
    );
    const kpis = [
      ['累计买入', yuan(totals.invested), `${int(totals.buys)} 笔交易`, ''],
      ['当前市值', yuan(totals.market_value), `${portfolio.items.length} 只持仓`, ''],
      ['净投入', yuan(totals.net), '买入 − 卖出', ''],
      ['总收益', signedYuan(totals.profit), `总收益率 ${signed(totals.profit_pct)}`, signClass(totals.profit)],
      ['当日收益', signedYuan(totals.today), `当日 ${signed(totals.today_pct)}`, signClass(totals.today)],
      ['已实现收益', signedYuan(totals.realized), '卖出部分落袋', signClass(totals.realized)],
    ];

    if (STATIC_MODE && (portfolio.needsLogin || portfolio.cloudMissing)) {
      const pageHead = `<div class="page-head home-head">
        <div>
          <div class="page-title-row">
            <h1 class="page-title">我的持仓</h1>
            <span class="badge">${portfolio.cloudMissing ? '静态数据 · 持仓未配置' : '静态数据 · 持仓来自 Supabase'}</span>
          </div>
          <p class="page-sub">${esc(source ? source.label : '未选择数据源')} · 最新净值日 ${esc(latestNav || '—')} · 预期 ${esc(overview.expected_date || '—')}</p>
        </div>
      </div>`;
      root.classList.add('view-auth');
      root.innerHTML = `${pageHead}
        ${portfolioError ? `<div class="error-box">持仓加载失败：${esc(portfolioError.message)}</div>` : ''}
        <div class="auth-stage">
          ${portfolio.cloudMissing ? unconfiguredCardHtml() : loginFormHtml('登录后查看持仓', 'GitHub Pages 使用 Supabase 账号登录')}
        </div>`;
      animateViewIn(root);
      return;
    }
    root.classList.remove('view-auth');

    root.innerHTML = `
      <div class="page-head home-head">
        <div>
          <div class="page-title-row">
            <h1 class="page-title">我的持仓</h1>
            <span class="badge">${STATIC_MODE ? '静态数据 · 持仓来自 Supabase' : '本地 SQLite'}</span>
          </div>
          <p class="page-sub">${esc(source ? source.label : '未选择数据源')} · 最新净值日 ${esc(latestNav || '—')} · 预期 ${esc(overview.expected_date || '—')}</p>
        </div>
        <div class="home-head-actions">
          <button class="btn" data-action="open-status">${materialIcon('sync', 'btn-icon')}同步状态</button>
        </div>
      </div>

      ${portfolioError ? `<div class="error-box" style="margin-bottom:14px">持仓加载失败：${esc(portfolioError.message)}</div>` : ''}

      <div class="kpi-grid">
        ${kpis
          .map(
            ([label, value, hint, cls]) => `<div class="kpi-card">
              <div class="kpi-label">${esc(label)}</div>
              <div class="kpi-value ${cls}">${esc(value)}</div>
              <div class="kpi-hint ${cls}">${esc(hint)}</div>
            </div>`
          )
          .join('')}
      </div>

      <div class="dash-grid">
        <div class="dash-main-left">
          <div class="dash-top">
            <div class="card panel trend-card">
              <div class="panel-head">
                <div class="panel-heading">
                  <div class="panel-title-row">${panelIcon('trending_up')}<span class="panel-title">持仓收益走势</span></div>
                  <span class="panel-sub">实线 总资产 · 虚线 累计收益</span>
                </div>
                <div class="panel-actions">
                  <div class="seg compact" id="home-range">
                    ${HOME_RANGES.map(
                      (range) =>
                        `<button data-home-range="${range}" class="${state.homeRange === range ? 'active' : ''}">${RANGE_LABELS[range]}</button>`
                    ).join('')}
                  </div>
                </div>
              </div>
              <div id="trend-chart" class="chart chart-trend"></div>
              <div class="chart-legend">
                <span>总资产 <b id="trend-total">—</b></span>
                <span>累计收益 <b id="trend-profit" class="flat">—</b></span>
              </div>
            </div>

            <div class="card panel alloc-card">
              <div class="panel-head">
                <div class="panel-title-row">${panelIcon('pie_chart')}<span class="panel-title">资产配置</span></div>
                <span class="panel-sub">按持仓市值</span>
              </div>
              <div id="alloc-chart" class="chart chart-alloc"></div>
              <div class="alloc-legend" id="alloc-legend"></div>
            </div>
          </div>

          <div class="card panel fund-panel">
            <div class="panel-head">
              <div class="panel-title-row">${panelIcon('list_alt')}<span class="panel-title">全部基金</span><span class="panel-sub" id="fund-count">${funds.length} 只</span></div>
              <div class="panel-actions fund-tools">
                <div class="seg compact" id="home-filter">
                  <button data-home-filter="all" class="${state.homeFilter === 'all' ? 'active' : ''}">全部</button>
                  <button data-home-filter="holding" class="${state.homeFilter === 'holding' ? 'active' : ''}">持仓</button>
                  <button data-home-filter="other" class="${state.homeFilter === 'other' ? 'active' : ''}">未持有</button>
                </div>
                <span class="search-field">
                  <span class="material-symbols-outlined" aria-hidden="true">search</span>
                  <input class="input search-input" id="fund-search" placeholder="搜索名称或代码..." value="${esc(state.homeQuery)}" autocomplete="off" spellcheck="false">
                </span>
                <select class="select" id="home-sort">
                  <option value="holding" ${state.homeSort === 'holding' ? 'selected' : ''}>按持仓金额</option>
                  <option value="change" ${state.homeSort === 'change' ? 'selected' : ''}>按日涨跌</option>
                  <option value="name" ${state.homeSort === 'name' ? 'selected' : ''}>按名称</option>
                </select>
              </div>
            </div>
            <div id="fund-table-slot"></div>
          </div>

          <div class="card panel calendar-card">
            <div class="panel-head">
              <div class="panel-heading">
                <div class="panel-title-row">${panelIcon('calendar_month')}<span class="panel-title">收益日历</span></div>
                <span class="panel-sub">近 3 个月每日盈亏</span>
              </div>
              <div class="panel-actions">
                <div class="seg compact" id="calendar-mode" role="group" aria-label="日历显示方式">
                  <button type="button" data-cal-mode="amount" class="${state.calendarMode === 'amount' ? 'active' : ''}" aria-pressed="${state.calendarMode === 'amount'}">收益额</button>
                  <button type="button" data-cal-mode="pct" class="${state.calendarMode === 'pct' ? 'active' : ''}" aria-pressed="${state.calendarMode === 'pct'}">收益率</button>
                </div>
                <div class="cal-legend">
                  <span class="is-loss">亏损</span>
                  <i class="cal-swatch loss-strong"></i><i class="cal-swatch loss-weak"></i><i class="cal-swatch flat"></i><i class="cal-swatch gain-weak"></i><i class="cal-swatch gain-strong"></i>
                  <span class="is-gain">盈利</span>
                </div>
              </div>
            </div>
            <div id="calendar-chart" class="calendar-body"></div>
          </div>
        </div>

        <aside class="dash-rail">
          <article class="card rail-card">
            <div class="rail-head">
              <div class="panel-title-row">${panelIcon('bar_chart')}<span class="panel-title">今日收益贡献</span></div>
              <span class="rail-sub" id="contribution-total"></span>
            </div>
            <div class="rail-body" id="contribution-list"></div>
          </article>
          <article class="card rail-card">
            <div class="rail-head">
              <div class="panel-title-row">${panelIcon('leaderboard')}<span class="panel-title">基金池涨跌榜</span></div>
            </div>
            <div class="rail-body" id="movers-list"></div>
          </article>
          <article class="card rail-card">
            <div class="rail-head">
              <div class="panel-title-row">${panelIcon('donut_small')}<span class="panel-title">持仓集中度</span></div>
            </div>
            <div class="rail-body" id="concentration-list"></div>
          </article>
          <article class="card rail-card">
            <div class="rail-head">
              <div class="panel-title-row">${panelIcon('health_and_safety')}<span class="panel-title">数据健康</span></div>
              <button class="link-btn rail-detail" data-action="open-status">详情</button>
            </div>
            <div class="rail-body" id="health-list"></div>
          </article>
        </aside>
      </div>`;

    paintFundList();
    paintContribution();
    paintMovers();
    paintConcentration();
    paintHealth();
    paintHomeCharts(trend, portfolio.items);
    bindHomeEvents();
    animateViewIn(root);
  }

  function paintFundList() {
    const slot = document.getElementById('fund-table-slot');
    const count = document.getElementById('fund-count');
    if (!slot) return;
    const funds = state.homeFunds || [];
    if (count) count.textContent = `${funds.length} 只`;
    if (!funds.length) {
      slot.innerHTML = '<div class="empty"><h3>没有匹配的基金</h3><p>在设置中把基金代码加入基金池，或调整筛选条件。</p></div>';
      return;
    }
    const totalValue = state.homeTotals ? state.homeTotals.market_value : 0;
    const rows = funds.map((fund) => fundRowHtml(fund, totalValue)).join('');
    const cards = funds.map((fund) => fundCardHtml(fund, totalValue)).join('');
    slot.innerHTML = `
      <div class="table-wrap fund-table-wrap">
        <table class="data-table fund-table">
          <thead><tr>
            <th>基金</th><th class="num">最新净值</th><th class="num">日涨跌</th>
            <th class="num">持仓金额</th><th class="num">持仓收益</th><th class="num">占比</th>
            <th class="num">近30日</th><th>状态</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="fund-cards">${cards}</div>`;
  }

  function fundCardHtml(fund, totalValue) {
    const holding = fund.holding;
    const marketValue = holding ? Number(holding.market_value) || 0 : 0;
    const change = fund.change_pct;
    const profit = holding ? Number(holding.profit) || 0 : null;
    const profitPct = holding ? Number(holding.profit_pct) || 0 : null;
    const href = fund.status === '未同步' && !fund.rows ? '' : fundHref(fund);
    return `<div class="fund-card" ${href ? `data-href="${href}" tabindex="0" role="link"` : ''}>
      <div class="fund-card-head">
        <div>
          <div class="fund-name-row">
            <span class="fund-card-name">${esc(displayName(fund.name))}</span>
            ${fund.portfolioSource ? '<span class="tag-hold">持仓</span>' : ''}
          </div>
          <div class="fund-card-code"><span class="mono">${esc(fund.code)}</span>${fund.rows ? `<button class="link-btn" data-action="open-compare" data-code="${esc(fund.code)}">对比</button>` : ''}</div>
        </div>
        ${statusPill(fund.status)}
      </div>
      <div class="fund-card-metrics">
        <div><span>日涨跌</span><b class="${signClass(change)}">${change === null || change === undefined || change === '' ? '—' : signed(change)}</b></div>
        <div><span>持仓金额</span><b>${holding ? `¥${money(marketValue)}` : '—'}</b></div>
        <div><span>持仓收益</span><b class="${signClass(profit)}">${holding ? signedYuan(profit) : '—'}</b></div>
        <div><span>收益率</span><b class="${signClass(profitPct)}">${holding ? signed(profitPct) : '—'}</b></div>
      </div>
    </div>`;
  }

  function fundRowHtml(fund, totalValue) {
    const holding = fund.holding;
    const marketValue = holding ? Number(holding.market_value) || 0 : 0;
    const weight = totalValue > 0 ? (marketValue / totalValue) * 100 : 0;
    const href = fund.status === '未同步' && !fund.rows ? '' : fundHref(fund);
    const change = fund.change_pct;
    const profit = holding ? Number(holding.profit) || 0 : null;
    const profitPct = holding ? Number(holding.profit_pct) || 0 : null;
    return `<tr class="fund-row" ${href ? `data-href="${href}" tabindex="0" role="link"` : ''} data-code="${esc(fund.code)}">
      <td class="fund-cell">
        <div class="fund-name-row">
          <span class="fund-name">${esc(displayName(fund.name))}</span>
          ${fund.portfolioSource ? '<span class="tag-hold">持仓</span>' : ''}
        </div>
        <div class="fund-meta"><span class="mono">${esc(fund.code)}</span>${fund.rows ? `<button class="link-btn fund-compare" data-action="open-compare" data-code="${esc(fund.code)}">对比</button>` : ''}</div>
      </td>
      <td class="num">
        <div class="mono">${esc(fund.latest_nav ? num(fund.latest_nav) : '—')}</div>
        <div class="cell-sub">${esc(fund.latest || '—')}</div>
      </td>
      <td class="num ${signClass(change)}">${change === null || change === undefined || change === '' ? '—' : signed(change)}</td>
      <td class="num">${holding ? `¥${money(marketValue)}` : '<span class="muted">—</span>'}</td>
      <td class="num">
        ${holding
          ? `<div class="${signClass(profit)}">${signedYuan(profit)}</div><div class="cell-sub ${signClass(profit)}">${signed(profitPct)}</div>`
          : '<span class="muted">—</span>'}
      </td>
      <td class="num">
        ${holding
          ? `<div class="weight-cell"><span>${weight.toFixed(1)}%</span><span class="weight-bar"><i style="width:${Math.min(weight * 3, 100).toFixed(1)}%"></i></span></div>`
          : '<span class="muted">—</span>'}
      </td>
      <td class="num">${sparklineHtml(fund.spark)}</td>
      <td>${statusPill(fund.status)}</td>
    </tr>`;
  }

  function sparklineHtml(points) {
    const values = (points || []).map(Number).filter(Number.isFinite);
    if (values.length < 2) return '<span class="muted">—</span>';
    const width = 63;
    const height = 20;
    const padding = 2;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const step = (width - padding * 2) / (values.length - 1);
    const coords = values.map((value, index) => {
      const x = padding + index * step;
      const y = height - padding - ((value - min) / span) * (height - padding * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const up = values[values.length - 1] >= values[0];
    return `<svg class="sparkline ${up ? 'up' : 'down'}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
      <polyline points="${coords.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>
    </svg>`;
  }

  function paintContribution() {
    const target = document.getElementById('contribution-list');
    if (!target) return;
    const items = ((state.portfolio && state.portfolio.items) || [])
      .filter((item) => item.holdings)
      .slice()
      .sort(
        (left, right) =>
          Math.abs(Number(right.holdings.today_profit) || 0) -
          Math.abs(Number(left.holdings.today_profit) || 0)
      )
      .slice(0, 6);
    const totalNode = document.getElementById('contribution-total');
    if (totalNode) {
      const total = ((state.portfolio && state.portfolio.items) || []).reduce(
        (sum, item) => sum + (Number(item.holdings && item.holdings.today_profit) || 0),
        0
      );
      totalNode.textContent = signedYuan(total);
      totalNode.className = `rail-sub ${signClass(total)}`;
    }
    if (!items.length) {
      target.innerHTML = '<div class="rail-empty">还没有持仓</div>';
      return;
    }
    const max = Math.max(
      ...items.map((item) => Math.abs(Number(item.holdings.today_profit) || 0)),
      1
    );
    target.innerHTML = items
      .map((item) => {
        const profit = Number(item.holdings.today_profit) || 0;
        const width = (Math.abs(profit) / max) * 100;
        return `<div class="rank-row">
          <div class="rank-main">
            <span class="rank-name">${esc(displayName(item.name))}</span>
            <span class="mono ${signClass(profit)}">${signedMoney(profit)}</span>
          </div>
          <div class="bar-track"><i class="${signClass(profit)}" style="width:${width.toFixed(1)}%"></i></div>
        </div>`;
      })
      .join('');
  }

  function paintMovers() {
    const target = document.getElementById('movers-list');
    if (!target) return;
    const funds = activeFunds().filter(
      (fund) =>
        fund.change_pct !== null &&
        fund.change_pct !== undefined &&
        fund.change_pct !== '' &&
        Number.isFinite(Number(fund.change_pct))
    );
    if (!funds.length) {
      target.innerHTML = '<div class="rail-empty">暂无涨跌数据</div>';
      return;
    }
    const sorted = funds
      .slice()
      .sort((left, right) => Number(right.change_pct) - Number(left.change_pct));
    const gainers = sorted.filter((fund) => Number(fund.change_pct) > 0).slice(0, 4);
    const losers = sorted
      .filter((fund) => Number(fund.change_pct) < 0)
      .slice(-4)
      .reverse();
    const row = (fund) => `<a class="mover-row" href="${fundHref(fund)}">
      <span class="rank-name">${esc(displayName(fund.name))}</span>
      <span class="mono ${signClass(fund.change_pct)}">${signed(fund.change_pct)}</span>
    </a>`;
    target.innerHTML = `
      <div class="mover-block"><div class="mover-title up">领涨</div><div class="mover-list">${gainers.length ? gainers.map(row).join('') : '<div class="rail-empty">暂无上涨</div>'}</div></div>
      <div class="mover-block"><div class="mover-title down">领跌</div><div class="mover-list">${losers.length ? losers.map(row).join('') : '<div class="rail-empty">暂无下跌</div>'}</div></div>`;
  }

  function paintConcentration() {
    const target = document.getElementById('concentration-list');
    if (!target) return;
    const items = ((state.portfolio && state.portfolio.items) || [])
      .filter((item) => Number(item.holdings && item.holdings.market_value) > 0)
      .slice()
      .sort(
        (left, right) =>
          Number(right.holdings.market_value) - Number(left.holdings.market_value)
      );
    const total = items.reduce((sum, item) => sum + (Number(item.holdings.market_value) || 0), 0);
    if (!items.length || total <= 0) {
      target.innerHTML = '<div class="rail-empty">还没有持仓</div>';
      return;
    }
    const top1 = (Number(items[0].holdings.market_value) / total) * 100;
    const top3 =
      (items
        .slice(0, 3)
        .reduce((sum, item) => sum + (Number(item.holdings.market_value) || 0), 0) /
        total) *
      100;
    target.innerHTML = `
      <div class="concentration-main">
        <div><span>最大持仓</span><b>${top1.toFixed(1)}%</b></div>
        <div><span>Top 3 占比</span><b>${top3.toFixed(1)}%</b></div>
        <div><span>持仓数</span><b>${items.length}</b></div>
      </div>
      <div class="concentration-foot">
        <span class="concentration-name">最大持仓：${esc(displayName(items[0].name))}</span>
        <span class="concentration-pct">${top3.toFixed(1)}% Top3</span>
      </div>
      <div class="bar-track large"><i class="accent" style="width:${Math.min(top3, 100).toFixed(1)}%"></i></div>`;
  }

  function paintHealth() {
    const target = document.getElementById('health-list');
    if (!target) return;
    const source = activeSourceData();
    const funds = dashboardUniverse(state.portfolio);
    const counts = { 正常: 0, 待更新: 0, 失败: 0, 未同步: 0, 无数据: 0 };
    for (const fund of funds) counts[fund.status] = (counts[fund.status] || 0) + 1;
    const lastSync = (source ? source.funds : []).reduce(
      (acc, fund) => (fund.last_sync && (!acc || fund.last_sync > acc) ? fund.last_sync : acc),
      null
    );
    target.innerHTML = `
      <div class="health-grid">
        <div class="health-tile status-ok"><b>${counts['正常'] || 0}</b><span>正常</span></div>
        <div class="health-tile status-待更新"><b>${counts['待更新'] || 0}</b><span>待更新</span></div>
        <div class="health-tile status-失败"><b>${counts['失败'] || 0}</b><span>失败</span></div>
        <div class="health-tile status-未同步"><b>${counts['未同步'] || 0}</b><span>未同步</span></div>
      </div>
      <div class="health-foot">
        <div class="health-line">最近同步时间 <b>${esc(shortTime(lastSync))}</b></div>
        <div class="health-line">预期交易日 <b>${esc((state.overview && state.overview.expected_date) || '—')}</b></div>
      </div>`;
  }

  function paintHomeCharts(trend, items) {
    paintTrendChart(trend);
    paintAllocationChart(items);
    paintCalendarChart(trend);
  }

  function paintTrendChart(points) {
    const container = document.getElementById('trend-chart');
    if (!container) return;
    container.classList.remove('chart-empty');
    if (!window.echarts) {
      container.innerHTML = '<div class="empty">图表库未加载</div>';
      return;
    }
    const sliced = slicePoints(points || [], state.homeRange);
    const totalNode = document.getElementById('trend-total');
    const profitNode = document.getElementById('trend-profit');
    if (!sliced.length) {
      if (totalNode) totalNode.textContent = '—';
      if (profitNode) {
        profitNode.textContent = '—';
        profitNode.className = 'flat';
      }
      container.classList.add('chart-empty');
      container.innerHTML = '<div class="empty"><h3>还没有可展示的收益走势</h3><p>导入或手动添加交易后这里会显示总资产曲线。</p></div>';
      return;
    }
    const last = sliced[sliced.length - 1];
    if (totalNode) totalNode.textContent = `¥${compactMoney(last.value)}`;
    if (profitNode) {
      profitNode.textContent = signedYuan(last.profit);
      profitNode.className = signClass(last.profit);
    }
    const tokens = chartTokens();
    const dates = sliced.map((point) => point.date);
    const values = sliced.map((point) => point.value);
    const profits = sliced.map((point) => point.profit);
    const chart = initChart(container);
    chart.setOption({
      animationDuration: CHART_ANIMATION,
      grid: { left: 12, right: 18, top: 20, bottom: 30, containLabel: true },
      tooltip: {
        ...tooltipBase(tokens),
        trigger: 'axis',
        confine: true,
        axisPointer: { type: 'line', lineStyle: { color: tokens.lineStrong, width: 1 } },
        formatter: (params) => {
          if (!params || !params.length) return '';
          const index = params[0].dataIndex;
          const point = sliced[index];
          if (!point) return '';
          return `<div class="chart-tip">
            <div class="chart-tip-date">${esc(point.date)}</div>
            <div class="chart-tip-row"><span>总资产</span><b>¥${money(point.value)}</b></div>
            <div class="chart-tip-row"><span>累计收益</span><b class="${signClass(point.profit)}">${signedYuan(point.profit)}</b></div>
            <div class="chart-tip-row"><span>净投入</span><b>¥${money(point.net)}</b></div>
          </div>`;
        },
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: tokens.line } },
        axisTick: { show: false },
        axisLabel: axisLabelConfig(dates),
      },
      yAxis: [
        {
          type: 'value',
          scale: true,
          splitNumber: 4,
          axisLabel: { color: tokens.muted, fontSize: 10, formatter: (value) => `¥${(value / 10000).toFixed(1)}万` },
          splitLine: { lineStyle: { color: tokens.line, type: 'dashed' } },
          axisLine: { show: false },
          axisTick: { show: false },
        },
        {
          type: 'value',
          scale: true,
          axisLabel: { show: false },
          splitLine: { show: false },
          axisLine: { show: false },
          axisTick: { show: false },
        },
      ],
      series: [
        {
          name: '总资产',
          type: 'line',
          data: values,
          smooth: 0.35,
          smoothMonotone: 'x',
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2, color: tokens.accent },
          itemStyle: { color: tokens.accent, borderColor: tokens.panel, borderWidth: 2 },
          emphasis: { focus: 'series', scale: 1.4 },
          areaStyle: { color: areaGradient(tokens.accent, 0.12), opacity: 1 },
        },
        {
          name: '累计收益',
          type: 'line',
          yAxisIndex: 1,
          data: profits,
          smooth: 0.35,
          smoothMonotone: 'x',
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { width: 1.5, color: tokens.muted, type: [5, 4], opacity: 0.8 },
          itemStyle: { color: tokens.muted, borderColor: tokens.panel, borderWidth: 2 },
          emphasis: { focus: 'series', scale: 1.3 },
        },
      ],
    });
  }

  function paintAllocationChart(items) {
    const container = document.getElementById('alloc-chart');
    const legend = document.getElementById('alloc-legend');
    if (!container) return;
    container.classList.remove('chart-empty');
    const holdings = (items || [])
      .filter((item) => Number(item.holdings && item.holdings.market_value) > 0)
      .slice()
      .sort(
        (left, right) =>
          Number(right.holdings.market_value) - Number(left.holdings.market_value)
      );
    if (!holdings.length) {
      container.classList.add('chart-empty');
      container.innerHTML = '<div class="empty"><p>还没有持仓</p></div>';
      if (legend) legend.innerHTML = '';
      return;
    }
    const total = holdings.reduce((sum, item) => sum + Number(item.holdings.market_value), 0);
    const top = holdings.slice(0, 6).map((item, index) => ({
      name: displayName(item.name),
      value: Number(item.holdings.market_value),
      color: ALLOC_COLORS[index % ALLOC_COLORS.length],
    }));
    if (holdings.length > 6) {
      top.push({
        name: '其他',
        value: holdings
          .slice(6)
          .reduce((sum, item) => sum + Number(item.holdings.market_value), 0),
        color: ALLOC_OTHER_COLOR,
      });
    }
    if (!window.echarts) {
      container.innerHTML = '<div class="empty">图表库未加载</div>';
      return;
    }
    const tokens = chartTokens();
    const chart = initChart(container);
    chart.setOption({
      animationDuration: CHART_ANIMATION,
      tooltip: {
        ...tooltipBase(tokens),
        trigger: 'item',
        confine: true,
        formatter: (param) => `<div class="chart-tip-date">${esc(param.name)}</div>
          <div class="chart-tip-row"><span>持仓市值</span><b>¥${money(param.value)}</b></div>
          <div class="chart-tip-row"><span>占比</span><b>${param.percent}%</b></div>`,
      },
      title: {
        text: `¥${compactMoney(total)}`,
        subtext: '总市值',
        left: 'center',
        top: '38%',
        textStyle: { color: tokens.text, fontSize: 16, fontWeight: 700 },
        subtextStyle: { color: tokens.muted, fontSize: 11 },
      },
      series: [
        {
          type: 'pie',
          radius: ['62%', '82%'],
          center: ['50%', '50%'],
          avoidLabelOverlap: true,
          minAngle: 3,
          padAngle: 1.5,
          label: { show: false },
          itemStyle: {
            borderColor: tokens.panel,
            borderWidth: 2,
            borderRadius: tokens.radiusCompact,
          },
          emphasis: { scale: true, scaleSize: 4 },
          data: top.map((entry) => ({
            name: entry.name,
            value: entry.value,
            itemStyle: { color: entry.color },
          })),
        },
      ],
    });
    if (legend) {
      legend.innerHTML = top
        .map(
          (entry) => `<div class="alloc-item">
            <span class="alloc-dot" style="background:${entry.color}"></span>
            <span class="alloc-name">${esc(entry.name)}</span>
            <span class="alloc-pct">${total ? ((entry.value / total) * 100).toFixed(1) : '0.0'}%</span>
          </div>`
        )
        .join('');
    }
  }

  function paintCalendarChart(points, options = {}) {
    const container = document.getElementById('calendar-chart');
    if (!container) return;
    container.classList.remove('chart-empty');
    const data = dailyProfit(points || []);
    if (!data.length) {
      container.classList.add('chart-empty');
      container.innerHTML = '<div class="empty"><p>还没有足够的交易与净值数据</p></div>';
      return;
    }
    const mode = state.calendarMode === 'pct' ? 'pct' : 'amount';
    const byDate = new Map(data.map((point) => [point.date, point]));
    const modeValue = (point) => (mode === 'pct' ? point.pct : point.value);
    const maxAbs =
      data.reduce((acc, point) => {
        const value = modeValue(point);
        return value === null || value === undefined ? acc : Math.max(acc, Math.abs(value));
      }, 0) || 1;
    const last = new Date(`${data[data.length - 1].date}T00:00:00`);
    const pad2 = (value) => String(value).padStart(2, '0');
    const months = [2, 1, 0].map(
      (offset) => new Date(last.getFullYear(), last.getMonth() - offset, 1)
    );
    container.innerHTML = `<div class="calendar-months">${months
      .map((cursor) => {
        const year = cursor.getFullYear();
        const month = cursor.getMonth() + 1;
        const days = new Date(year, month, 0).getDate();
        const cells = [];
        for (let day = 1; day <= days; day += 1) {
          const date = `${year}-${pad2(month)}-${pad2(day)}`;
          const point = byDate.get(date);
          const raw = point ? modeValue(point) : undefined;
          const hasValue = raw !== null && raw !== undefined && Number.isFinite(Number(raw));
          const level = hasValue ? Math.min(1, Math.abs(Number(raw)) / maxAbs) : 0;
          let kind = 'none';
          if (hasValue) {
            if (Number(raw) === 0) {
              kind = 'flat';
            } else {
              const strong = level > 0.5;
              if (raw > 0) kind = strong ? 'gain-strong' : 'gain-weak';
              else kind = strong ? 'loss-strong' : 'loss-weak';
            }
          }
          const label = !hasValue
            ? ''
            : mode === 'pct'
              ? Math.abs(Number(raw)) < 0.05
                ? '0.0%'
                : signed(raw, 1)
              : compactSignedYuan(raw);
          const title = !point
            ? `${date} · 无数据`
            : `${date} · ${signedYuan(point.value)}${point.pct === null || point.pct === undefined ? '' : ` · ${signed(point.pct)}`}`;
          cells.push(
            `<span class="calendar-cell ${kind}" title="${esc(title)}">
              <span class="cal-day">${day}</span><span class="cal-value">${label ? esc(label) : ''}</span>
            </span>`
          );
        }
        return `<div class="calendar-month">
          <h4 class="calendar-month-title">${year}年${pad2(month)}月</h4>
          <div class="calendar-grid">${cells.join('')}</div>
        </div>`;
      })
      .join('')}</div>`;
    if (options.animate !== false) animateCalendarIn(container);
  }

  function bindHomeEvents() {
    const search = document.getElementById('fund-search');
    if (search) {
      search.addEventListener('input', () => {
        state.homeQuery = search.value;
        state.homeFunds = dashboardFunds(state.portfolio);
        paintFundList();
      });
    }
    const sort = document.getElementById('home-sort');
    if (sort) {
      sort.addEventListener('change', () => {
        state.homeSort = sort.value;
        state.homeFunds = dashboardFunds(state.portfolio);
        paintFundList();
      });
    }
    const calToggle = document.getElementById('calendar-mode');
    if (calToggle) {
      calToggle.addEventListener('click', (event) => {
        const button = event.target.closest('[data-cal-mode]');
        if (!button) return;
        const mode = button.dataset.calMode === 'pct' ? 'pct' : 'amount';
        if (mode === state.calendarMode) return;
        state.calendarMode = mode;
        calToggle.querySelectorAll('[data-cal-mode]').forEach((item) => {
          const active = item.dataset.calMode === mode;
          item.classList.toggle('active', active);
          item.setAttribute('aria-pressed', String(active));
        });
        paintCalendarChart(state.homeTrend || [], { animate: false });
      });
    }
  }

  /* --------------------------------------------------------------- fund */
  async function loadFund(source, code) {
    const key = `${source}:${code}`;
    if (state.fundCache.has(key)) return state.fundCache.get(key);
    const [detail, nav] = await Promise.all([api(API.fund(source, code)), api(API.nav(source, code))]);
    const payload = { source, code, detail, rows: nav.rows };
    state.fundCache.set(key, payload);
    return payload;
  }

  async function loadFundHolding(code) {
    try {
      const portfolio = await loadPortfolioData();
      if (portfolio.needsLogin) return { needsLogin: true, held: false };
      if (portfolio.cloudMissing) return { cloudMissing: true, held: false };
      const detail = portfolio.details && portfolio.details.get(code);
      if (detail) return { held: true, detail };
      return { held: false };
    } catch (error) {
      return { held: false, error };
    }
  }

  async function renderFund(source, code) {
    try {
      if (!state.importBusy) state.importResult = null;
      const [payload, holding] = await Promise.all([
        loadFund(source, code),
        loadFundHolding(code),
      ]);
      state.fund = payload;
      state.fundHolding = holding;
      state.portfolioCode = code;
      state.page = 1;
      paintFund();
      animateViewIn(view());
    } catch (error) {
      view().innerHTML = `<div class="page-head"><a class="back-link" href="#/home">← 返回首页</a></div>${errorBox(error)}`;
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

    const chartRows = sliceRange(rows, state.range);
    const chartMax = chartRows.reduce(
      (max, row) => Math.max(max, Number(row[state.mode === 'acc' ? 2 : 1]) || 0),
      0
    );
    const costNav = holdingCostNav();
    const showCost = costNav > 0 && !(state.mode === 'acc' && accDiffers);
    const rangeValues = chartRows
      .map((row) => Number(row[state.mode === 'acc' ? 2 : 1]))
      .filter((value) => Number.isFinite(value) && value > 0);
    const rangeLow = rangeValues.length ? Math.min(...rangeValues) : 0;
    const rangeHigh = rangeValues.length ? Math.max(...rangeValues) : 0;
    const costOutOfRange =
      showCost && rangeValues.length > 0 && (costNav < rangeLow * 0.98 || costNav > rangeHigh * 1.02);

    // 宽屏时净值卡放到右侧栏顶部，窄屏时仍留在基金信息卡内。
    const latestCard = (extraClass) => `<article class="card latest-box ${extraClass}">
      <div class="label">最新单位净值</div>
      <div class="latest-row">
        <div class="value">${num(latest.nav)}</div>
        <div class="change ${signClass(change)}">${change === null || change === undefined ? '—' : signed(change)}</div>
      </div>
      <div class="date">净值日期 ${esc(latest.date || '—')}</div>
    </article>`;

    const canManual = Boolean(
      state.fundHolding &&
        !state.fundHolding.needsLogin &&
        !state.fundHolding.cloudMissing
    );

    view().innerHTML = `
      <div class="page-head detail-page-head">
        <div>
          <a class="back-link" href="#/home">${materialIcon('arrow_back', 'btn-icon')}返回首页</a>
          <h1 class="page-title">${esc(name)}</h1>
          <p class="page-sub">${esc(label)} (${esc(source)}) · ${esc(detail.code)}</p>
        </div>
        <div class="form-row">
          ${canManual ? `<button class="btn primary" data-action="portfolio-manual">${materialIcon('edit_note', 'btn-icon')}手动录入</button>` : ''}
          <button class="btn" data-action="open-compare" data-code="${esc(detail.code)}">${materialIcon('compare_arrows', 'btn-icon')}数据源对比</button>
          ${STATIC_MODE ? '' : `<button class="btn danger" data-action="delete-source" data-source="${esc(source)}" data-code="${esc(detail.code)}">${materialIcon('delete', 'btn-icon')}删除本源数据</button>`}
        </div>
      </div>

      <div class="detail-grid">
        <div class="detail-left">
          <article class="card fund-head">
            <div class="fund-head-main">
              <div class="fund-title-row">
                ${sourcePill(source, label)}
                ${statusPill(freshness)}
                ${stats.start ? `<span class="muted-inline">${esc(stats.start)} ~ ${esc(stats.end)}</span>` : ''}
              </div>
              <div class="fund-sub">
                <span>${esc(info.fund_type || '—')}</span><span class="sep">/</span>
                <span>${esc(info.company || '—')}</span>
                ${info.manager ? `<span class="sep">/</span><span>经理 ${esc(info.manager)}</span>` : ''}
                ${info.full_name ? `<span class="sep">/</span><span>${esc(info.full_name)}</span>` : ''}
              </div>
              <div class="info-grid compact">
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
            ${latestCard('latest-inline')}
          </article>

          <article class="card panel chart-panel">
            <div class="panel-head">
              <div class="panel-title-row">${panelIcon('ssid_chart')}<span class="panel-title">净值走势</span></div>
              <div class="panel-actions chart-tools">
                <div class="seg">${rangeButtons}</div>
                <div class="seg">${modeButtons}</div>
                <a class="btn btn-sm" href="${API.exportCsv(source, detail.code)}" download>${materialIcon('download', 'btn-icon')}导出 CSV</a>
              </div>
            </div>
            <div class="chart-meta">
              <span>${state.mode === 'acc' ? '累计净值 (元)' : '单位净值 (元)'}</span>
              <span class="chart-meta-right">
                ${showCost ? `<span class="cost-legend"><i></i>持仓成本 <b>${num(costNav, 4)}</b>${costOutOfRange ? '<span class="cost-out">区间外</span>' : ''}</span>` : ''}
                <span>区间最高 <b>${num(chartMax, 4)}</b></span>
              </span>
            </div>
            <div id="nav-chart" class="chart"></div>
          </article>

          <article class="card panel">
            <div class="panel-head">
              <div class="panel-title-row">${panelIcon('table_rows')}<span class="panel-title">净值明细</span></div>
              <span class="panel-sub" id="table-sub"></span>
            </div>
            <div class="table-wrap">
              <table class="data-table nav-table">
                <thead><tr><th>日期</th><th class="num">单位净值</th><th class="num">累计净值</th><th class="num">日增长率</th></tr></thead>
                <tbody id="nav-table-body"></tbody>
              </table>
            </div>
            <div class="pagination" id="pagination"></div>
          </article>
        </div>

        <aside class="detail-right">
          ${latestCard('latest-rail')}
          ${holdingSectionHtml(state.fundHolding, detail, source)}
        </aside>
      </div>`;

    drawNavChart();
    paintTable();
    bindPortfolioEvents();
  }

  function loginFormHtml(title, sub, options = {}) {
    const heading = title || '登录后查看持仓';
    const subcopy = sub || 'GitHub Pages 使用 Supabase 账号登录';
    return `<article class="auth-card" id="login-card">
      <div class="auth-head">
        <span class="auth-icon"><span class="material-symbols-outlined" aria-hidden="true">lock</span></span>
        <h2>${esc(heading)}</h2>
        <p>${esc(subcopy)}</p>
      </div>
      <form id="login-form" class="auth-form">
        <div class="auth-field">
          <label for="login-email">邮箱</label>
          <input id="login-email" class="input" type="email" autocomplete="username" placeholder="name@example.com" spellcheck="false">
        </div>
        <div class="auth-field">
          <label for="login-password">密码</label>
          <div class="auth-password">
            <input id="login-password" class="input" type="password" autocomplete="current-password" placeholder="输入登录密码">
            <button type="button" class="auth-reveal" data-action="toggle-password" aria-label="显示或隐藏密码">
              <span class="material-symbols-outlined" aria-hidden="true">visibility</span>
            </button>
          </div>
        </div>
        <div id="login-error" class="auth-error" role="alert" hidden></div>
        <button class="btn primary auth-submit" type="submit">登录</button>
      </form>
      ${options.footer === false ? '' : '<footer class="auth-foot">账号由管理员创建；忘记密码请联系管理员重置。公开行情与净值走势无需登录即可浏览。</footer>'}
    </article>`;
  }

  function unconfiguredCardHtml() {
    return `<article class="auth-card" id="unconfigured-card">
      <div class="auth-head">
        <span class="auth-icon warn"><span class="material-symbols-outlined" aria-hidden="true">cloud_off</span></span>
        <h2>持仓功能尚未配置</h2>
        <p>当前静态站点缺少 <code>SUPABASE_URL</code> / <code>SUPABASE_ANON_KEY</code> 配置，无法连接云端持仓。公开行情与基金净值数据不受影响。</p>
      </div>
      <a class="btn primary auth-cta" href="#/home">浏览公开行情<span class="material-symbols-outlined" aria-hidden="true">arrow_forward</span></a>
    </article>`;
  }

  function holdingSectionHtml(holding, detail, source) {
    if (!holding) {
      return `<div class="card panel"><div class="empty"><h3>持仓加载中</h3></div></div>`;
    }
    if (holding.needsLogin) {
      return loginFormHtml('登录查看该基金持仓', '静态站点使用 Supabase 账号');
    }
    if (holding.cloudMissing) {
      return `<div class="card panel"><div class="empty"><h3>持仓功能尚未配置</h3><p>GitHub Pages 构建时未提供 SUPABASE_URL / SUPABASE_ANON_KEY。</p></div></div>`;
    }
    if (!holding.held) {
      return portfolioEmptyHoldingHtml(detail, source);
    }

    const data = holding.detail;
    const h = data.holdings || {};
    const sourceMeta =
      state.overview && state.overview.sources
        ? state.overview.sources.find((item) => item.name === data.source)
        : null;
    const sourceLabel = sourceMeta ? sourceMeta.label : data.source || '—';
    const noNav = !h.latest_nav;
    const costGap = (Number(h.invested) || 0) - (Number(h.redeemed) || 0) - (Number(h.market_value) || 0);
    const nowLocal = window.FundCalc
      ? window.FundCalc.formatTradeTime(new Date()).slice(0, 16).replace(' ', 'T')
      : new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);

    const rows = (data.transactions || [])
      .map(
        (tx) => `<div class="tx-row" data-tx-id="${esc(tx.id)}">
          <div class="tx-main">
            <span class="pill type-${tx.type}">${tx.type === 'buy' ? '买入' : '卖出'}</span>
            <b class="tx-amount">${money(tx.amount)}</b>
            <span class="tx-time">${esc(tx.trade_time)}</span>
          </div>
          <div class="tx-sub">
            <span>确认净值 ${tx.nav ? num(tx.nav, 4) : '—'}${tx.nav_date ? ` (${esc(tx.nav_date)})` : ''} · ${tx.shares ? `${money(Math.abs(tx.shares))} 份` : '份额 —'}</span>
            <span class="tx-actions">
              <button class="link-btn" data-action="portfolio-tx-edit" data-id="${esc(tx.id)}">编辑</button>
              <button class="link-btn danger-text" data-action="portfolio-tx-delete" data-id="${esc(tx.id)}">删除</button>
            </span>
          </div>
        </div>`
      )
      .join('');

    return `
      <article class="card asset-card">
        <div class="asset-head">
          <div>
            <h2>${esc(displayName(data.name))}</h2>
            <div class="asset-sub"><span class="mono">${esc(data.code)}</span><span>·</span><span>${esc(sourceLabel)}</span></div>
          </div>
          <span class="badge-hold">持有中</span>
        </div>

        <div class="asset-amount">
          <div class="asset-label">持仓金额 (元)</div>
          <div class="asset-value">¥${money(h.market_value)}</div>
        </div>

        <div class="asset-metrics">
          <div class="metric"><span>当日收益</span><b class="${signClass(h.today_profit)}">${signedMoney(h.today_profit)}</b></div>
          <div class="metric"><span>持仓收益</span><b class="${signClass(h.profit)}">${signedMoney(h.profit)}</b></div>
          <div class="metric"><span>收益率</span><b class="${signClass(h.profit_pct)}">${signed(h.profit_pct)}</b></div>
        </div>

        <div class="asset-info">
          <div><span>持仓成本价</span><b>${num(h.avg_cost, 4)}</b></div>
          <div><span>持仓份额</span><b>${money(h.shares)}</b></div>
          <div><span>最新净值</span><b>${num(h.latest_nav, 4)}</b></div>
          <div><span>持有天数</span><b>${int(h.holding_days)} 天</b></div>
          <div><span>累计买入</span><b>${yuan(h.invested)}</b></div>
          <div><span>累计卖出</span><b>${yuan(h.redeemed)}</b></div>
          <div><span>净投入</span><b>${yuan((Number(h.invested) || 0) - (Number(h.redeemed) || 0))}</b></div>
          <div><span>成本差额</span><b>${yuan(costGap)}</b></div>
        </div>

        <div class="note-line compact">
          最新净值 ${num(h.latest_nav, 4)}（${esc(h.latest_date || '—')}）
          · 已实现 ${signedYuan(h.realized)}
          · 成本按移动加权平均计算，未计手续费
        </div>

        <div class="asset-actions">
          <button class="btn danger" data-action="portfolio-clear">${materialIcon('delete_sweep', 'btn-icon')}清空该基金</button>
        </div>
      </article>

      ${noNav ? `<div class="error-box" style="margin-bottom:14px">该基金还没有净值数据，暂时无法完整计算持仓。</div>` : ''}

      <article class="card panel" id="manual-card">
        <div class="panel-head">
          <div class="panel-title-row">${panelIcon('edit_note')}<span class="panel-title">手动添加交易</span></div>
        </div>
        <div class="panel-body">${tradeFormHtml(nowLocal)}</div>
      </article>

      <article class="card panel" id="tx-card">
        <div class="panel-head">
          <div class="panel-title-row">${panelIcon('receipt_long')}<span class="panel-title">交易记录</span></div>
          <span class="panel-sub">${(data.transactions || []).length} 笔</span>
        </div>
        <div class="tx-list">
          ${rows || '<div class="rail-empty">没有交易记录</div>'}
        </div>
      </article>`;
  }

  function tradeFormHtml(nowLocal) {
    return `<form class="tx-form" id="tx-form">
      <div class="tx-type-toggle" role="group" aria-label="交易类型">
        <button type="button" class="active" data-action="tx-type" data-type="buy">买入</button>
        <button type="button" data-action="tx-type" data-type="sell">卖出</button>
      </div>
      <input type="hidden" id="tx-type" value="buy">
      <label class="tx-field"><span>金额 (元)</span>
        <input id="tx-amount" class="input" type="number" min="0" step="0.01" placeholder="例如 5000.00">
      </label>
      <label class="tx-field"><span>交易时间</span>
        <input id="tx-time" class="input" type="datetime-local" value="${esc(nowLocal)}">
      </label>
      <button class="btn primary tx-submit" type="submit">添加</button>
    </form>`;
  }

  function portfolioEmptyHoldingHtml(detail, source) {
    const nowLocal = window.FundCalc
      ? window.FundCalc.formatTradeTime(new Date()).slice(0, 16).replace(' ', 'T')
      : new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
    return `<article class="card asset-card empty-holding">
      <div class="asset-head">
        <div>
          <h2>${esc(displayName(detail.info && detail.info.name))}</h2>
          <div class="asset-sub"><span class="mono">${esc(detail.code)}</span><span>·</span><span>尚未持仓</span></div>
        </div>
      </div>
      <div class="empty" style="padding:24px">
        <p>还没有这只基金的交易记录。点击页面右上角「手动录入」添加第一笔交易。</p>
      </div>
    </article>
    <article class="card panel" id="manual-card">
      <div class="panel-head">
        <div class="panel-title-row">${panelIcon('edit_note')}<span class="panel-title">手动添加交易</span></div>
      </div>
      <div class="panel-body">${tradeFormHtml(nowLocal)}</div>
    </article>`;
  }

  function holdingCostNav() {
    const holding = state.fundHolding;
    if (!holding || !holding.held) return 0;
    const holdings = (holding.detail && holding.detail.holdings) || {};
    const cost = Number(holdings.avg_cost);
    return Number.isFinite(cost) && cost > 0 ? cost : 0;
  }

  function drawNavChart() {
    const container = document.getElementById('nav-chart');
    if (!container) return;
    if (!window.echarts) {
      container.innerHTML = '<div class="empty"><h3>图表库未加载</h3><p>数据表格仍可正常查看。</p></div>';
      return;
    }
    const tokens = chartTokens();
    const rows = sliceRange(state.fund.rows, state.range);
    const dates = rows.map((row) => row[0]);
    const nav = rows.map((row) => (row[1] === null ? null : Number(row[1])));
    const acc = rows.map((row) => (row[2] === null ? null : Number(row[2])));
    const accDiffers = rows.some(
      (row) => row[1] !== null && row[2] !== null && Number(row[1]) !== Number(row[2])
    );
    const useAcc = state.mode === 'acc' && accDiffers;
    const color = tokens.accent;
    const costNav = holdingCostNav();
    const showCost = costNav > 0 && !useAcc;

    const chart = initChart(container);
    chart.setOption({
      animationDuration: CHART_ANIMATION,
      grid: { left: 12, right: 16, top: 18, bottom: 34, containLabel: true },
      tooltip: {
        ...tooltipBase(tokens),
        trigger: 'axis',
        confine: true,
        axisPointer: { type: 'line', lineStyle: { color: tokens.lineStrong, width: 1 } },
        formatter: (params) => {
          if (!params || !params.length) return '';
          const row = rows[params[0].dataIndex];
          if (!row) return '';
          const [date, navValue, accValue, pct] = row;
          const line = (label, value, tone) => `<div class="chart-tip-row"><span>${label}</span><b class="${tone || ''}">${value}</b></div>`;
          const lines = [`<div class="chart-tip-date">${esc(date)}</div>`];
          lines.push(line('单位净值', navValue === null || navValue === undefined ? '—' : num(navValue)));
          if (accDiffers) {
            lines.push(line('累计净值', accValue === null || accValue === undefined ? '—' : num(accValue)));
          }
          lines.push(
            line(
              '日涨跌幅',
              pct === null || pct === undefined || pct === '' ? '—' : signed(pct),
              signClass(pct)
            )
          );
          if (showCost && navValue !== null && navValue !== undefined) {
            const diff = (Number(navValue) / costNav - 1) * 100;
            lines.push(line('较持仓成本', signed(diff), signClass(diff)));
          }
          return lines.join('');
        },
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: tokens.line } },
        axisTick: { show: false },
        axisLabel: axisLabelConfig(dates),
      },
      yAxis: [
        {
          type: 'value',
          scale: true,
          position: 'left',
          splitNumber: 4,
          axisLabel: { color: tokens.muted, fontSize: 10 },
          splitLine: { lineStyle: { color: tokens.line, type: 'dashed' } },
          axisLine: { show: false },
          axisTick: { show: false },
        },
      ],
      series: [
        {
          ...(useAcc ? lineSeries('累计净值', acc, color, true) : lineSeries('单位净值', nav, color, true)),
          ...(showCost
            ? {
              markLine: {
                symbol: 'none',
                silent: true,
                animation: false,
                lineStyle: { color: tokens.warning, type: [5, 4], width: 1.2 },
                label: {
                  position: 'insideEndTop',
                  distance: 4,
                  formatter: `持仓成本 ${num(costNav, 4)}`,
                  color: tokens.warning,
                  fontSize: 10,
                  backgroundColor: tokens.panel,
                  borderColor: tokens.line,
                  borderWidth: 1,
                  padding: [3, 6],
                  borderRadius: tokens.radiusCompact,
                },
                data: [{ yAxis: costNav }],
              },
            }
            : {}),
        },
      ],
    });
  }

  function lineSeries(name, data, color, area) {
    return {
      name,
      type: 'line',
      data,
      smooth: 0.25,
      smoothMonotone: 'x',
      showSymbol: false,
      symbol: 'circle',
      symbolSize: 5,
      connectNulls: false,
      lineStyle: { width: 1.8, color },
      itemStyle: { color, borderColor: '#ffffff', borderWidth: 2 },
      emphasis: { focus: 'series', scale: 1.4 },
      areaStyle: area
        ? {
          color: areaGradient(color, 0.13),
          opacity: 1,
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

    if (sub) sub.textContent = `${RANGE_LABELS[state.range] || state.range} · 共 ${int(rows.length)} 条`;

    pagination.innerHTML = `
      <span>第 ${state.page} / ${totalPages} 页 · 共 ${int(rows.length)} 条</span>
      <span class="pages">
        <button data-page="first" ${state.page <= 1 ? 'disabled' : ''}>首页</button>
        <button data-page="prev" ${state.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="next" ${state.page >= totalPages ? 'disabled' : ''}>下一页</button>
        <button data-page="last" ${state.page >= totalPages ? 'disabled' : ''}>末页</button>
      </span>`;
  }

  /* ---------------------------------------------------------- portfolio */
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
  }

  async function renderImportPage(source, code) {
    const root = view();
    root.classList.add('view-import');
    state.importSource = source || '';
    state.importCode = code || '';
    root.innerHTML = '<div class="loading">加载中…</div>';
    const hasFund = Boolean(source && code);
    let payload = null;
    if (hasFund) {
      try {
        payload = await loadFund(source, code);
      } catch (_) {
        payload = null;
      }
    }
    const name = payload
      ? displayName(payload.detail.info && payload.detail.info.name)
      : code;
    const back = hasFund
      ? `<a class="back-link" href="#/fund/${encodeURIComponent(source)}/${encodeURIComponent(code)}">${materialIcon('arrow_back', 'btn-icon')}返回基金详情</a>`
      : `<a class="back-link" href="#/home">${materialIcon('arrow_back', 'btn-icon')}返回首页</a>`;
    const head = `<div class="page-head detail-page-head">
      <div>
        ${back}
        <h1 class="page-title">导入交易记录</h1>
        <p class="page-sub">${STATIC_MODE ? '选择基金后编辑 CSV 交易表格，确认后写入云端持仓' : '上传支付宝截图自动识别基金，或选择基金后直接编辑 CSV 交易表格'}</p>
      </div>
    </div>`;
    let body;
    if (STATIC_MODE && !CLOUD_READY) {
      body = unconfiguredCardHtml();
    } else if (STATIC_MODE && !state.cloudUser) {
      body = loginFormHtml('登录后导入交易记录', 'GitHub Pages 使用 Supabase 账号，登录后可导入 CSV');
    } else if (state.importBusy) {
      body = `<article class="card import-loading">
        <span class="import-icon info"><span class="material-symbols-outlined" aria-hidden="true">document_scanner</span></span>
        <h2>正在识别截图</h2>
        <p>约需 30–60 秒，请勿关闭页面。正在解析交易类型、金额、时间与基金名称…</p>
        <div class="ocr-loading" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span>
          <span>OCR 引擎解析中…</span>
        </div>
      </article>`;
    } else if (state.importResult) {
      body = importResultPageHtml(state.importResult, name);
    } else {
      const fundOptions = knownImportFunds()
        .map(
          (fund) =>
            `<option value="${esc(fund.code)}" ${fund.code === code ? 'selected' : ''}>${esc(fund.code)} · ${esc(fund.name)}</option>`
        )
        .join('');
      const scopeNote = hasFund
        ? `<p class="import-note">当前基金：${esc(code)} · ${esc(name)}${STATIC_MODE ? '；导入后写入云端持仓。' : '；识别结果会优先关联这只基金。'}</p>`
        : '';
      const screenshotCard = STATIC_MODE
        ? ''
        : `<article class="card import-empty">
          <span class="import-icon info"><span class="material-symbols-outlined" aria-hidden="true">screenshot_monitor</span></span>
          <h2>支付宝截图识别</h2>
          <p>上传支付宝基金交易记录截图（PNG / JPG），自动识别关联基金和交易明细，核对后入库。</p>
          <button class="btn primary" data-action="import-pick">${materialIcon('upload_file', 'btn-icon')}选择截图</button>
          <input type="file" id="import-file" accept="image/*" hidden>
          ${scopeNote}
          <p class="import-note">导入依赖可选 OCR 组件；若未安装可改用 CSV 或手动录入。</p>
        </article>`;
      body = `<div class="import-grid import-options${STATIC_MODE ? ' import-single' : ''}">
        ${screenshotCard}
        <article class="card import-empty" id="import-csv-card">
          <span class="import-icon info"><span class="material-symbols-outlined" aria-hidden="true">table_rows</span></span>
          <h2>编辑 CSV 交易明细</h2>
          <p>先选择要关联的基金，再进入表格直接填写交易；也可以上传已有 CSV 自动填充。</p>
          <div class="import-fund-pick">
            <label class="tx-field"><span>关联基金</span>
              <select class="select" id="import-csv-fund">
                <option value="">选择基金…</option>
                ${fundOptions}
              </select>
            </label>
            <label class="tx-field"><span>或输入基金代码</span>
              <input class="input" id="import-csv-code" maxlength="6" inputmode="numeric" placeholder="6 位基金代码" value="${esc(code || '')}" autocomplete="off">
            </label>
          </div>
          <div class="import-empty-actions">
            <button class="btn primary" data-action="import-csv-start">${materialIcon('edit_note', 'btn-icon')}下一步：编辑交易表格</button>
            <button class="btn" data-action="import-csv-template">${materialIcon('download', 'btn-icon')}下载模板</button>
          </div>
          ${STATIC_MODE ? '<p class="import-note">云端版只支持 CSV 导入；截图识别请使用本地版。</p>' : ''}
          <p class="import-note">基金池和持仓里的基金会出现在下拉列表；其他基金直接输入 6 位代码即可。</p>
        </article>
      </div>`;
    }
    root.innerHTML = `${head}${body}`;
    bindImportPage();
    animateViewIn(root);
  }

  /* ------------------------------------------------------- csv editor page */
  const CSV_BLANK_ROWS = 4;

  function blankCsvRow() {
    return { time: '', type: 'buy', amount: '' };
  }

  function blankCsvRows(count = CSV_BLANK_ROWS) {
    return Array.from({ length: count }, blankCsvRow);
  }

  function startCsvImport() {
    const select = document.getElementById('import-csv-fund');
    const input = document.getElementById('import-csv-code');
    const code = ((input && input.value) || (select && select.value) || '').trim();
    if (!/^\d{6}$/.test(code)) {
      toast('请选择基金或输入 6 位基金代码', 'error');
      return;
    }
    const fund = knownImportFunds().find((item) => item.code === code);
    const source = (fund && fund.source) || resolveActiveSource();
    if (!source) {
      toast('没有可用的数据源', 'error');
      return;
    }
    state.csvRows = blankCsvRows();
    state.csvSource = source;
    state.csvCode = code;
    state.csvFundName = (fund && fund.name) || code;
    state.importFileName = '';
    location.hash = `#/import/csv/${encodeURIComponent(source)}/${encodeURIComponent(code)}`;
  }

  async function renderCsvEditor(source, code) {
    if (STATIC_MODE && (!CLOUD_READY || !state.cloudUser)) {
      location.hash = '#/import';
      return;
    }
    const fresh = state.csvSource !== source || state.csvCode !== code;
    state.importSource = source;
    state.importCode = code;
    state.csvSource = source;
    state.csvCode = code;
    if (fresh || !Array.isArray(state.csvRows) || !state.csvRows.length) {
      state.csvRows = blankCsvRows();
      state.importFileName = '';
    }
    if (fresh || !state.csvFundName || state.csvFundName === code) {
      const known = knownImportFunds().find((item) => item.code === code);
      let name = known ? known.name : '';
      if (!name) {
        try {
          const payload = await loadFund(source, code);
          name = displayName(payload.detail.info && payload.detail.info.name);
        } catch (_) {
          name = '';
        }
      }
      state.csvFundName = name || code;
    }
    paintCsvEditor();
    animateViewIn(view());
  }

  const CSV_FIELDS = ['time', 'type', 'amount'];

  function csvEditorRowsHtml() {
    return state.csvRows
      .map((row, index) => {
        const type = row.type === 'sell' ? 'sell' : 'buy';
        return `<tr data-csv-row="${index}">
          <th class="csv-rownum" scope="row">${index + 1}</th>
          <td><input class="csv-cell" data-csv-field="time" value="${esc(row.time)}" placeholder="2026-01-05 14:30" autocomplete="off" aria-label="第 ${index + 1} 行交易时间"></td>
          <td><select class="csv-cell csv-type" data-csv-field="type" aria-label="第 ${index + 1} 行交易类型">
            <option value="buy" ${type === 'buy' ? 'selected' : ''}>买入</option>
            <option value="sell" ${type === 'sell' ? 'selected' : ''}>卖出</option>
          </select></td>
          <td class="num"><input class="csv-cell csv-amount" data-csv-field="amount" inputmode="decimal" value="${esc(row.amount)}" placeholder="0.00" autocomplete="off" aria-label="第 ${index + 1} 行金额"></td>
          <td class="csv-row-action"><div class="csv-row-action-inner"><button class="csv-row-del" type="button" tabindex="-1" data-action="csv-remove-row" data-index="${index}" title="删除第 ${index + 1} 行" aria-label="删除第 ${index + 1} 行"><svg class="csv-row-x" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button></div></td>
        </tr>`;
      })
      .join('');
  }

  function paintCsvEditor() {
    const root = view();
    root.classList.add('view-import');
    const name = state.csvFundName || state.csvCode;
    const count = state.csvRows.length;
    root.innerHTML = `<div class="page-head detail-page-head">
      <div>
        <a class="back-link" href="#/import">${materialIcon('arrow_back', 'btn-icon')}返回导入方式</a>
        <h1 class="page-title">编辑交易表格</h1>
        <p class="page-sub">关联基金：${esc(state.csvCode)}${name && name !== state.csvCode ? ` · ${esc(name)}` : ''}；直接填写交易，确认后写入记录</p>
      </div>
    </div>
    <article class="card csv-editor">
      <div class="panel-head">
        <span class="panel-title">交易明细表格</span>
        <span class="panel-sub">${state.importFileName ? `已从 ${esc(state.importFileName)} 填充` : '可直接编辑，支持从 Excel 粘贴多行'}</span>
        <span class="panel-actions">
          <input type="file" id="import-csv-file" accept=".csv,text/csv" hidden>
          <button class="btn" data-action="import-csv-template">${materialIcon('download', 'btn-icon')}下载模板</button>
          <button class="btn" data-action="import-csv-pick">${materialIcon('upload_file', 'btn-icon')}上传 CSV 填充</button>
          <button class="btn" data-action="csv-add-row">${materialIcon('add', 'btn-icon')}添加一行</button>
        </span>
      </div>
      <div class="csv-grid-wrap">
        <table class="csv-grid">
          <colgroup>
            <col class="csv-col-index"><col><col class="csv-col-type"><col class="csv-col-amount"><col class="csv-col-action">
          </colgroup>
          <thead><tr>
            <th class="csv-corner"></th>
            <th>交易时间</th>
            <th>类型</th>
            <th class="num">金额（元）</th>
            <th></th>
          </tr></thead>
          <tbody>${csvEditorRowsHtml()}</tbody>
        </table>
      </div>
      <footer class="import-foot">
        <span>共 ${int(count)} 行；时间支持「2026-01-05」或「2026-01-05 14:30:00」，Enter 下一行、Tab 下一列，可直接粘贴 Excel 多行</span>
        <span class="import-foot-actions">
          <button class="btn" data-action="import-csv-cancel">取消</button>
          <button class="btn primary" data-action="import-csv-confirm">确认导入</button>
        </span>
      </footer>
    </article>`;
    bindCsvEditor();
  }

  function ensureCsvRows(count) {
    while (state.csvRows.length < count) state.csvRows.push(blankCsvRow());
  }

  function moveCsvSelection(index, field, create) {
    if (index < 0) return;
    if (index >= state.csvRows.length) {
      if (!create) return;
      ensureCsvRows(index + 1);
      paintCsvEditor();
    }
    focusCsvCell(index, field);
  }

  function handleCsvPaste(event, rowIndex, field) {
    const clipboard = event.clipboardData || window.clipboardData;
    const text = clipboard && clipboard.getData('text');
    if (!text || (!text.includes('\t') && !text.includes('\n') && !text.includes(','))) {
      return;
    }
    event.preventDefault();
    const delimiter = text.includes('\t') ? '\t' : detectCsvDelimiter(text);
    const blocks = parseCsvRows(text.replace(/\r/g, ''), delimiter);
    if (!blocks.length) return;
    // 从 Excel 复制时通常带表头，识别到后跳过。
    if (blocks.length > 1 && Object.keys(csvHeaderMap(blocks[0])).length >= 2) {
      blocks.shift();
    }
    if (!blocks.length) return;
    const startColumn = Math.max(0, CSV_FIELDS.indexOf(field));
    ensureCsvRows(rowIndex + blocks.length);
    blocks.forEach((cells, offset) => {
      const row = state.csvRows[rowIndex + offset];
      if (!row) return;
      cells.forEach((cell, column) => {
        const key = CSV_FIELDS[startColumn + column];
        if (!key) return;
        const value = String(cell === null || cell === undefined ? '' : cell).trim();
        if (key === 'type') {
          row.type = parseCsvType(value) || row.type || 'buy';
        } else {
          row[key] = value;
        }
      });
    });
    const lastRow = Math.min(rowIndex + blocks.length - 1, state.csvRows.length - 1);
    paintCsvEditor();
    focusCsvCell(lastRow, field);
  }

  function bindCsvEditor() {
    document.querySelectorAll('[data-csv-row]').forEach((row) => {
      const index = Number(row.dataset.csvRow);
      row.querySelectorAll('[data-csv-field]').forEach((field) => {
        const key = field.dataset.csvField;
        const sync = () => {
          if (!state.csvRows[index]) return;
          state.csvRows[index][key] = field.value;
        };
        field.addEventListener('input', sync);
        field.addEventListener('change', sync);
        field.addEventListener('paste', (event) => handleCsvPaste(event, index, key));
        field.addEventListener('keydown', (event) => {
          if (field.tagName === 'SELECT') return;
          if (event.key === 'Enter') {
            event.preventDefault();
            moveCsvSelection(index + 1, key, true);
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            moveCsvSelection(index + 1, key, false);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            moveCsvSelection(index - 1, key, false);
          }
        });
      });
    });
    const input = document.getElementById('import-csv-file');
    if (input) {
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (file) fillCsvEditor(file);
        input.value = '';
      });
    }
  }

  function downloadImportTemplate() {
    const input = document.getElementById('import-csv-code');
    const value = ((input && input.value) || state.csvCode || state.importCode || '').trim();
    const code = /^\d{6}$/.test(value) ? value : '';
    const lines = [
      '交易时间,类型,金额,状态,基金代码',
      `2026-01-05 14:30:00,买入,1000.00,,${code}`,
      `2026-02-10 10:00:00,卖出,500.00,,${code}`,
    ];
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}\r\n`], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = code ? `基金交易导入模板_${code}.csv` : '基金交易导入模板.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('模板已下载，填写后可直接上传', 'success');
  }

  async function fillCsvEditor(file) {
    if (!file) return;
    if (!/\.(csv|txt)$/i.test(file.name)) {
      toast('请选择 .csv 文件', 'error');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast('CSV 文件不能超过 5MB', 'error');
      return;
    }
    try {
      const text = await readCsvText(file);
      const parsed = parseCsvTransactions(text);
      state.csvRows = parsed.records.map((record) => ({
        time: record.trade_time,
        type: record.type === 'sell' ? 'sell' : 'buy',
        amount: String(record.amount),
      }));
      state.importFileName = file.name;
      const foreign = (parsed.codes || []).filter((code) => code !== state.csvCode);
      if (foreign.length) {
        toast(`CSV 里的基金代码是 ${foreign.join('、')}，将按当前选择的 ${state.csvCode} 导入`, 'error');
      } else {
        toast(
          `已填充 ${parsed.records.length} 条交易${parsed.warnings.length ? `，跳过 ${parsed.warnings.length} 行` : ''}`,
          'success'
        );
      }
      paintCsvEditor();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function focusCsvCell(index, field) {
    const cell = document.querySelector(
      `[data-csv-row="${index}"] [data-csv-field="${field}"]`
    );
    if (!cell) return;
    cell.focus();
    if (typeof cell.select === 'function') cell.select();
  }

  async function confirmCsvEditor() {
    const code = state.csvCode;
    if (!/^\d{6}$/.test(code || '')) {
      toast('关联基金代码无效', 'error');
      return;
    }
    const rows = Array.isArray(state.csvRows) ? state.csvRows : [];
    const transactions = [];
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      const timeText = String(row.time || '').trim();
      const amountText = String(row.amount || '').trim();
      if (!timeText && !amountText) continue;
      const tradeTime = normalizeCsvTime(timeText);
      if (!tradeTime) {
        toast(`第 ${index + 1} 行交易时间无法识别`, 'error');
        focusCsvCell(index, 'time');
        return;
      }
      const amount = parseCsvAmount(amountText);
      if (!(amount > 0)) {
        toast(`第 ${index + 1} 行金额无效`, 'error');
        focusCsvCell(index, 'amount');
        return;
      }
      transactions.push({
        type: row.type === 'sell' ? 'sell' : 'buy',
        amount,
        trade_time: tradeTime,
        status: 'ok',
        source: 'csv',
      });
    }
    if (!transactions.length) {
      toast('请至少填写一条交易', 'error');
      return;
    }
    await submitPortfolioImport(code, transactions);
  }

  async function submitPortfolioImport(code, transactions) {
    try {
      let result;
      if (STATIC_MODE) {
        if (!CLOUD_READY) throw new Error('当前站点未配置 Supabase，无法导入云端持仓');
        const session = await window.FundCloud.getSession();
        if (!session || !session.user) throw new Error('请先登录云端账号');
        result = await window.FundCloud.addTransactions(code, transactions);
      } else {
        result = await request(API.portfolioTransactions, {
          method: 'POST',
          body: JSON.stringify({ code, transactions }),
        });
      }
      toast(
        `已导入 ${result.saved} 条${result.skipped ? `，跳过重复 ${result.skipped} 条` : ''}`,
        'success'
      );
      state.importResult = null;
      state.importFileName = '';
      state.csvRows = [];
      state.csvSource = '';
      state.csvCode = '';
      state.csvFundName = '';
      state.portfolioCode = code;
      // 交易写入后持仓已变化：先失效组合缓存，回到详情页时重新计算持仓。
      state.portfolio = null;
      state.homeTrend = null;
      const backToFund = `#/fund/${encodeURIComponent(state.importSource || (state.fund && state.fund.source) || 'eastmoney')}/${encodeURIComponent(code)}`;
      if (currentRoute().name === 'import') {
        location.hash = backToFund;
      } else {
        await reloadFundView();
      }
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function importResultPageHtml(result, fundName) {
    const isCsv = result.origin === 'csv';
    const best = (result.candidates && result.candidates[0] && result.candidates[0].code) || '';
    const options = (result.candidates || [])
      .map((item, index) => {
        const tag = item.current ? '（当前基金）' : !isCsv && index === 0 ? '（高匹配）' : '';
        return `<option value="${esc(item.code)}" ${index === 0 ? 'selected' : ''}>${esc(item.code)} · ${esc(item.name)}${tag}</option>`;
      })
      .join('');
    const valid = result.records.length;
    const warnings = (result.warnings || []).filter(Boolean);
    const warningText = warnings.length
      ? `跳过 ${warnings.length} 行：${warnings.slice(0, 3).map((item) => esc(item)).join('；')}${warnings.length > 3 ? '…' : ''}`
      : '';
    const previewRows = result.records
      .map((record) => {
        const label = { buy: '买入', sell: '卖出', convert: '转换' }[record.type] || record.type;
        const value =
          record.type === 'convert'
            ? `${money(record.shares)} 份`
            : `${money(record.amount)}元`;
        return `<div class="preview-row">
          <span>${label} · ${esc(record.trade_time)}</span>
          <span class="mono">${value}</span>
        </div>`;
      })
      .join('');
    const ignoredRow = result.ignored
      ? `<div class="preview-row muted"><span>交易关闭 · 已忽略</span><span>${int(result.ignored)} 笔</span></div>`
      : '';
    const rows = result.records
      .map((record, index) => {
        const isConvert = record.type === 'convert';
        const typeCell = isConvert
          ? '<span class="pill type-convert">转换</span>'
          : `<span class="pill type-${record.type}">${record.type === 'buy' ? '买入' : '卖出'}</span>`;
        const amountCell = isConvert
          ? `<input class="input import-convert-input" data-convert-amount="${index}" inputmode="decimal" placeholder="转入金额"><span class="convert-hint" data-convert-hint="${index}">转出 ${money(record.shares)} 份</span>`
          : `¥${money(record.amount)}`;
        return `<tr>
          <td><input type="checkbox" data-import-index="${index}" checked aria-label="选择第 ${index + 1} 条交易"></td>
          <td>${typeCell}</td>
          <td class="num">${amountCell}</td>
          <td class="num">${esc(record.trade_time)}</td>
        </tr>`;
      })
      .join('');
    const hasConvert = result.records.some((record) => record.type === 'convert');
    return `<div class="import-grid">
      <article class="card import-preview">
        <div class="import-head">
          <h2>${isCsv ? '已导入 CSV' : '已上传截图'}</h2>
          <span class="mono">${esc(state.importFileName || (isCsv ? '未命名.csv' : '未命名截图'))}</span>
        </div>
        <div class="preview-box">
          <div class="preview-head"><span>${esc(result.detected_name || fundName)}</span><span>交易记录</span></div>
          ${previewRows}
          ${ignoredRow}
        </div>
        <button class="btn import-reselect" data-action="${isCsv ? 'import-csv-pick' : 'import-pick'}">${materialIcon('upload_file', 'btn-icon')}${isCsv ? '重新选择 CSV' : '重新选择截图'}</button>
        <input type="file" id="${isCsv ? 'import-csv-file' : 'import-file'}" accept="${isCsv ? '.csv,text/csv' : 'image/*'}" hidden>
        <p class="import-note">${isCsv ? '支持 UTF-8 / GBK 编码；金额不含货币符号；时间可只写日期。' : '导入依赖可选 OCR 组件；若未安装可改用 CSV 或手动录入。'}</p>
      </article>

      <article class="card import-result">
        <div class="import-head">
          <div class="panel-title-row">${panelIcon('fact_check')}<span class="panel-title">${isCsv ? '解析结果' : '识别结果'}</span></div>
          <div class="import-badges">
            <span class="badge-flat info">有效交易 ${int(valid)} 笔</span>
            ${result.ignored ? `<span class="badge-flat">已忽略交易关闭 ${int(result.ignored)} 笔</span>` : ''}
            ${warnings.length ? `<span class="badge-flat warn">跳过 ${int(warnings.length)} 行</span>` : ''}
          </div>
          <p class="import-detected">${isCsv ? 'CSV 基金代码' : '识别到的基金名称'}：<b>${isCsv ? esc(result.code || best || '未提供，请在下方填写') : esc(result.detected_name || '未识别到基金名称')}</b></p>
          <div class="import-form">
            <label class="tx-field"><span>基金代码（可手动修改）</span>
              <input id="import-code" class="input" maxlength="6" inputmode="numeric" value="${esc(best)}">
            </label>
            <label class="tx-field"><span>${isCsv ? '已知基金' : '候选基金匹配'}</span>
              <select id="import-candidate" class="select">${options}</select>
            </label>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table import-table">
            <thead><tr>
              <th><input type="checkbox" id="import-select-all" checked aria-label="全选交易"></th>
              <th>类型</th><th class="num">金额（元）</th><th class="num">交易时间</th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        ${warningText ? `<div class="import-warnings">${warningText}</div>` : ''}
        ${hasConvert ? '<div class="import-warnings" id="convert-notes">转换记录只显示转出份额，金额请以交易详情为准。</div>' : ''}
        <footer class="import-foot">
          <span id="import-selected-count">已勾选 ${int(valid)} 笔交易准备入库</span>
          <span class="import-foot-actions">
            <button class="btn" data-action="portfolio-import-cancel">取消</button>
            <button class="btn primary" id="import-confirm-btn" data-action="portfolio-import-confirm">确认导入 (${int(valid)} 笔)</button>
          </span>
        </footer>
      </article>
    </div>`;
  }

  function updateImportSelection() {
    const boxes = [...document.querySelectorAll('[data-import-index]')];
    const checked = boxes.filter((box) => box.checked).length;
    const count = document.getElementById('import-selected-count');
    if (count) count.textContent = `已勾选 ${checked} 笔交易准备入库`;
    const button = document.getElementById('import-confirm-btn');
    if (button) button.textContent = `确认导入 (${checked} 笔)`;
    const all = document.getElementById('import-select-all');
    if (all) all.checked = checked === boxes.length && checked > 0;
  }

  function applyConvertEstimates() {
    const result = state.importResult;
    if (!result) return;
    const notes = document.getElementById('convert-notes');
    if (notes) notes.textContent = '';
    const inputs = [...document.querySelectorAll('[data-convert-amount]')];
    for (const input of inputs) {
      const index = Number(input.dataset.convertAmount);
      const record = result.records[index];
      if (!record || record.type !== 'convert') continue;
      const hint = document.querySelector(`[data-convert-hint="${index}"]`);
      let line = null;
      if (notes) {
        line = document.createElement('div');
        line.className = 'convert-note';
        line.dataset.noteIndex = String(index);
        notes.appendChild(line);
      }
      const fill = (estimate) => {
        const gross = Number(estimate.amount) || 0;
        if (hint) {
          hint.textContent = `转出 ${money(record.shares)} 份`;
        }
        if (!line) return;
        if (estimate.same_company) {
          if (!input.value) input.value = gross.toFixed(2);
          line.textContent = `转换：转出 ${money(record.shares)} 份，同公司普通转换，已按 ${estimate.code} 的 ${estimate.nav_date} 净值 ${num(estimate.nav)} 估算为 ${money(gross)} 元，可修改。`;
          line.title = `${estimate.name}（${estimate.code}）`;
          return;
        }
        line.textContent = `转换：转出 ${money(record.shares)} 份，转出金额约 ${money(gross)} 元（${estimate.code} ${estimate.nav_date} 净值 ${num(estimate.nav)}）。跨公司超级转换会多退少补，请按交易详情里的「转入金额」填写`;
        line.title = `${estimate.name}（${estimate.code}）`;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'link-btn';
        button.textContent = `按转出金额 ${money(gross)} 填入`;
        button.addEventListener('click', () => {
          input.value = gross.toFixed(2);
        });
        line.appendChild(document.createTextNode(' '));
        line.appendChild(button);
      };
      if (record.estimate) {
        fill(record.estimate);
        continue;
      }
      if (record.estimateState === 'loading') continue;
      record.estimateState = 'loading';
      request(API.convertAmount, {
        method: 'POST',
        body: JSON.stringify({
          source_name: record.source_name,
          shares: record.shares,
          trade_time: record.trade_time,
          target_code: (document.getElementById('import-code') || {}).value || '',
        }),
      })
        .then((estimate) => {
          record.estimate = estimate;
          record.estimateState = 'done';
          fill(estimate);
        })
        .catch((error) => {
          record.estimateState = 'failed';
          if (hint) hint.textContent = `转出 ${money(record.shares)} 份`;
          if (line) {
            line.textContent = `转换：转出 ${money(record.shares)} 份，自动估算失败：${error.message}，请按交易详情里的「转入金额」填写。`;
          }
        });
    }
  }

  function bindImportPage() {
    const input = document.getElementById('import-file');
    if (input) {
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (file) {
          state.importFileName = file.name;
          importScreenshot(file);
        }
        input.value = '';
      });
    }
    const csvFund = document.getElementById('import-csv-fund');
    const csvCodeInput = document.getElementById('import-csv-code');
    if (csvFund && csvCodeInput) {
      csvFund.addEventListener('change', () => {
        if (csvFund.value) csvCodeInput.value = csvFund.value;
      });
      csvCodeInput.addEventListener('input', () => {
        const code = csvCodeInput.value.trim();
        const match = knownImportFunds().find((fund) => fund.code === code);
        csvFund.value = match ? code : '';
      });
    }
    const all = document.getElementById('import-select-all');
    if (all) {
      all.addEventListener('change', () => {
        document.querySelectorAll('[data-import-index]').forEach((box) => {
          box.checked = all.checked;
        });
        updateImportSelection();
      });
    }
    document.querySelectorAll('[data-import-index]').forEach((box) => {
      box.addEventListener('change', updateImportSelection);
    });
    const candidate = document.getElementById('import-candidate');
    if (candidate) {
      candidate.addEventListener('change', () => {
        const codeInput = document.getElementById('import-code');
        if (codeInput) codeInput.value = candidate.value;
      });
    }
    updateImportSelection();
    applyConvertEstimates();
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
          <div class="panel-body ocr-loading" role="status" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <span>OCR 引擎解析中…</span>
          </div>
        </div>`;
      return;
    }
    const result = state.importResult;
    if (!result) {
      slot.innerHTML = '';
      return;
    }
    const isCsv = result.origin === 'csv';
    const warnings = (result.warnings || []).filter(Boolean);
    const best = (result.candidates && result.candidates[0] && result.candidates[0].code) || '';
    const options = (result.candidates || [])
      .map((item) => `<option value="${esc(item.code)}">${esc(item.code)} ${esc(item.name)}</option>`)
      .join('');
    const rows = result.records
      .map((record, index) => {
        const isConvert = record.type === 'convert';
        const typeCell = isConvert
          ? '<span class="pill type-convert">转换</span>'
          : `<span class="pill type-${record.type}">${record.type === 'buy' ? '买入' : '卖出'}</span>`;
        const amountCell = isConvert
          ? `<input class="input import-convert-input" data-convert-amount="${index}" inputmode="decimal" placeholder="转入金额"><span class="convert-hint" data-convert-hint="${index}">转出 ${money(record.shares)} 份</span>`
          : money(record.amount);
        return `<tr>
          <td><input type="checkbox" data-import-index="${index}" checked></td>
          <td>${typeCell}</td>
          <td class="num">${amountCell}</td>
          <td class="num">${esc(record.trade_time)}</td>
        </tr>`;
      })
      .join('');
    const hasConvert = result.records.some((record) => record.type === 'convert');
    slot.innerHTML = `
      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">${isCsv ? 'CSV 解析结果' : '识别结果'}</span>
          <span class="panel-sub">${isCsv ? '解析到' : '识别到'} ${result.records.length} 条有效交易${result.ignored ? ` · 已忽略 ${result.ignored} 条交易关闭` : ''}${warnings.length ? ` · 跳过 ${warnings.length} 行` : ''} · ${esc(result.detected_name || (isCsv ? 'CSV 导入' : '未识别到基金名称'))}</span>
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
        ${hasConvert ? '<div class="import-warnings" id="convert-notes">转换记录只显示转出份额，金额请以交易详情为准。</div>' : ''}
        <div class="pagination">
          <span>交易关闭的记录已自动忽略</span>
          <span class="pages">
            <button class="btn" data-action="portfolio-import-cancel">取消</button>
            <button class="btn primary" data-action="portfolio-import-confirm">确认导入</button>
          </span>
        </div>
      </div>`;
    applyConvertEstimates();
  }

  async function importScreenshot(file) {
    if (!file) return;
    state.importBusy = true;
    state.importResult = null;
    const onImportPage = currentRoute().name === 'import';
    if (onImportPage) await renderImportPage(state.importSource, state.importCode);
    else renderImportPanel();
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
      // 当前页面已经知道基金代码，即使名称匹配不上也补进候选，避免还要手动输入。
      const currentCode =
        state.importCode ||
        (currentRoute().name === 'fund' && state.fund && state.fund.detail
          ? state.fund.detail.code
          : '');
      if (payload && currentCode) {
        const known = allFunds().find((fund) => fund.code === currentCode);
        const currentName =
          (known && known.name ? displayName(known.name) : '') ||
          (state.fund && state.fund.detail && state.fund.detail.info
            ? displayName(state.fund.detail.info.name)
            : '') ||
          payload.detected_name ||
          currentCode;
        const candidates = payload.candidates || [];
        if (!candidates.some((item) => item.code === currentCode)) {
          const current = { code: currentCode, name: currentName, current: true };
          // 识别出候选时放在后面，避免覆盖 OCR 匹配到的基金；没有候选时作为兜底。
          payload.candidates = candidates.length ? [...candidates, current] : [current];
        }
      }
      state.importResult = payload;
      toast(`识别到 ${payload.records.length} 条记录`, 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      state.importBusy = false;
      if (onImportPage) await renderImportPage(state.importSource, state.importCode);
      else renderImportPanel();
    }
  }

  /* ------------------------------------------------------------ csv import */
  const CSV_CLOSED_STATUS = new Set([
    '交易关闭', '已关闭', '关闭', '撤销', '已撤销', '失败', '交易失败',
    'cancelled', 'canceled', 'closed', 'failed', 'void',
  ]);
  const normalizeCsvHeader = (value) =>
    String(value || '').trim().toLowerCase().replace(/[\s_\-()（）]/g, '');
  const normalizeCsvAliases = (aliases) => aliases.map(normalizeCsvHeader);
  const CSV_COLUMNS = {
    time: normalizeCsvAliases(['交易时间', '交易日期', '日期', '时间', 'datetime', 'date', 'time', 'trade_time']),
    type: normalizeCsvAliases(['类型', '交易类型', '买卖', '方向', 'type', 'side']),
    amount: normalizeCsvAliases(['金额', '交易金额', '金额（元）', '金额(元)', 'amount', 'money']),
    status: normalizeCsvAliases(['状态', '交易状态', 'status']),
    code: normalizeCsvAliases(['基金代码', '代码', 'code', 'fund_code']),
  };

  function detectCsvDelimiter(text) {
    const line = String(text || '').split(/\r?\n/).find((item) => item.trim()) || '';
    const counts = { ',': 0, ';': 0, '\t': 0 };
    let quoted = false;
    for (const char of line) {
      if (char === '"') quoted = !quoted;
      else if (!quoted && counts[char] !== undefined) counts[char] += 1;
    }
    if (counts['\t'] > counts[','] && counts['\t'] >= counts[';']) return '\t';
    if (counts[';'] > counts[',']) return ';';
    return ',';
  }

  function parseCsvRows(text, delimiter) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (quoted) {
        if (char === '"') {
          if (text[index + 1] === '"') {
            field += '"';
            index += 1;
          } else {
            quoted = false;
          }
        } else {
          field += char;
        }
      } else if (char === '"') {
        quoted = true;
      } else if (char === delimiter) {
        row.push(field);
        field = '';
      } else if (char === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (char !== '\r') {
        field += char;
      }
    }
    if (field !== '' || row.length) {
      row.push(field);
      rows.push(row);
    }
    return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
  }

  function normalizeCsvTime(value) {
    let text = String(value === null || value === undefined ? '' : value).trim();
    if (!text) return null;
    text = text
      .replace(/(\d{2}:\d{2}:\d{2})\.\d+/, '$1')
      .replace(/[年月]/g, '-')
      .replace(/日/g, '')
      .replace(/[./]/g, '-')
      .replace(/[时点]/g, ':')
      .replace(/[分秒]/g, '')
      .replace(/[Tt]/, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?: (\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
    if (!match) return null;
    const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const stamp = new Date(year, month - 1, day);
    if (stamp.getFullYear() !== year || stamp.getMonth() !== month - 1 || stamp.getDate() !== day) {
      return null;
    }
    const date = `${yearText}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (hourText === undefined) return date;
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = Number(secondText || 0);
    if (hour > 23 || minute > 59 || second > 59) return null;
    return `${date} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  }

  function parseCsvAmount(value) {
    const text = String(value === null || value === undefined ? '' : value)
      .replace(/[¥￥$€,\s，]/g, '')
      .replace(/元$/, '');
    const amount = Number(text);
    return Number.isFinite(amount) ? Math.abs(amount) : NaN;
  }

  function parseCsvType(value) {
    const text = String(value === null || value === undefined ? '' : value)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '');
    if (['买入', '买', '申购', '认购', '定投', 'buy', 'b'].includes(text)) return 'buy';
    if (['卖出', '卖', '赎回', 'sell', 's'].includes(text)) return 'sell';
    return null;
  }

  function normalizeCsvCode(value) {
    const digits = String(value === null || value === undefined ? '' : value).replace(/\D/g, '');
    if (digits.length < 4 || digits.length > 6) return '';
    return digits.padStart(6, '0');
  }

  function csvHeaderMap(row) {
    const map = {};
    row.forEach((cell, index) => {
      const key = normalizeCsvHeader(cell);
      for (const [field, aliases] of Object.entries(CSV_COLUMNS)) {
        if (map[field] === undefined && aliases.includes(key)) map[field] = index;
      }
    });
    return map;
  }

  function parseCsvTransactions(text) {
    const rows = parseCsvRows(String(text || '').replace(/^\uFEFF/, ''), detectCsvDelimiter(text));
    if (!rows.length) throw new Error('CSV 文件为空');
    let map = csvHeaderMap(rows[0]);
    let start = 1;
    const missing = ['time', 'type', 'amount'].filter((key) => map[key] === undefined);
    if (missing.length) {
      const first = rows[0];
      const positional =
        normalizeCsvTime(first[0]) && parseCsvType(first[1]) && parseCsvAmount(first[2]) > 0;
      if (!positional) {
        throw new Error('CSV 缺少必要列（交易时间 / 类型 / 金额），请参考模板');
      }
      map = { time: 0, type: 1, amount: 2, status: 3, code: 4 };
      start = 0;
    }

    const records = [];
    const warnings = [];
    const codes = new Set();
    let ignored = 0;
    for (let index = start; index < rows.length; index += 1) {
      const row = rows[index];
      const line = index + 1;
      const time = normalizeCsvTime(row[map.time]);
      if (!time) {
        warnings.push(`第 ${line} 行交易时间无法识别`);
        continue;
      }
      const type = parseCsvType(row[map.type]);
      if (!type) {
        warnings.push(`第 ${line} 行交易类型无法识别`);
        continue;
      }
      const amount = parseCsvAmount(row[map.amount]);
      if (!(amount > 0)) {
        warnings.push(`第 ${line} 行金额无效`);
        continue;
      }
      if (map.status !== undefined && CSV_CLOSED_STATUS.has(String(row[map.status] || '').trim().toLowerCase())) {
        ignored += 1;
        continue;
      }
      if (map.code !== undefined) {
        const code = normalizeCsvCode(row[map.code]);
        if (code) codes.add(code);
      }
      records.push({ type, amount, trade_time: time, status: 'ok', source: 'csv' });
    }

    if (!records.length) {
      throw new Error(warnings[0] ? `没有可导入的交易：${warnings[0]}` : '没有可导入的交易');
    }
    if (records.length > 1000) {
      throw new Error('单次最多导入 1000 条交易，请拆分 CSV 后导入');
    }
    return {
      records,
      warnings,
      ignored,
      code: codes.size === 1 ? [...codes][0] : '',
      codes: [...codes],
    };
  }

  async function readCsvText(file) {
    const buffer = await file.arrayBuffer();
    let text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
    if (text.includes('\uFFFD')) {
      try {
        text = new TextDecoder('gb18030').decode(buffer);
      } catch (_) {
        /* 保留 UTF-8 解码结果 */
      }
    }
    return text.replace(/^\uFEFF/, '');
  }

  async function confirmImport() {
    const input = document.getElementById('import-code');
    const code = (input && input.value ? input.value : '').trim();
    if (!/^\d{6}$/.test(code)) {
      toast('请填写 6 位基金代码', 'error');
      return;
    }
    const checks = [...document.querySelectorAll('[data-import-index]:checked')];
    const picked = checks
      .map((element) => ({
        index: Number(element.dataset.importIndex),
        record: state.importResult.records[Number(element.dataset.importIndex)],
      }))
      .filter((item) => item.record);
    if (!picked.length) {
      toast('至少勾选一条记录', 'error');
      return;
    }
    // 转换记录只有转出份额，需要用户补充转入金额，再按买入写入。
    const missingAmount = [];
    const transactions = [];
    for (const { index, record } of picked) {
      let type = record.type;
      let amount = record.amount;
      if (record.type === 'convert') {
        const field = document.querySelector(`[data-convert-amount="${index}"]`);
        amount = Number(field && field.value);
        if (!Number.isFinite(amount) || amount <= 0) {
          missingAmount.push(index + 1);
          continue;
        }
        type = 'buy';
      }
      transactions.push({
        type,
        amount,
        trade_time: record.trade_time,
        status: record.status,
        source: record.type === 'convert' ? 'convert' : record.source || 'alipay',
      });
    }
    if (missingAmount.length) {
      toast(`转换记录需要填写转入金额（第 ${missingAmount.join('、')} 条）`, 'error');
      return;
    }
    await submitPortfolioImport(code, transactions);
  }

  async function addManualTransaction(event) {
    event.preventDefault();
    const codeInput = document.getElementById('tx-code');
    const desiredCode = (state.portfolioCode || (codeInput && codeInput.value) || '').trim();
    if (!/^\d{6}$/.test(desiredCode)) {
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
        result = await window.FundCloud.addTransactions(desiredCode, [
          { type, amount, trade_time: tradeTime, status: 'ok', source: 'manual' },
        ]);
      } else {
        result = await request(API.portfolioTransactions, {
          method: 'POST',
          body: JSON.stringify({
            code: desiredCode,
            transactions: [
              { type, amount, trade_time: tradeTime, status: 'ok', source: 'manual' },
            ],
          }),
        });
      }
      toast(result.saved ? '已添加交易' : '该交易已存在', result.saved ? 'success' : 'info');
      state.portfolioCode = desiredCode;
      await reloadFundView();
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
      await reloadFundView();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function beginEditTransaction(id) {
    const holding = state.fundHolding;
    const detail = holding && holding.held ? holding.detail : null;
    const tx =
      detail && (detail.transactions || []).find((item) => String(item.id) === String(id));
    if (!tx) return;
    const row = document.querySelector(`.tx-row[data-tx-id="${id}"]`);
    if (!row) return;
    const timeValue = String(tx.trade_time || '').replace(' ', 'T');
    row.classList.add('editing');
    row.innerHTML = `
      <form class="tx-form tx-edit-form">
        <div class="tx-type-toggle" role="group" aria-label="交易类型">
          <button type="button" class="${tx.type === 'buy' ? 'active' : ''}" data-tx-edit-type="buy">买入</button>
          <button type="button" class="${tx.type === 'sell' ? 'active' : ''}" data-tx-edit-type="sell">卖出</button>
        </div>
        <input type="hidden" name="type" value="${esc(tx.type)}">
        <label class="tx-field"><span>金额 (元)</span>
          <input class="input tx-edit-amount" type="number" min="0" step="0.01" value="${Number(tx.amount).toFixed(2)}">
        </label>
        <label class="tx-field"><span>交易时间</span>
          <input class="input tx-edit-time" type="datetime-local" step="1" value="${esc(timeValue)}">
        </label>
        <div class="tx-edit-actions">
          <button class="btn" type="button" data-action="portfolio-tx-edit-cancel">取消</button>
          <button class="btn primary" type="submit">保存</button>
        </div>
      </form>`;
    const form = row.querySelector('form');
    const typeField = form.querySelector('input[name="type"]');
    form.querySelectorAll('[data-tx-edit-type]').forEach((button) => {
      button.addEventListener('click', () => {
        form.querySelectorAll('[data-tx-edit-type]').forEach((item) => {
          item.classList.toggle('active', item === button);
        });
        if (typeField) typeField.value = button.dataset.txEditType;
      });
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      saveTransactionEdit(id, form);
    });
    const amountInput = form.querySelector('.tx-edit-amount');
    if (amountInput) amountInput.focus();
  }

  async function saveTransactionEdit(id, form) {
    const type = (form.querySelector('input[name="type"]') || {}).value;
    const amount = Number((form.querySelector('.tx-edit-amount') || {}).value);
    const rawTime = ((form.querySelector('.tx-edit-time') || {}).value || '').replace('T', ' ');
    if (type !== 'buy' && type !== 'sell') {
      toast('请选择交易类型', 'error');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('请输入正确的金额', 'error');
      return;
    }
    if (!rawTime) {
      toast('请选择交易时间', 'error');
      return;
    }
    try {
      if (STATIC_MODE) {
        await window.FundCloud.updateTransaction(id, {
          type,
          amount,
          trade_time: rawTime,
        });
      } else {
        await request(API.portfolioTx(id), {
          method: 'PUT',
          body: JSON.stringify({ type, amount, trade_time: rawTime }),
        });
      }
      toast('交易已更新', 'success');
      await reloadFundView();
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
      await reloadFundView();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function reloadFundView() {
    state.portfolio = null;
    state.homeTrend = null;
    state.importResult = null;
    const here = currentRoute();
    if (here.name === 'fund' && here.parts[1] && here.parts[2]) {
      await renderFund(here.parts[1], here.parts[2]);
    } else {
      await route();
    }
  }

  /* ------------------------------------------------------------- compare */
  function uniqueCodes() {
    const map = new Map();
    for (const fund of allFunds()) {
      if (!map.has(fund.code)) map.set(fund.code, displayName(fund.name));
    }
    for (const code of poolCodes()) {
      if (!map.has(code)) map.set(code, code);
    }
    for (const item of (state.portfolio && state.portfolio.items) || []) {
      if (!map.has(item.code) && item.name) map.set(item.code, displayName(item.name));
    }
    return Array.from(map, ([code, name]) => ({ code, name })).sort((a, b) => a.code.localeCompare(b.code));
  }

  async function renderCompareTab(root, token) {
    const codes = uniqueCodes();
    const active = state.settingsCompareCode || (codes[0] && codes[0].code) || '';
    const form = `
      <div class="settings-section">
        <form class="compare-form" id="compare-form">
          <input id="compare-code" list="compare-codes" value="${esc(active)}" placeholder="输入 6 位基金代码" autocomplete="off" spellcheck="false">
          <datalist id="compare-codes">
            ${codes.map((item) => `<option value="${esc(item.code)}">${esc(item.name)}</option>`).join('')}
          </datalist>
          <button class="btn primary" type="submit">对比</button>
          <span class="panel-sub">收益率以各源自身最早净值为基准</span>
        </form>
      </div>`;

    if (!active) {
      if (!beginTabCommit(root, token)) return;
      root.innerHTML = `${form}<div class="empty"><h3>还没有可对比的数据</h3><p>先同步至少一个数据源。</p></div>`;
      return;
    }

    state.settingsCompareCode = active;
    let data = null;
    let error = null;
    try {
      data = await api(API.compare(active));
    } catch (caught) {
      error = caught;
    }
    if (!beginTabCommit(root, token)) return;
    root.innerHTML = `${form}<div id="compare-body"></div>`;
    const body = document.getElementById('compare-body');
    if (error) {
      body.innerHTML = errorBox(error);
      return;
    }
    if (!data.sources.length) {
      body.innerHTML = `<div class="empty"><h3>没有 ${esc(active)} 的数据</h3><p>该代码尚未在任何数据源中同步。</p></div>`;
      return;
    }
    paintCompare(data);
  }

  async function loadCompare(code) {
    const body = document.getElementById('compare-body');
    if (!body) return;
    body.innerHTML = '<div class="loading">加载中…</div>';
    try {
      const data = await api(API.compare(code));
      if (!state.settingsOpen || state.settingsTab !== 'compare' || !body.isConnected) return;
      if (!data.sources.length) {
        body.innerHTML = `<div class="empty"><h3>没有 ${esc(code)} 的数据</h3><p>该代码尚未在任何数据源中同步。</p></div>`;
        return;
      }
      paintCompare(data);
    } catch (error) {
      if (!state.settingsOpen || state.settingsTab !== 'compare' || !body.isConnected) return;
      body.innerHTML = errorBox(error);
    }
  }

  function paintCompare(data) {
    const body = document.getElementById('compare-body');
    if (!body) return;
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
      color: SOURCE_COLOR[item.source] || chartTokens().accent,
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
        const hasDiff = vs && vs.max_diff_pct !== null && vs.max_diff_pct !== undefined;
        const diff = hasDiff
          ? `<span class="dev-value">${vs.max_diff_pct.toFixed(3)}%</span><span class="dev-date muted">${esc(vs.max_diff_date || '')}</span>`
          : '<span class="muted">基准</span>';
        const diffTitle = hasDiff ? `${vs.max_diff_pct.toFixed(3)}% · ${vs.max_diff_date || ''}` : '基准源';
        const name = displayName(item.name);
        return `<tr>
          <td>${sourcePill(item.source, item.label)}</td>
          <td class="name-cell" title="${esc(name)}">${esc(name)}</td>
          <td class="num">${int(item.stats.count)}</td>
          <td class="num">${esc(item.stats.start)}</td>
          <td class="num">${esc(item.stats.end)}</td>
          <td class="num">${num(item.stats.latest_nav)}</td>
          <td class="num dev-cell" title="${esc(diffTitle)}">${diff}</td>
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
        <div id="compare-chart" class="chart chart-compare"></div>
        <div class="note-line">偏差 = 与基准源（${esc(data.baseline || '—')}）在共同交易日上的最大相对差异，单位净值四舍五入等正常误差一般在 0.1% 内。</div>
      </div>
      <div class="card panel">
        <div class="panel-head"><span class="panel-title">数据源统计</span></div>
        <div class="table-wrap">
          <table class="data-table stats-table">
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
    const tokens = chartTokens();
    const chart = initChart(container, 'modal');
    const longRange = dates.length > 240;
    chart.setOption({
      animationDuration: CHART_ANIMATION,
      grid: { left: 12, right: 20, top: 24, bottom: longRange ? 62 : 42, containLabel: true },
      tooltip: {
        ...tooltipBase(tokens),
        trigger: 'axis',
        confine: true,
        axisPointer: { type: 'line', lineStyle: { color: tokens.lineStrong, width: 1 } },
        formatter: (params) => {
          if (!params || !params.length) return '';
          const lines = [`<div class="chart-tip-date">${esc(params[0].axisValue)}</div>`];
          for (const item of params) {
            if (item.value === null || item.value === undefined) continue;
            lines.push(
              `<div class="chart-tip-row"><span><span class="legend-swatch" style="background:${item.color}"></span>${esc(item.seriesName)}</span><b>${signed(item.value)}</b></div>`
            );
          }
          return lines.join('');
        },
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: tokens.line } },
        axisTick: { show: false },
        axisLabel: axisLabelConfig(dates),
      },
      yAxis: [{
        type: 'value',
        scale: true,
        splitNumber: 4,
        axisLabel: { color: tokens.muted, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: tokens.line, type: 'dashed' } },
        axisLine: { show: false },
        axisTick: { show: false },
      }],
      dataZoom: [
        { type: 'inside', throttle: 50 },
        ...(longRange
          ? [{
            type: 'slider',
            height: 16,
            bottom: 8,
            borderRadius: tokens.radiusPill,
            borderColor: 'transparent',
            backgroundColor: tokens.panel2,
            fillerColor: hexA(tokens.accent, 0.08),
            handleStyle: { color: tokens.muted, borderColor: tokens.muted },
            moveHandleStyle: { color: tokens.lineStrong },
            textStyle: { color: tokens.muted, fontSize: 10 },
          }]
          : []),
      ],
      series: charts.map((item) => ({
        name: item.name,
        type: 'line',
        data: item.data,
        smooth: 0.2,
        smoothMonotone: 'x',
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 5,
        connectNulls: false,
        z: item.isBaseline ? 1 : 5,
        lineStyle: {
          width: item.isBaseline ? 2 : 1.4,
          type: item.dash,
          color: item.color,
          opacity: item.isBaseline ? 0.55 : 0.95,
        },
        itemStyle: { color: item.color },
        emphasis: { focus: 'series', scale: 1.4, lineStyle: { width: 2.4, opacity: 1 } },
      })),
    });
  }

  /* ------------------------------------------------------------- account */
  async function renderAccountTab(root, token) {
    if (!CLOUD_READY) {
      if (!beginTabCommit(root, token)) return;
      root.innerHTML = `<div class="card panel">
        <div class="panel-head">
          <span class="panel-title">账户与云同步</span>
          <span class="pill status-未同步">未配置 Supabase</span>
        </div>
        <div class="panel-body">
          <p class="hint-line">在项目根目录创建 <code>.env</code>（可参考 <code>.env.example</code>），填写以下两项后重启服务：</p>
          <pre class="hint-line mono">SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key</pre>
          <p class="hint-line">这里只需要 anon key；service_role key 只用于脚本迁移，不要放到页面或前端。</p>
        </div>
      </div>`;
      return;
    }

    if (STATIC_MODE) {
      if (!beginTabCommit(root, token)) return;
      const email = (state.cloudUser && state.cloudUser.email) || '';
      root.innerHTML = `<div class="card panel">
        <div class="panel-head"><span class="panel-title">账户</span><span class="panel-sub">静态版</span></div>
        <div class="panel-body">
          <p class="hint-line">${email ? `已登录：${esc(email)}` : '未登录。请在首页的持仓卡片中登录。'}</p>
          ${email ? '<button class="btn" data-action="logout">退出登录</button>' : ''}
          <p class="hint-line">静态版的持仓与配置来自 Supabase；本地版可把数据同步到这里。</p>
        </div>
      </div>`;
      return;
    }

    let localTxs = 0;
    let localFunds = [];
    try {
      const portfolio = await loadPortfolioData();
      localTxs = [...(portfolio.transactions || new Map()).values()].reduce(
        (sum, list) => sum + (list ? list.length : 0),
        0
      );
    } catch (_) {
      /* 本地持仓不可用时只显示 0 */
    }
    try {
      const config = await loadConfig(true);
      localFunds = (config.funds || []).slice();
    } catch (_) {
      localFunds = (state.pool || []).slice();
    }
    if (!beginTabCommit(root, token)) return;

    if (!state.cloudUser) {
      root.innerHTML = `<div class="card panel">
        <div class="panel-head">
          <span class="panel-title">登录云端账号</span>
          <span class="panel-sub">与 GitHub Pages 静态版使用同一账号</span>
        </div>
        <div class="panel-body">
          <form class="auth-form" id="cloud-login-form">
            <label class="tx-field"><span>邮箱</span>
              <input class="input" type="email" name="email" autocomplete="username" placeholder="name@example.com" spellcheck="false">
            </label>
            <label class="tx-field"><span>密码</span>
              <input class="input" type="password" name="password" autocomplete="current-password" placeholder="输入登录密码">
            </label>
            <div class="auth-error" hidden></div>
            <button class="btn primary" type="submit">登录</button>
          </form>
          <p class="hint-line">登录只用于云端同步；本地 SQLite 数据仍保存在本机，不会自动上传。</p>
          <p class="hint-line">本地交易 ${int(localTxs)} 笔 · 基金池 ${int(localFunds.length)} 只</p>
        </div>
      </div>`;
      return;
    }

    const email = state.cloudUser.email || '';
    root.innerHTML = `<div class="card panel">
        <div class="panel-head">
          <span class="panel-title">云端账号</span>
          <span class="pill status-ok">已登录</span>
        </div>
        <div class="panel-body">
          <div class="info-grid two">
            <div class="info-item"><div class="k">邮箱</div><div class="v">${esc(email)}</div></div>
            <div class="info-item"><div class="k">本地数据</div><div class="v">${int(localTxs)} 笔交易 · ${int(localFunds.length)} 只基金池</div></div>
          </div>
          <div class="form-row" style="margin-top:12px">
            <button class="btn" data-action="logout">退出登录</button>
          </div>
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">同步</span>
          <span class="panel-sub">本地 ↔ Supabase（与 Pages 同账号）</span>
        </div>
        <div class="panel-body">
          <p class="hint-line">「上传」会以本地交易和基金池覆盖云端；「恢复」会把云端交易合并到本地，并用云端基金池覆盖本地配置。</p>
          <div class="form-row">
            <button class="btn primary" data-action="cloud-push">上传本地到云端</button>
            <button class="btn" data-action="cloud-pull">从云端恢复到本地</button>
          </div>
        </div>
      </div>`;
  }

  async function cloudPush() {
    if (!CLOUD_READY || !state.cloudUser) {
      toast('请先登录云端账号', 'error');
      return;
    }
    try {
      const portfolio = await loadPortfolioData();
      const rows = [];
      for (const [code, list] of (portfolio.transactions || new Map()).entries()) {
        for (const tx of list || []) {
          rows.push({
            code,
            type: tx.type,
            amount: Number(tx.amount),
            trade_time: tx.trade_time,
            status: tx.status || 'ok',
            source: tx.source || 'alipay',
          });
        }
      }
      const config = await loadConfig(true).catch(() => null);
      const funds = ((config && config.funds) || state.pool || []).slice();
      if (!rows.length && !funds.length) {
        toast('本地没有可上传的数据', 'error');
        return;
      }
      if (
        !window.confirm(
          `将以本地数据覆盖云端：\n· 交易 ${rows.length} 笔\n· 基金池 ${funds.length} 只\n\n云端现有交易会先删除，确定继续？`
        )
      ) {
        return;
      }
      const cleared = await window.FundCloud.clearTransactions();
      const result = await window.FundCloud.syncTransactions(rows);
      await window.FundCloud.saveSettings({ funds });
      toast(
        `上传完成：${result.saved}/${rows.length} 笔交易，基金池 ${funds.length} 只（云端原有 ${cleared} 笔已替换）`,
        'success'
      );
      await renderSettingsTab();
    } catch (error) {
      toast(`上传失败：${error.message}`, 'error');
    }
  }

  async function cloudPull() {
    if (!CLOUD_READY || !state.cloudUser) {
      toast('请先登录云端账号', 'error');
      return;
    }
    try {
      const cloud = await window.FundCloud.listTransactions();
      const settings = await window.FundCloud.getSettings().catch(() => null);
      const funds = (settings && Array.isArray(settings.funds) ? settings.funds : []).filter(
        (code) => /^\d{6}$/.test(String(code))
      );
      if (!cloud.length && !funds.length) {
        toast('云端没有可恢复的数据', 'error');
        return;
      }
      if (
        !window.confirm(
          `将从云端合并到本地：\n· 交易 ${cloud.length} 笔（重复会自动跳过）\n· 基金池 ${funds.length} 只（覆盖本地基金池）\n\n确定继续？`
        )
      ) {
        return;
      }
      const groups = new Map();
      for (const tx of cloud) {
        const code = String(tx.code || '');
        if (!/^\d{6}$/.test(code)) continue;
        if (!groups.has(code)) groups.set(code, []);
        groups.get(code).push({
          type: tx.type,
          amount: Number(tx.amount),
          trade_time: window.FundCalc.formatTradeTime(tx.trade_time),
          status: tx.status || 'ok',
          source: tx.source || 'alipay',
        });
      }
      let saved = 0;
      let skipped = 0;
      for (const [code, list] of groups.entries()) {
        const result = await request(API.portfolioTransactions, {
          method: 'POST',
          body: JSON.stringify({ code, transactions: list }),
        });
        saved += Number(result.saved) || 0;
        skipped += Number(result.skipped) || 0;
      }
      let fundNote = '';
      if (funds.length) {
        const result = await request(API.configFunds, {
          method: 'PUT',
          body: JSON.stringify({ funds }),
        });
        state.config = null;
        state.pool = (result.funds || funds).slice();
        fundNote = `，基金池 ${state.pool.length} 只`;
      }
      state.portfolio = null;
      state.homeTrend = null;
      await refreshOverview();
      toast(
        `恢复完成：新增 ${saved} 笔${skipped ? `，跳过重复 ${skipped} 笔` : ''}${fundNote}`,
        'success'
      );
      await renderSettingsTab();
    } catch (error) {
      toast(`恢复失败：${error.message}`, 'error');
    }
  }

  /* -------------------------------------------------------------- status */
  async function renderStatusTab(root, token) {
    let data;
    try {
      data = await api(API.status);
    } catch (error) {
      if (!beginTabCommit(root, token)) return;
      root.innerHTML = errorBox(error);
      return;
    }

    if (STATIC_MODE) {
      const sources = data.sources || [];
      const latest = sources
        .flatMap((source) => source.states || [])
        .reduce(
          (acc, item) =>
            item.latest_date && item.latest_date > acc ? item.latest_date : acc,
          ''
        );
      const sections = sources
        .map((source) => {
          if (!source.available) {
            return `<div class="card panel">
              <div class="panel-head"><span class="panel-title">${esc(source.label)}</span><span class="panel-sub">暂无数据</span></div>
              <div class="empty"><p>当前静态快照没有这个数据源的数据。</p></div>
            </div>`;
          }
          const rows = source.states.length
            ? source.states
              .map(
                (item) => `<tr>
                  <td class="mono muted">${esc(item.code)}</td>
                  <td>${esc(displayName(item.name))}</td>
                  <td class="num">${esc(item.latest_date || '—')}</td>
                  <td class="num">${int(item.row_count)}</td>
                  <td>${statusPill(item.status)}</td>
                </tr>`
              )
              .join('')
            : '<tr><td colspan="5" class="muted">暂无数据</td></tr>';
          return `<div class="card panel">
            <div class="panel-head">
              <span class="panel-title">${esc(source.label)}</span>
              <span class="panel-sub">${int(source.states.length)} 只基金</span>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>代码</th><th>名称</th><th class="num">最新净值日</th><th class="num">条数</th><th>状态</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>`;
        })
        .join('');
      if (!beginTabCommit(root, token)) return;
      root.innerHTML = `<div class="settings-section">
        <p class="panel-sub">最新数据日 ${esc(latest || '—')} · 预期交易日 ${esc(data.expected_date || '—')}。GitHub Pages 展示构建时的静态快照，不包含实时同步任务与日志。</p>
      </div>${sections}`;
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
                  <td class="mono muted">${esc(item.code)}</td>
                  <td>${esc(displayName(item.name))}</td>
                  <td class="num">${esc(item.latest_date || '—')}</td>
                  <td class="num">${int(item.row_count)}</td>
                  <td>${statusPill(item.status)}</td>
                  <td class="num muted">${esc(shortTime(item.last_sync_at))}</td>
                  <td class="muted msg-cell" title="${esc(item.pending_note || item.last_error || '')}">${esc(item.pending_note || item.last_error || '—')}</td>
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
              <thead><tr><th>代码</th><th>名称</th><th class="num">最新净值日</th><th class="num">条数</th><th>状态</th><th class="num">上次同步</th><th>备注</th></tr></thead>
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
              <td class="mono muted">${esc(log.code)}</td>
              <td>${esc(log.mode === 'full' ? '全量' : '增量')}</td>
              <td class="num">${esc(shortTime(log.finished_at))}</td>
              <td class="num">${int(log.fetched)} / ${int(log.inserted)} / ${int(log.updated)}</td>
              <td>${log.status === 'ok' ? '<span class="pill status-ok">成功</span>' : '<span class="pill status-失败">失败</span>'}</td>
              <td class="muted msg-cell" title="${esc(log.message || '')}">${esc(log.message || '—')}</td>
            </tr>`
        )
        .join('')
      : '<tr><td colspan="7" class="muted">还没有任务日志</td></tr>';

    if (!beginTabCommit(root, token)) return;
    root.innerHTML = `
      <div class="settings-section">
        <p class="panel-sub">预期最新交易日 ${esc(data.expected_date)}（20:00 前按上一交易日计算，未内置节假日表）</p>
      </div>
      <div class="card panel">
        <div class="panel-head"><span class="panel-title">当前任务</span><span class="panel-sub">后台同步进度</span></div>
        <div id="job-panel"></div>
      </div>
      ${sections}
      <div class="card panel">
        <div class="panel-head"><span class="panel-title">最近任务日志</span><span class="panel-sub">拉取 / 新增 / 更新</span></div>
        <div class="table-wrap">
          <table class="data-table log-table">
            <thead><tr><th>数据源</th><th>代码</th><th>模式</th><th class="num">完成时间</th><th class="num">拉取/新增/更新</th><th>结果</th><th>消息</th></tr></thead>
            <tbody>${logRows}</tbody>
          </table>
        </div>
      </div>`;
    renderJobPanel(state.job);
  }

  /* --------------------------------------------------------------- config */
  async function loadConfig(force = false) {
    if (!state.config || force) {
      state.config = await api(API.config);
      if (!state.poolDirty) state.pool = state.config.funds.slice();
    }
    return state.config;
  }

  function configStorageRows(data) {
    return data.storage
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
  }

  function configManageRows(data) {
    const byCode = new Map();
    for (const fund of allFunds()) {
      if (!byCode.has(fund.code)) {
        byCode.set(fund.code, { code: fund.code, name: fund.name, entries: [] });
      }
      const entry = byCode.get(fund.code);
      if (!entry.name && fund.name) entry.name = fund.name;
      entry.entries.push(fund);
    }
    return byCode.size
      ? [...byCode.values()]
        .map(
          (item) => `<tr>
            <td class="mono muted">${esc(item.code)}</td>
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
  }

  function configParams(data) {
    return [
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
  }

  function formatSize(bytes) {
    const value = Number(bytes) || 0;
    if (value <= 0) return '—';
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  }

  async function renderPoolTab(root, token) {
    if (STATIC_MODE) {
      if (!beginTabCommit(root, token)) return;
      root.innerHTML = `<div class="card panel"><div class="empty">
        <h3>静态站点只读</h3>
        <p>GitHub Pages 版本不支持修改基金池和触发同步。基金池由仓库中的 config.yaml 和 Actions 同步维护。</p>
      </div></div>`;
      return;
    }
    const data = await loadConfig(true);
    if (!state.overview) await refreshOverview();
    if (!state.poolDirty) state.pool = data.funds.slice();

    const sourceChecks = data.available_sources
      .map(
        (source) => `<label class="check-chip">
          <input type="checkbox" value="${esc(source.name)}" ${data.sources.includes(source.name) ? 'checked' : ''}>
          <span class="dot ${esc(source.name)}"></span>${esc(source.label)}
        </label>`
      )
      .join('');

    if (!beginTabCommit(root, token)) return;
    root.innerHTML = `
      <div class="settings-section">
        <div class="panel-head compact-head">
          <span class="panel-title">当前数据源</span>
        </div>
        <div class="source-checks">
          ${data.available_sources
            .map(
              (source) => `<label class="check-chip">
                <input type="radio" name="active-source" value="${esc(source.name)}" ${data.active_source === source.name ? 'checked' : ''}>
                <span class="dot ${esc(source.name)}"></span>${esc(source.label)} (${esc(source.name)})
              </label>`
            )
            .join('')}
        </div>
      </div>

      <div class="card panel pool-card">
        <div class="panel-head">
          <div class="panel-title-row"><span class="panel-title">基金池</span><span class="badge-flat info" id="pool-state">已保存</span></div>
          <span class="panel-sub">同步时若基金缺少基础信息，会自动补拉一次</span>
        </div>
        <div class="panel-body">
          <div class="pool-chips" id="pool-chips"></div>
          <div class="pool-foot">
            <div class="form-row">
              <input id="pool-input" class="input pool-input" maxlength="6" placeholder="输入 6 位基金代码" inputmode="numeric">
              <button class="btn" id="pool-add">添加</button>
            </div>
            <div class="form-row">
              <button class="btn" id="pool-save">保存基金池</button>
              <button class="btn primary" id="pool-save-sync">保存并增量拉取</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <div class="panel-title-row"><span class="panel-title">一键同步</span></div>
          <span class="panel-sub">增量回补最近 ${data.incremental.overlap_days} 天；全量重新翻完所有历史页</span>
        </div>
        <div class="panel-body">
          <div class="sync-grid">
            <div class="sync-field">
              <span class="sync-label">同步模式</span>
              <div class="seg" id="sync-mode">
                <button data-sync-mode="incremental" class="active">增量更新</button>
                <button data-sync-mode="full">全量拉取</button>
              </div>
            </div>
            <div class="sync-field">
              <span class="sync-label">同步范围</span>
              <div class="seg" id="sync-scope">
                <button data-sync-scope="pool" class="active">基金池</button>
                <button data-sync-scope="local">全部本地基金</button>
              </div>
            </div>
            <div class="sync-field">
              <span class="sync-label">目标数据源</span>
              <div class="source-checks" id="sync-sources">${sourceChecks}</div>
            </div>
          </div>
          <div class="sync-foot">
            <button class="btn primary" id="sync-start">${materialIcon('play_arrow', 'btn-icon')}开始同步</button>
          </div>
        </div>
        <div id="job-panel"></div>
      </div>`;

    renderPoolChips();
    bindPoolEvents(root);
    renderJobPanel(state.job);
  }

  async function renderSourcesTab(root, token) {
    if (STATIC_MODE) {
      const overview = state.overview || { sources: [] };
      const sources = overview.sources || [];
      const fundCodes = new Set();
      for (const source of sources) {
        for (const fund of source.funds || []) {
          if (fund && fund.code) fundCodes.add(fund.code);
        }
      }
      const totalFunds = fundCodes.size;
      const totalRows = sources.reduce(
        (sum, source) => sum + (Number(source.row_count) || 0),
        0
      );
      const rows = sources
        .map(
          (source) => `<tr>
            <td>${sourcePill(source.name, source.label)}</td>
            <td>${source.available ? '<span class="pill status-ok">静态数据可用</span>' : '<span class="pill status-未同步">无数据</span>'}</td>
            <td class="num">${int(source.funds ? source.funds.length : 0)}</td>
            <td class="num">${int(source.row_count || 0)}</td>
          </tr>`
        )
        .join('');
      if (!beginTabCommit(root, token)) return;
      root.innerHTML = `<div class="card panel">
        <div class="panel-head">
          <span class="panel-title">数据源概况</span>
          <span class="panel-sub">${int(sources.length)} 个数据源 · ${int(totalFunds)} 只基金 · ${int(totalRows)} 条净值</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>数据源</th><th>状态</th><th class="num">基金数</th><th class="num">净值记录</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="4" class="muted">暂无数据源</td></tr>'}</tbody>
          </table>
        </div>
      </div>
      <div class="settings-section">
        <p class="panel-sub">行情由 GitHub Actions 定时同步并导出静态文件；新增基金需提交 config.yaml 后重新构建。持仓和交易保存在 Supabase。</p>
      </div>`;
      return;
    }
    const data = await loadConfig(true);
    if (!state.overview) await refreshOverview();
    const params = configParams(data);
    const storageRows = configStorageRows(data);
    const manageRows = configManageRows(data);
    if (!beginTabCommit(root, token)) return;
    root.innerHTML = `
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
        <div class="panel-head"><span class="panel-title">运行参数</span><span class="panel-sub">修改请编辑 config.yaml 后重启服务</span></div>
        <div class="config-list">
          ${params
            .map(([key, value]) => {
              const wide = key === '配置文件' || key === '数据目录';
              const mono = wide || key === '启用数据源' || key === '单页条数';
              return `<span class="k">${esc(key)}</span><span class="v${wide ? ' wide' : ''}${mono ? ' mono' : ''}" title="${esc(value)}">${esc(value)}</span>`;
            })
            .join('')}
        </div>
      </div>

      <div class="card panel">
        <div class="panel-head">
          <span class="panel-title">数据管理</span>
          <span class="panel-sub">点击数据源标签可单独删除，删除后需重新同步</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>代码</th><th>名称</th><th>各源数据</th><th>操作</th></tr></thead>
            <tbody>${manageRows}</tbody>
          </table>
        </div>
      </div>`;
  }

  function renderPoolChips() {
    const container = document.getElementById('pool-chips');
    const badge = document.getElementById('pool-state');
    if (container) {
      const nameByCode = new Map(allFunds().map((fund) => [fund.code, fund.name]));
      container.innerHTML = state.pool.length
        ? state.pool
          .map((code) => {
            const name = nameByCode.get(code);
            return `<span class="pool-chip"><span class="pool-chip-code">${esc(code)}</span><span class="pool-chip-name">${name ? esc(displayName(name)) : '新添加基金'}</span><button data-action="pool-remove" data-code="${esc(code)}" title="移除">×</button></span>`;
          })
          .join('')
        : '<span class="muted-inline">基金池为空，添加代码后保存</span>';
    }
    if (badge) {
      badge.textContent = state.poolDirty ? '未保存' : '已保存';
      badge.className = `badge-flat ${state.poolDirty ? 'warn' : 'info'}`;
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
      await refreshOverview();
      toast('基金池已保存到 config.yaml', 'success');
      if (andSync) await startSync();
      return true;
    } catch (error) {
      toast(error.message, 'error');
      return false;
    }
  }

  function bindPoolEvents(root) {
    root.querySelectorAll('input[name="active-source"]').forEach((input) => {
      input.addEventListener('change', async () => {
        if (!input.checked) return;
        try {
          await request(API.settings, {
            method: 'PUT',
            body: JSON.stringify({ active_source: input.value }),
          });
          state.activeSource = input.value;
          state.fundCache.clear();
          state.portfolio = null;
          state.homeTrend = null;
          await refreshOverview();
          const meta = ((state.config && state.config.available_sources) || []).find(
            (item) => item.name === input.value
          );
          toast(`已切换到 ${meta ? meta.label : input.value}`, 'success');
          await renderSettingsTab();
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

    root.querySelectorAll('[data-sync-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        root.querySelectorAll('[data-sync-mode]').forEach((item) => {
          item.classList.toggle('active', item === button);
        });
      });
    });
    root.querySelectorAll('[data-sync-scope]').forEach((button) => {
      button.addEventListener('click', () => {
        root.querySelectorAll('[data-sync-scope]').forEach((item) => {
          item.classList.toggle('active', item === button);
        });
      });
    });
  }

  async function startSync() {
    const active = document.querySelector('[data-sync-mode].active');
    const mode = active ? active.dataset.syncMode : 'incremental';
    const scopeActive = document.querySelector('#sync-scope [data-sync-scope].active');
    const scope = scopeActive ? scopeActive.dataset.syncScope : 'pool';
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
          <td class="mono muted">${esc(task.code)}</td>
          <td><span class="pill ${taskCls[task.status] || 'status-未同步'}">${taskLabel[task.status] || task.status}</span></td>
          <td class="num">${int(task.inserted)}</td>
          <td class="num">${int(task.updated)}</td>
          <td class="num muted">${esc(task.latest_date || '—')}</td>
          <td class="num muted">${task.elapsed ? `${task.elapsed}s` : '—'}</td>
          <td class="muted msg-cell" title="${esc(task.error || '')}">${esc(task.error || '—')}</td>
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
        <table class="data-table job-table">
          <thead><tr><th>数据源</th><th>代码</th><th>状态</th><th class="num">新增</th><th class="num">更新</th><th class="num">最新净值日</th><th class="num">耗时</th><th>消息</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="note-line job-note">开始于 ${esc(shortTime(job.started_at))}${job.finished_at ? ` · 结束于 ${esc(shortTime(job.finished_at))}` : ''}${job.error ? ` · ${esc(job.error)}` : ''}</div>`;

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
    state.portfolio = null;
    state.homeTrend = null;
    await refreshOverview();
    if (state.settingsOpen) await renderSettingsTab();
    else await route();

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
    state.portfolio = null;
    state.homeTrend = null;
    await refreshOverview();
    if (state.settingsOpen) await renderSettingsTab();
    else await route();
  }

  /* ---------------------------------------------------------- settings modal */
  function normalizeSettingsTab(tab) {
    return STATIC_MODE && tab === 'pool' ? 'sources' : tab;
  }

  function openSettings(tab = state.settingsTab, options = {}) {
    lastFocusedElement = document.activeElement;
    state.settingsOpen = true;
    tab = normalizeSettingsTab(tab);
    state.settingsTab = tab;
    if (options.code) state.settingsCompareCode = options.code;
    const modal = document.getElementById('settings-modal');
    const wasHidden = !modal || modal.hidden;
    if (modal) modal.hidden = false;
    document.body.classList.add('modal-open');
    if (wasHidden) animateModalOpen(modal);
    document.querySelectorAll('#modal-tabs [data-modal-tab]').forEach((button) => {
      button.classList.toggle('active', button.dataset.modalTab === tab);
    });
    renderSettingsTab();
    const dialog = modal && modal.querySelector('.modal-dialog');
    if (dialog) dialog.focus();
  }

  function closeSettings() {
    if (!state.settingsOpen) return;
    state.settingsOpen = false;
    document.body.classList.remove('modal-open');
    const modal = document.getElementById('settings-modal');
    const finishClose = () => {
      if (modal) modal.hidden = true;
      disposeModalCharts();
      if (lastFocusedElement && lastFocusedElement.isConnected) {
        try {
          lastFocusedElement.focus();
        } catch (_) {
          /* 元素已不可聚焦 */
        }
      }
      lastFocusedElement = null;
      const here = currentRoute();
      if (here.name === 'config' || here.name === 'status' || here.name === 'compare') {
        history.replaceState(null, '', '#/home');
      }
      // 关闭弹窗后页面本来就在下面，跳过这一次整页入场动效，避免像重新加载。
      skipNextViewAnimation = true;
      route();
    };
    if (!animateModalClose(modal, finishClose)) finishClose();
  }

  let settingsRenderSeq = 0;

  /* ---------------------------------------------------------- import page */
  function knownImportFunds() {
    const map = new Map();
    for (const fund of allFunds()) {
      if (!map.has(fund.code)) {
        map.set(fund.code, {
          code: fund.code,
          name: displayName(fund.name),
          source: fund.source,
        });
      }
    }
    for (const item of (state.portfolio && state.portfolio.items) || []) {
      if (!map.has(item.code)) {
        map.set(item.code, {
          code: item.code,
          name: displayName(item.name),
          source: item.source || resolveActiveSource(),
        });
      }
    }
    for (const code of poolCodes()) {
      if (!map.has(code)) {
        map.set(code, { code, name: code, source: resolveActiveSource() });
      }
    }
    return [...map.values()].sort((left, right) => left.code.localeCompare(right.code));
  }

  // 切换页签时先等新内容准备好，再一次性替换，避免白屏和弹窗高度抖动。
  function beginTabCommit(root, token) {
    if (!root || !state.settingsOpen) return false;
    if (token !== undefined && token !== settingsRenderSeq) return false;
    disposeModalCharts();
    root.scrollTop = 0;
    return true;
  }

  async function renderSettingsTab() {
    const body = document.getElementById('modal-body');
    if (!body || !state.settingsOpen) return;
    state.settingsTab = normalizeSettingsTab(state.settingsTab);
    document.querySelectorAll('#modal-tabs [data-modal-tab]').forEach((button) => {
      button.classList.toggle('active', button.dataset.modalTab === state.settingsTab);
    });
    const token = ++settingsRenderSeq;
    const sub = document.getElementById('modal-sub');
    if (sub) sub.textContent = `当前数据源：${(activeSourceData() || {}).label || '—'}`;
    const firstPaint = !body.firstElementChild;
    if (firstPaint) body.innerHTML = '<div class="loading">加载中…</div>';
    body.setAttribute('aria-busy', 'true');
    // 本地接口通常几十毫秒返回，慢请求才显示淡出提示，避免快速切换时闪一下。
    const loadingTimer = firstPaint
      ? null
      : setTimeout(() => {
        if (token === settingsRenderSeq) body.classList.add('is-loading');
      }, 150);

    try {
      if (state.settingsTab === 'pool') await renderPoolTab(body, token);
      else if (state.settingsTab === 'sources') await renderSourcesTab(body, token);
      else if (state.settingsTab === 'compare') await renderCompareTab(body, token);
      else if (state.settingsTab === 'account') await renderAccountTab(body, token);
      else await renderStatusTab(body, token);
    } catch (error) {
      if (beginTabCommit(body, token)) body.innerHTML = errorBox(error);
    } finally {
      if (loadingTimer) clearTimeout(loadingTimer);
      if (token === settingsRenderSeq) {
        body.classList.remove('is-loading');
        body.removeAttribute('aria-busy');
        animateTabIn(body);
      }
    }
  }

  /* --------------------------------------------------------------- login */
  function showLoginError(message) {
    const errorNode = document.getElementById('login-error');
    if (!errorNode) return;
    errorNode.textContent = message || '';
    errorNode.hidden = !message;
  }

  async function handleLogin(event) {
    event.preventDefault();
    const email = (document.getElementById('login-email').value || '').trim();
    const password = document.getElementById('login-password').value || '';
    showLoginError('');
    if (!email || !password) {
      showLoginError('请输入邮箱和密码');
      return;
    }
    const form = event.target;
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      if (!window.FundCloud || !window.FundCloud.isConfigured()) {
        throw new Error('当前站点未配置 Supabase');
      }
      const data = await window.FundCloud.signIn(email, password);
      state.cloudUser = (data && data.user) || null;
      state.authEmail = email;
      state.portfolio = null;
      state.homeTrend = null;
      renderHeader();
      toast('登录成功', 'success');
      await route();
    } catch (error) {
      const raw = (error && error.message) || '';
      showLoginError(
        /invalid login credentials|invalid_grant/i.test(raw)
          ? '邮箱或密码不正确，请重试。'
          : raw || '登录失败'
      );
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function handleCloudLogin(event) {
    event.preventDefault();
    const form = event.target;
    const emailInput = form.querySelector('[name="email"]');
    const passwordInput = form.querySelector('[name="password"]');
    const email = (emailInput && emailInput.value ? emailInput.value : '').trim();
    const password = (passwordInput && passwordInput.value) || '';
    const errorNode = form.querySelector('.auth-error');
    const showError = (message) => {
      if (!errorNode) return;
      errorNode.textContent = message || '';
      errorNode.hidden = !message;
    };
    showError('');
    if (!email || !password) {
      showError('请输入邮箱和密码');
      return;
    }
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      if (!CLOUD_READY) throw new Error('未配置 Supabase');
      const data = await window.FundCloud.signIn(email, password);
      state.cloudUser = (data && data.user) || null;
      state.authEmail = email;
      renderHeader();
      toast('登录成功', 'success');
      await renderSettingsTab();
    } catch (error) {
      const raw = (error && error.message) || '';
      showError(
        /invalid login credentials|invalid_grant/i.test(raw)
          ? '邮箱或密码不正确，请重试。'
          : raw || '登录失败'
      );
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function handleLogout() {
    if (!window.FundCloud) return;
    try {
      await window.FundCloud.signOut();
      state.cloudUser = null;
      state.authEmail = '';
      if (STATIC_MODE) {
        state.portfolio = null;
        state.homeTrend = null;
        renderHeader();
        await route();
      } else {
        renderHeader();
        if (state.settingsOpen) await renderSettingsTab();
      }
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  /* -------------------------------------------------------------- actions */
  function handleAction(action, dataset) {
    if (action === 'modal-close') {
      closeSettings();
      return true;
    }
    if (action === 'import-pick') {
      const input = document.getElementById('import-file');
      if (input) input.click();
      return true;
    }
    if (action === 'import-csv-template') {
      downloadImportTemplate();
      return true;
    }
    if (action === 'import-csv-pick') {
      const input = document.getElementById('import-csv-file');
      if (input) input.click();
      return true;
    }
    if (action === 'import-csv-start') {
      startCsvImport();
      return true;
    }
    if (action === 'import-csv-cancel') {
      location.hash = '#/import';
      return true;
    }
    if (action === 'import-csv-confirm') {
      confirmCsvEditor();
      return true;
    }
    if (action === 'csv-add-row') {
      state.csvRows.push(blankCsvRow());
      paintCsvEditor();
      return true;
    }
    if (action === 'csv-remove-row') {
      const index = Number(dataset.index);
      if (Number.isInteger(index) && index >= 0) {
        state.csvRows.splice(index, 1);
        if (!state.csvRows.length) state.csvRows.push(blankCsvRow());
        paintCsvEditor();
      }
      return true;
    }
    if (action === 'tx-type') {
      const type = dataset.type === 'sell' ? 'sell' : 'buy';
      const input = document.getElementById('tx-type');
      if (input) input.value = type;
      document.querySelectorAll('.tx-type-toggle button').forEach((button) => {
        button.classList.toggle('active', button.dataset.type === type);
      });
      return true;
    }
    if (action === 'toggle-password') {
      const input = document.getElementById('login-password');
      if (input) {
        const reveal = input.type === 'password';
        input.type = reveal ? 'text' : 'password';
        const icon = document.querySelector('.auth-reveal .material-symbols-outlined');
        if (icon) icon.textContent = reveal ? 'visibility_off' : 'visibility';
      }
      return true;
    }
    if (action === 'open-status') {
      openSettings('status');
      return true;
    }
    if (action === 'open-compare') {
      state.settingsCompareCode = dataset.code || '';
      openSettings('compare', { code: dataset.code || '' });
      return true;
    }
    if (action === 'logout') {
      handleLogout();
      return true;
    }
    if (action === 'open-cloud') {
      openSettings('account');
      return true;
    }
    if (action === 'cloud-push') {
      cloudPush();
      return true;
    }
    if (action === 'cloud-pull') {
      cloudPull();
      return true;
    }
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
    if (action === 'portfolio-tx-edit') {
      beginEditTransaction(dataset.id);
      return true;
    }
    if (action === 'portfolio-tx-edit-cancel') {
      paintFund();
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
      if (currentRoute().name === 'import') {
        location.hash =
          state.importSource && state.importCode
            ? `#/fund/${encodeURIComponent(state.importSource)}/${encodeURIComponent(state.importCode)}`
            : '#/import';
      } else {
        renderImportPanel();
      }
      return true;
    }
    if (action === 'portfolio-manual') {
      const card = document.getElementById('manual-card');
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const input = document.getElementById('tx-amount');
        if (input) {
          setTimeout(() => input.focus({ preventScroll: true }), 300);
        }
      }
      return true;
    }
    return false;
  }

  function handleViewClick(event) {
    const action = event.target.closest('[data-action]');
    if (action) {
      if (handleAction(action.dataset.action, action.dataset)) {
        event.preventDefault();
        return;
      }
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
      return;
    }

    const homeRange = event.target.closest('[data-home-range]');
    if (homeRange) {
      state.homeRange = homeRange.dataset.homeRange;
      document.querySelectorAll('[data-home-range]').forEach((button) => {
        button.classList.toggle('active', button === homeRange);
      });
      paintTrendChart(state.homeTrend || []);
      return;
    }

    const filter = event.target.closest('[data-home-filter]');
    if (filter) {
      state.homeFilter = filter.dataset.homeFilter;
      document.querySelectorAll('[data-home-filter]').forEach((button) => {
        button.classList.toggle('active', button === filter);
      });
      state.homeFunds = dashboardFunds(state.portfolio);
      paintFundList();
      return;
    }

    const row = event.target.closest('[data-href]');
    if (row && !event.target.closest('a, button, input, select')) {
      location.hash = row.dataset.href;
    }
  }

  function handleFormSubmit(event) {
    if (event.target.id === 'tx-form') {
      addManualTransaction(event);
      return;
    }
    if (event.target.id === 'login-form') {
      handleLogin(event);
      return;
    }
    if (event.target.id === 'cloud-login-form') {
      handleCloudLogin(event);
      return;
    }
    if (event.target.id === 'compare-form') {
      event.preventDefault();
      const value = (document.getElementById('compare-code').value || '').trim();
      if (!/^\d{6}$/.test(value)) {
        document.getElementById('compare-body').innerHTML = '<div class="error-box">请输入 6 位数字基金代码</div>';
        return;
      }
      state.settingsCompareCode = value;
      loadCompare(value);
    }
  }

  function bindEvents() {
    if (STATIC_MODE) {
      const poolTab = document.querySelector('#modal-tabs [data-modal-tab="pool"]');
      if (poolTab) poolTab.hidden = true;
    }
    const importBtn = document.getElementById('import-btn');
    if (importBtn) {
      importBtn.addEventListener('click', () => {
        state.importResult = null;
        state.importBusy = false;
        state.importFileName = '';
        if (location.hash === '#/import') route();
        else location.hash = '#/import';
      });
    }

    document.getElementById('refresh-btn').addEventListener('click', async () => {
      state.portfolio = null;
      state.homeTrend = null;
      state.navCache.clear();
      await refreshOverview(true);
      if (state.settingsOpen) {
        await renderSettingsTab();
        return;
      }
      await route();
    });

    document.getElementById('settings-btn').addEventListener('click', () => {
      openSettings(state.settingsTab);
    });

    const accountSlot = document.getElementById('account-slot');
    if (accountSlot) {
      accountSlot.addEventListener('click', (event) => {
        const action = event.target.closest('[data-action]');
        if (action) handleAction(action.dataset.action, action.dataset);
      });
    }

    const jobBadge = document.getElementById('job-badge');
    if (jobBadge) {
      jobBadge.addEventListener('click', (event) => {
        event.preventDefault();
        openSettings('status');
      });
    }

    document.getElementById('modal-tabs').addEventListener('click', (event) => {
      const button = event.target.closest('[data-modal-tab]');
      if (!button) return;
      const tab = button.dataset.modalTab;
      if (tab === state.settingsTab && button.classList.contains('active')) return;
      state.settingsTab = tab;
      document.querySelectorAll('#modal-tabs [data-modal-tab]').forEach((item) => {
        item.classList.toggle('active', item === button);
      });
      renderSettingsTab();
    });

    view().addEventListener('click', handleViewClick);
    view().addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest('[data-href]');
      if (!row || event.target.closest('a, button, input, select, textarea')) return;
      event.preventDefault();
      location.hash = row.dataset.href;
    });
    view().addEventListener('submit', handleFormSubmit);
    document.getElementById('settings-modal').addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (action) handleAction(action.dataset.action, action.dataset);
    });
    document.getElementById('modal-body').addEventListener('submit', handleFormSubmit);

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.settingsOpen) {
        closeSettings();
        return;
      }
      if (event.key !== 'Tab' || !state.settingsOpen) return;
      const dialog = document.querySelector('#settings-modal .modal-dialog');
      if (!dialog) return;
      const focusable = [...dialog.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )].filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        for (const chart of [...state.charts, ...state.modalCharts]) {
          try {
            chart.resize();
          } catch (_) {
            /* 已销毁 */
          }
        }
      }, 120);
    });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
