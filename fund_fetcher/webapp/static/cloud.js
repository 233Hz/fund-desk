/* Supabase Auth + 持仓读写。只在静态 Pages 模式下启用。 */
(function (global) {
  'use strict';

  const config = global.FUND_SUPABASE || null;
  const configured = Boolean(
    config &&
      config.url &&
      config.anonKey &&
      global.supabase &&
      typeof global.supabase.createClient === 'function'
  );
  const client = configured
    ? global.supabase.createClient(config.url, config.anonKey)
    : null;
  const listeners = new Set();

  if (client) {
    client.auth.onAuthStateChange((event, session) => {
      for (const listener of listeners) {
        try {
          listener(event, session);
        } catch (error) {
          console.error('auth listener failed', error);
        }
      }
    });
  }

  function ensureClient() {
    if (!client) throw new Error('未配置 Supabase，无法使用持仓功能');
    return client;
  }

  async function getSession() {
    if (!client) return null;
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    return data.session;
  }

  async function signIn(email, password) {
    ensureClient();
    const { data, error } = await client.auth.signInWithPassword({
      email,
      password,
    });
    if (error) throw error;
    return data;
  }

  async function signOut() {
    ensureClient();
    const { error } = await client.auth.signOut();
    if (error) throw error;
  }

  function onAuthChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async function listTransactions(code) {
    ensureClient();
    let query = client
      .from('portfolio_transaction')
      .select('*')
      .order('trade_time', { ascending: true });
    if (code) query = query.eq('code', code);
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  async function addTransactions(code, items) {
    ensureClient();
    const calc = global.FundCalc;
    const rows = (items || []).map((item) => ({
      code,
      type: item.type,
      amount: Number(item.amount),
      trade_time: calc.toIso(item.trade_time),
      status: item.status || 'ok',
      source: item.source || 'manual',
    }));
    if (!rows.length) return { saved: 0, skipped: 0 };
    const { data, error } = await client
      .from('portfolio_transaction')
      .upsert(rows, {
        onConflict: 'user_id,code,type,amount,trade_time',
        ignoreDuplicates: true,
      })
      .select('id');
    if (error) throw error;
    const saved = (data || []).length;
    return { saved, skipped: rows.length - saved };
  }

  async function deleteTransaction(id) {
    ensureClient();
    const { data, error } = await client
      .from('portfolio_transaction')
      .delete()
      .eq('id', id)
      .select('id');
    if (error) throw error;
    return (data || []).length > 0;
  }

  async function updateTransaction(id, fields) {
    ensureClient();
    const calc = global.FundCalc;
    const patch = {
      type: fields.type,
      amount: Number(fields.amount),
      trade_time: calc.toIso(fields.trade_time),
    };
    const { data, error } = await client
      .from('portfolio_transaction')
      .update(patch)
      .eq('id', id)
      .select('id');
    if (error) throw error;
    return (data || []).length > 0;
  }

  async function clearTransactions() {
    ensureClient();
    const { data, error } = await client
      .from('portfolio_transaction')
      .delete()
      .not('id', 'is', null)
      .select('id');
    if (error) throw error;
    return (data || []).length;
  }

  async function syncTransactions(rows) {
    ensureClient();
    const calc = global.FundCalc;
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    const user = sessionData.session && sessionData.session.user;
    if (!user) throw new Error('未登录云端账号');
    const payload = (rows || []).map((row) => ({
      user_id: user.id,
      code: row.code,
      type: row.type,
      amount: Number(row.amount),
      trade_time: calc.toIso(row.trade_time),
      status: row.status || 'ok',
      source: row.source || 'alipay',
    }));
    let saved = 0;
    const chunkSize = 500;
    for (let start = 0; start < payload.length; start += chunkSize) {
      const chunk = payload.slice(start, start + chunkSize);
      const { data, error } = await client
        .from('portfolio_transaction')
        .upsert(chunk, {
          onConflict: 'user_id,code,type,amount,trade_time',
          ignoreDuplicates: true,
        })
        .select('id');
      if (error) throw error;
      saved += (data || []).length;
    }
    return { total: payload.length, saved };
  }

  async function getSettings() {
    ensureClient();
    const { data, error } = await client
      .from('user_settings')
      .select('funds, updated_at')
      .maybeSingle();
    if (error) throw error;
    return data || null;
  }

  async function saveSettings(settings) {
    ensureClient();
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    const user = sessionData.session && sessionData.session.user;
    if (!user) throw new Error('未登录云端账号');
    const funds = Array.isArray(settings && settings.funds) ? settings.funds : [];
    const { error } = await client.from('user_settings').upsert(
      {
        user_id: user.id,
        funds,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );
    if (error) throw error;
    return true;
  }

  async function deleteCode(code) {
    ensureClient();
    const { data, error } = await client
      .from('portfolio_transaction')
      .delete()
      .eq('code', code)
      .select('id');
    if (error) throw error;
    return (data || []).length;
  }

  global.FundCloud = {
    isConfigured: () => configured,
    getSession,
    signIn,
    signOut,
    onAuthChange,
    listTransactions,
    addTransactions,
    deleteTransaction,
    updateTransaction,
    clearTransactions,
    syncTransactions,
    getSettings,
    saveSettings,
    deleteCode,
  };
})(window);
