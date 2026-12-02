/* 纯前端持仓计算，和 fund_fetcher/portfolio.py 保持同一口径。 */
(function (global) {
  'use strict';

  const TZ = 'Asia/Shanghai';
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  function parseTradeDate(value) {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    let text = String(value == null ? '' : value).trim();
    if (!text) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      text += 'T00:00:00';
    } else {
      text = text.replace(' ', 'T');
    }
    if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) text += '+08:00';
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function shanghaiParts(value) {
    const date = parseTradeDate(value);
    if (!date) return null;
    const parts = formatter.formatToParts(date);
    const map = {};
    for (const part of parts) {
      if (part.type !== 'literal') map[part.type] = part.value;
    }
    return {
      date: `${map.year}-${map.month}-${map.day}`,
      time: `${map.hour}:${map.minute}:${map.second}`,
    };
  }

  function toIso(value) {
    const date = parseTradeDate(value);
    return date ? date.toISOString() : null;
  }

  function formatTradeTime(value) {
    const parts = shanghaiParts(value);
    return parts ? `${parts.date} ${parts.time}` : String(value == null ? '' : value);
  }

  function round(value, digits) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Number(parsed.toFixed(digits)) : 0;
  }

  function dayDiff(later, earlier) {
    const a = Date.parse(`${later}T00:00:00Z`);
    const b = Date.parse(`${earlier}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
    return Math.round((a - b) / 86400000);
  }

  function confirmNav(series, tradeTime) {
    if (!series || !series.length) return [null, null];
    const parts = shanghaiParts(tradeTime);
    if (!parts) return [null, null];
    const afterClose = parts.time >= '15:00:00';
    for (const [navDate, nav] of series) {
      if (navDate >= parts.date) {
        if (navDate === parts.date && afterClose) continue;
        return [navDate, nav];
      }
    }
    return series[series.length - 1];
  }

  function computeHoldings(transactions, series) {
    const ordered = [...(transactions || [])].sort((left, right) => {
      const a = parseTradeDate(left.trade_time);
      const b = parseTradeDate(right.trade_time);
      const diff = (a ? a.getTime() : 0) - (b ? b.getTime() : 0);
      return diff || Number(left.id || 0) - Number(right.id || 0);
    });

    let shares = 0;
    let cost = 0;
    let realized = 0;
    let invested = 0;
    let redeemed = 0;
    let firstBuy = null;
    const detail = [];
    const navSeries = (series || []).filter(
      (row) => row && row[0] && Number.isFinite(Number(row[1]))
    );

    for (const item of ordered) {
      const row = {
        ...item,
        nav_date: null,
        nav: null,
        shares: null,
      };
      if ((item.status || 'ok') === 'ok' && navSeries.length) {
        const [navDate, nav] = confirmNav(navSeries, item.trade_time);
        row.nav_date = navDate;
        row.nav = nav;
        if (nav) {
          const amount = Number(item.amount) || 0;
          if (item.type === 'buy') {
            const bought = amount / nav;
            shares += bought;
            cost += amount;
            invested += amount;
            row.shares = bought;
            if (firstBuy === null) {
              const parts = shanghaiParts(item.trade_time);
              firstBuy = parts ? parts.date : null;
            }
          } else {
            const sold = Math.min(amount / nav, shares);
            const average = shares ? cost / shares : 0;
            cost -= sold * average;
            shares -= sold;
            redeemed += amount;
            realized += amount - sold * average;
            row.shares = -sold;
          }
        }
      }
      detail.push(row);
    }

    const result = {
      shares: 0,
      cost: 0,
      avg_cost: 0,
      market_value: 0,
      profit: 0,
      profit_pct: 0,
      today_profit: 0,
      today_pct: 0,
      holding_days: 0,
      invested: round(invested, 2),
      redeemed: round(redeemed, 2),
      realized: round(realized, 2),
      latest_date: null,
      latest_nav: null,
      prev_nav: null,
      detail,
    };
    if (!navSeries.length) return result;

    const [latestDate, latestNav] = navSeries[navSeries.length - 1];
    const prevNav =
      navSeries.length > 1 ? navSeries[navSeries.length - 2][1] : latestNav;
    const marketValue = shares * latestNav;
    const profit = marketValue - cost;
    const firstTradingDay = firstBuy || navSeries[0][0];
    const days = firstTradingDay ? dayDiff(latestDate, firstTradingDay) : 0;

    result.shares = round(shares, 2);
    result.cost = round(cost, 2);
    result.avg_cost = shares ? round(cost / shares, 4) : 0;
    result.market_value = round(marketValue, 2);
    result.profit = round(profit, 2);
    result.profit_pct = cost ? round((profit / cost) * 100, 2) : 0;
    result.today_profit = round(shares * (latestNav - prevNav), 2);
    result.today_pct = prevNav ? round((latestNav / prevNav - 1) * 100, 2) : 0;
    result.holding_days = Math.max(days, 0);
    result.latest_date = latestDate;
    result.latest_nav = latestNav;
    result.prev_nav = prevNav;
    return result;
  }

  global.FundCalc = {
    parseTradeDate,
    shanghaiParts,
    toIso,
    formatTradeTime,
    confirmNav,
    computeHoldings,
  };
})(window);
