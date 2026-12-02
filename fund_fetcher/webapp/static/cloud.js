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

  async function signUp(email, password) {
    ensureClient();
    const base = new URL('.', global.location.href).href;
    const { data, error } = await client.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: base },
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
    signUp,
    signOut,
    onAuthChange,
    listTransactions,
    addTransactions,
    deleteTransaction,
    deleteCode,
  };
})(window);
