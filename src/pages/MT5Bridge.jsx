import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Wifi, WifiOff, RefreshCw, Download, Copy, Check, Eye, EyeOff,
  Terminal, Activity, Pause, Play, KeyRound, Send, Trash2,
  Upload, AlertTriangle, CheckCircle2, Clock, Search, Server,
  Code, Loader, Zap, RotateCcw, Database, ChevronDown, ChevronUp
} from 'lucide-react';
import { mt5 as mt5Api, accounts as accountsApi } from '../services/api';
import { useTrades } from '../contexts/TradeContext';
import { useAuth } from '../contexts/AuthContext';
import { parseMT5CSV } from '../utils/mt5Parser';

function formatRelativeTime(dateInput) {
  if (!dateInput) return 'Never';
  const ms = Date.now() - new Date(dateInput).getTime();
  if (isNaN(ms)) return 'Never';
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 10) return 'Just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function formatDateTime(dateInput) {
  if (!dateInput) return '—';
  const dt = new Date(dateInput);
  if (isNaN(dt.getTime())) return '—';
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatMoney(val, currency = 'USD') {
  const num = Number(val);
  if (val === null || val === undefined || isNaN(num)) return '—';
  const sign = num < 0 ? '-' : '';
  const sym = currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : '$';
  return `${sign}${sym}${Math.abs(num).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function buildSamplePayload() {
  const now = new Date();
  const entry = new Date(now.getTime() - 45 * 60 * 1000);
  return JSON.stringify(
    {
      ticket: String(Math.floor(10000000 + Math.random() * 89999999)),
      account: '50123456',
      server: 'ICMarketsSC-Demo',
      symbol: 'EURUSD',
      type: 'Long',
      volume: 1.0,
      entryPrice: 1.0842,
      exitPrice: 1.0867,
      stopLoss: 1.0825,
      takeProfit: 1.089,
      profit: 250.0,
      swap: 0,
      commission: -7.0,
      entryTime: entry.toISOString(),
      exitTime: now.toISOString(),
      comment: 'Bridge test deal',
    },
    null,
    2
  );
}

const LOG_META = {
  deal_synced: { label: 'SYNCED', color: 'var(--profit)', bg: 'var(--profit-soft)', border: 'var(--profit-border)' },
  duplicate_skipped: { label: 'SKIPPED', color: 'var(--warn)', bg: 'var(--warn-soft)', border: 'var(--border)' },
  heartbeat: { label: 'ONLINE', color: 'var(--info)', bg: 'var(--info-soft)', border: 'var(--border)' },
  test_ping: { label: 'TEST', color: 'var(--accent)', bg: 'var(--accent-soft)', border: 'var(--border-accent)' },
  token_rotated: { label: 'TOKEN', color: 'var(--warn)', bg: 'var(--warn-soft)', border: 'var(--border)' },
  error: { label: 'ERROR', color: 'var(--loss)', bg: 'var(--loss-soft)', border: 'var(--loss-border)' },
};

const cardStyle = {
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--r-xl)',
  padding: '20px',
  boxShadow: 'var(--shadow-sm)',
};

const labelStyle = {
  fontSize: '0.7rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  color: 'var(--text-tertiary)',
};

const monoInputStyle = {
  width: '100%',
  fontFamily: 'var(--font-mono)',
  fontSize: '0.78rem',
  padding: '9px 12px',
  borderRadius: 'var(--r-md)',
  background: 'var(--bg-tertiary)',
  border: '1px solid var(--border-mid)',
  color: 'var(--text-primary)',
  outline: 'none',
};

const btnSecondaryStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '8px 13px',
  borderRadius: 'var(--r-md)',
  border: '1px solid var(--border-mid)',
  background: 'var(--bg-tertiary)',
  color: 'var(--text-primary)',
  fontSize: '0.78rem',
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'all var(--t-fast)',
};

const btnPrimaryStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '9px 16px',
  borderRadius: 'var(--r-md)',
  border: 'none',
  background: 'var(--accent)',
  color: '#fff',
  fontSize: '0.8rem',
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'all var(--t-fast)',
};

export default function MT5Bridge() {
  const { user } = useAuth();
  const { fetchTrades, fetchAnalytics, importTrades } = useTrades();

  const [activeTab, setActiveTab] = useState('connect');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showCredentials, setShowCredentials] = useState(false);

  const [config, setConfig] = useState(null);
  const [accountsList, setAccountsList] = useState([]);
  const [logs, setLogs] = useState([]);
  const [syncedTrades, setSyncedTrades] = useState([]);

  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [testingPing, setTestingPing] = useState(false);
  const [downloadingEa, setDownloadingEa] = useState(false);
  const [copyingEa, setCopyingEa] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');

  // Trades filter state
  const [tradeSearch, setTradeSearch] = useState('');
  const [tradeFilter, setTradeFilter] = useState('All');

  // Logs state
  const [autoRefreshLogs, setAutoRefreshLogs] = useState(true);
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);

  // Webhook Tester state
  const [webhookPayload, setWebhookPayload] = useState(buildSamplePayload);
  const [sendingWebhook, setSendingWebhook] = useState(false);
  const [webhookResponse, setWebhookResponse] = useState(null);

  // CSV Import state
  const [csvStatus, setCsvStatus] = useState(null);
  const [csvMessage, setCsvMessage] = useState('');

  // Inline banner feedback
  const [banner, setBanner] = useState(null);
  const notify = useCallback((type, text) => {
    setBanner({ type, text });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadAll = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    try {
      const [cfgRes, accRes, logsRes, tradesRes] = await Promise.all([
        mt5Api.bridgeConfig(),
        accountsApi.list().catch(() => []),
        mt5Api.bridgeLogs(60).catch(() => ({ logs: [] })),
        mt5Api.bridgeTrades(5000).catch(() => ({ trades: [] })),
      ]);
      setConfig(cfgRes);
      setSelectedAccountId(cfgRes?.accountId ? String(cfgRes.accountId) : '');
      setAccountsList(Array.isArray(accRes) ? accRes : accRes?.accounts || []);
      setLogs(logsRes?.logs || []);
      setSyncedTrades(tradesRes?.trades || []);
    } catch (err) {
      notify('error', err.message || 'Failed to load MT5 Bridge.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [notify]);

  useEffect(() => {
    loadAll(true);
  }, [loadAll]);

  useEffect(() => {
    if (!autoRefreshLogs) return;
    const id = setInterval(() => loadAll(false), 15000);
    return () => clearInterval(id);
  }, [autoRefreshLogs, loadAll]);

  const handleCopy = async (key, value) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 2000);
    } catch {
      notify('error', 'Clipboard copy blocked by browser.');
    }
  };

  const handleSaveConfig = async (overrides = {}) => {
    setSavingConfig(true);
    try {
      const payload = {
        accountId: overrides.accountId !== undefined
          ? overrides.accountId
          : (selectedAccountId ? Number(selectedAccountId) : null),
        autoSyncEnabled: overrides.autoSyncEnabled !== undefined
          ? overrides.autoSyncEnabled
          : config?.autoSyncEnabled,
      };
      const updated = await mt5Api.updateBridgeConfig(payload);
      setConfig(updated);
      setSelectedAccountId(updated.accountId ? String(updated.accountId) : '');
      notify('success', 'Bridge settings saved.');
    } catch (err) {
      notify('error', err.message || 'Failed to save settings.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRotateToken = async () => {
    setRotating(true);
    try {
      const updated = await mt5Api.rotateBridgeToken();
      setConfig(updated);
      setConfirmRotate(false);
      setShowToken(true);
      notify('success', 'Token rotated. Re-download the EA file so it uses the new token.');
      const logsRes = await mt5Api.bridgeLogs(60).catch(() => null);
      if (logsRes) setLogs(logsRes.logs || []);
    } catch (err) {
      notify('error', err.message || 'Failed to rotate token.');
    } finally {
      setRotating(false);
    }
  };

  const handleTestPing = async () => {
    setTestingPing(true);
    try {
      const res = await mt5Api.testBridge();
      notify('success', res.message || 'Bridge pipeline ready.');
      const logsRes = await mt5Api.bridgeLogs(60).catch(() => null);
      if (logsRes) setLogs(logsRes.logs || []);
    } catch (err) {
      notify('error', err.message || 'Bridge test failed.');
    } finally {
      setTestingPing(false);
    }
  };

  const handleDownloadEa = async () => {
    setDownloadingEa(true);
    try {
      const scriptText = await mt5Api.downloadEaScript();
      const blob = new Blob([scriptText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'TradingJournal_MT5_Bridge.mq5';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify('success', 'Downloaded TradingJournal_MT5_Bridge.mq5 (v3.1 — syncs all history & live closes).');
    } catch (err) {
      notify('error', err.message || 'Failed to download EA script.');
    } finally {
      setDownloadingEa(false);
    }
  };

  const handleCopyEaSource = async () => {
    setCopyingEa(true);
    try {
      const scriptText = await mt5Api.downloadEaScript();
      await navigator.clipboard.writeText(scriptText);
      notify('success', 'MQL5 EA source copied to clipboard.');
    } catch (err) {
      notify('error', err.message || 'Failed to copy EA source.');
    } finally {
      setCopyingEa(false);
    }
  };

  const handleClearLogs = async () => {
    try {
      await mt5Api.clearBridgeLogs();
      setLogs([]);
      setConfirmClearLogs(false);
      notify('success', 'Logs cleared.');
    } catch (err) {
      notify('error', err.message || 'Failed to clear logs.');
    }
  };

  const handleSendWebhookTest = async () => {
    let parsed;
    try {
      parsed = JSON.parse(webhookPayload);
    } catch (err) {
      setWebhookResponse({ ok: false, status: 'Invalid JSON', body: { error: err.message } });
      return;
    }

    setSendingWebhook(true);
    setWebhookResponse(null);
    const start = Date.now();
    try {
      const res = await mt5Api.sendWebhookTest(config?.apiToken, parsed);
      setWebhookResponse({ ok: true, status: 200, latencyMs: Date.now() - start, body: res });
      notify('success', res.message || 'Webhook processed.');
      await Promise.all([loadAll(false), fetchTrades?.(), fetchAnalytics?.()]);
    } catch (err) {
      setWebhookResponse({ ok: false, status: 'Error', latencyMs: Date.now() - start, body: { error: err.message } });
      notify('error', err.message || 'Webhook request failed.');
    } finally {
      setSendingWebhook(false);
    }
  };

  const handleRandomTicket = () => {
    try {
      const obj = JSON.parse(webhookPayload);
      obj.ticket = String(Math.floor(10000000 + Math.random() * 89999999));
      obj.exitTime = new Date().toISOString();
      setWebhookPayload(JSON.stringify(obj, null, 2));
    } catch {
      setWebhookPayload(buildSamplePayload());
    }
  };

  const handleCsvUpload = async (file) => {
    if (!file) return;
    if (user?.isGuest) {
      notify('error', 'Cannot import trades in Showcase mode.');
      return;
    }
    setCsvStatus('loading');
    setCsvMessage('Parsing MT5 CSV report...');
    try {
      const parsed = await parseMT5CSV(file);
      if (!parsed.length) {
        setCsvStatus('error');
        setCsvMessage('No valid closed trades found in this file.');
        return;
      }
      setCsvMessage(`Importing ${parsed.length} trades...`);
      await importTrades(parsed);
      setCsvStatus('success');
      setCsvMessage(`Imported ${parsed.length} trades from ${file.name}.`);
      await Promise.all([loadAll(false), fetchTrades?.(), fetchAnalytics?.()]);
    } catch (err) {
      setCsvStatus('error');
      setCsvMessage(err.message || 'Failed to parse CSV file.');
    }
  };

  const filteredTrades = useMemo(() => {
    const q = tradeSearch.trim().toLowerCase();
    return syncedTrades.filter((t) => {
      if (tradeFilter === 'Win' && !(Number(t.pnl) > 0)) return false;
      if (tradeFilter === 'Loss' && !(Number(t.pnl) < 0)) return false;
      if (tradeFilter === 'Long' && t.type !== 'Long') return false;
      if (tradeFilter === 'Short' && t.type !== 'Short') return false;
      if (q) {
        const hay = `${t.symbol || ''} ${t.mt5Ticket || ''} ${t.notes || ''} ${t.accountName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [syncedTrades, tradeSearch, tradeFilter]);

  const handleExportCsv = () => {
    const header = ['Ticket', 'Symbol', 'Side', 'Lots', 'Entry', 'Exit', 'Commission', 'PnL', 'ExitTime', 'Account'];
    const rows = filteredTrades.map((t) => [
      t.mt5Ticket || '',
      t.symbol || '',
      t.type || '',
      t.lotSize ?? '',
      t.entryPrice ?? '',
      t.exitPrice ?? '',
      t.commission ?? 0,
      t.pnl ?? 0,
      t.exitTime || t.entryTime || '',
      `"${String(t.accountName || '').replace(/"/g, '""')}"`,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mt5-trades-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const statusMeta = useMemo(() => {
    if (!config) return { label: 'Loading', color: 'var(--text-muted)', bg: 'var(--bg-tertiary)', icon: <Loader size={13} /> };
    if (!config.autoSyncEnabled) {
      return { label: 'Paused', color: 'var(--warn)', bg: 'var(--warn-soft)', icon: <Pause size={13} /> };
    }
    if (config.online) {
      return { label: 'Connected', color: 'var(--profit)', bg: 'var(--profit-soft)', icon: <Wifi size={13} /> };
    }
    return { label: 'Waiting for MT5', color: 'var(--info)', bg: 'var(--info-soft)', icon: <WifiOff size={13} /> };
  }, [config]);

  const totalSyncedNetPnl = useMemo(
    () => syncedTrades.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0),
    [syncedTrades]
  );

  const maskedToken = config?.apiToken
    ? showToken
      ? config.apiToken
      : `${config.apiToken.slice(0, 11)}${'•'.repeat(24)}${config.apiToken.slice(-4)}`
    : '';

  const linkedAccount = accountsList.find((a) => String(a.id) === String(config?.accountId || ''));

  const tabs = [
    { id: 'connect', label: 'Connect MT5', icon: <Wifi size={14} /> },
    { id: 'trades', label: `Synced Trades (${syncedTrades.length})`, icon: <Activity size={14} /> },
    { id: 'logs', label: `Logs (${logs.length})`, icon: <Server size={14} /> },
    { id: 'tools', label: 'Test & CSV Import', icon: <Terminal size={14} /> },
  ];

  if (loading) {
    return (
      <div style={{ padding: '48px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', color: 'var(--text-tertiary)' }}>
        <Loader size={24} style={{ animation: 'spin 1s linear infinite', color: 'var(--accent)' }} />
        <span style={{ fontSize: '0.85rem' }}>Loading MT5 Bridge...</span>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: '1120px', margin: '0 auto', paddingBottom: '36px' }}>
      {/* Clean Header */}
      <div style={{ ...cardStyle, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div style={{
            width: '44px', height: '44px', borderRadius: 'var(--r-lg)',
            background: 'var(--accent-soft)', border: '1px solid var(--border-accent)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent)',
          }}>
            <Wifi size={20} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h1 style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}>
                MT5 Bridge
              </h1>
              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: '6px',
                padding: '3px 10px', borderRadius: 'var(--r-full)',
                fontSize: '0.7rem', fontWeight: 700,
                color: statusMeta.color, background: statusMeta.bg,
                border: '1px solid var(--border)',
              }}>
                {statusMeta.icon}
                {statusMeta.label}
              </span>
            </div>
            <p style={{ margin: '3px 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              Automatically brings all past and live MetaTrader 5 trades straight into your journal with no duplicates.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button style={btnSecondaryStyle} onClick={() => loadAll(false)} disabled={refreshing}>
            <RefreshCw size={14} style={{ animation: refreshing ? 'spin 1s linear infinite' : 'none' }} />
            Refresh
          </button>
          <button style={btnPrimaryStyle} onClick={handleDownloadEa} disabled={downloadingEa}>
            {downloadingEa ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Download size={14} />}
            Download MT5 Bridge (.mq5)
          </button>
        </div>
      </div>

      {/* Honest Local Mode notice */}
      {config?.localMode && (
        <div style={{
          padding: '10px 14px', borderRadius: 'var(--r-md)',
          display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
          fontSize: '0.78rem', color: 'var(--warn)',
          background: 'var(--warn-soft)', border: '1px solid var(--border)',
        }}>
          <Database size={15} style={{ flexShrink: 0 }} />
          <span>
            You are viewing <strong>Local Browser Mode</strong> (offline). Live MetaTrader 5 webhooks require your backend server — run your server locally or open{' '}
            <a href="https://trading-journal-kappa-eight.vercel.app/#/mt5-bridge" style={{ color: 'var(--accent)', fontWeight: 600 }}>
              trading-journal-kappa-eight.vercel.app
            </a>.
          </span>
        </div>
      )}

      {/* Feedback Banner */}
      <AnimatePresence>
        {banner && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            style={{
              padding: '10px 14px',
              borderRadius: 'var(--r-md)',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '0.8rem',
              fontWeight: 500,
              color: banner.type === 'error' ? 'var(--loss)' : 'var(--profit)',
              background: banner.type === 'error' ? 'var(--loss-soft)' : 'var(--profit-soft)',
              border: `1px solid ${banner.type === 'error' ? 'var(--loss-border)' : 'var(--profit-border)'}`,
            }}
          >
            {banner.type === 'error' ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
            <span>{banner.text}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 4 Compact Status Metrics */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
        <div style={cardStyle}>
          <div style={labelStyle}>Last Heartbeat</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '6px' }}>
            {formatRelativeTime(config?.lastHeartbeatAt)}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: '3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {config?.lastServer ? `${config.lastServer}${config.lastAccountLogin ? ` (#${config.lastAccountLogin})` : ''}` : 'No MT5 terminal connected yet'}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={labelStyle}>Trades Synced</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', marginTop: '6px' }}>
            {syncedTrades.length}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: '3px' }}>
            Last sync: {formatRelativeTime(config?.lastSyncAt)}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={labelStyle}>Equity / Balance</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', marginTop: '6px' }}>
            {config?.lastEquity !== null && config?.lastEquity !== undefined
              ? formatMoney(config.lastEquity, config.lastCurrency)
              : linkedAccount
                ? formatMoney(linkedAccount.currentBalance ?? linkedAccount.startingBalance, linkedAccount.currency)
                : '—'}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: '3px' }}>
            {config?.lastBalance !== null && config?.lastBalance !== undefined
              ? `Bal ${formatMoney(config.lastBalance, config.lastCurrency)} • ${config.lastOpenPositions || 0} open`
              : linkedAccount
                ? linkedAccount.accountName
                : 'Link an account below'}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={labelStyle}>MT5 Net P&amp;L</div>
          <div style={{
            fontSize: '1.15rem',
            fontWeight: 700,
            fontFamily: 'var(--font-mono)',
            color: totalSyncedNetPnl > 0 ? 'var(--profit)' : totalSyncedNetPnl < 0 ? 'var(--loss)' : 'var(--text-primary)',
            marginTop: '6px',
          }}>
            {totalSyncedNetPnl >= 0 ? '+' : ''}{formatMoney(totalSyncedNetPnl)}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: '3px' }}>
            {syncedTrades.length} closed deal{syncedTrades.length === 1 ? '' : 's'}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', borderBottom: '1px solid var(--border)', paddingBottom: '10px' }}>
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '7px 14px',
                borderRadius: 'var(--r-md)',
                border: active ? '1px solid var(--border-accent)' : '1px solid transparent',
                background: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-secondary)',
                fontSize: '0.8rem',
                fontWeight: active ? 700 : 500,
                cursor: 'pointer',
              }}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ─── TAB 1: CONNECT MT5 (NEAT 3-STEP FLOW) ─── */}
      {activeTab === 'connect' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '14px' }}>
            {/* Step 1 */}
            <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{
                  width: '26px', height: '26px', borderRadius: 'var(--r-full)',
                  background: 'var(--accent)', color: '#fff',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: '0.78rem', fontWeight: 800, flexShrink: 0,
                }}>1</span>
                <h2 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Choose Journal Account
                </h2>
              </div>

              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Pick which account receives your MT5 trades. You can pause or resume syncing anytime.
              </p>

              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                style={{ ...monoInputStyle, fontFamily: 'inherit' }}
              >
                <option value="">Unassigned (general journal)</option>
                {accountsList.map((acc) => (
                  <option key={acc.id} value={String(acc.id)}>
                    {acc.accountName} ({acc.accountType})
                  </option>
                ))}
              </select>

              <div style={{ display: 'flex', gap: '8px', marginTop: 'auto', flexWrap: 'wrap' }}>
                <button style={{ ...btnPrimaryStyle, flex: 1, justifyContent: 'center' }} onClick={() => handleSaveConfig()} disabled={savingConfig}>
                  {savingConfig ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Check size={14} />}
                  Save Account
                </button>
                <button
                  style={{ ...btnSecondaryStyle, color: config?.autoSyncEnabled ? 'var(--warn)' : 'var(--profit)' }}
                  onClick={() => handleSaveConfig({ autoSyncEnabled: !config?.autoSyncEnabled })}
                  disabled={savingConfig}
                >
                  {config?.autoSyncEnabled ? <Pause size={14} /> : <Play size={14} />}
                  {config?.autoSyncEnabled ? 'Pause' : 'Resume'}
                </button>
              </div>
            </div>

            {/* Step 2 */}
            <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{
                  width: '26px', height: '26px', borderRadius: 'var(--r-full)',
                  background: 'var(--accent)', color: '#fff',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: '0.78rem', fontWeight: 800, flexShrink: 0,
                }}>2</span>
                <h2 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Download &amp; Whitelist URL
                </h2>
              </div>

              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Your EA file already contains your token &amp; URL and uploads <strong>all MT5 history</strong> on startup in batches.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                <span style={labelStyle}>Add this URL in MT5 → Tools → Options → Expert Advisors</span>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input readOnly value={config?.origin || ''} style={monoInputStyle} />
                  <button style={btnSecondaryStyle} onClick={() => handleCopy('origin', config?.origin)} title="Copy URL">
                    {copiedKey === 'origin' ? <Check size={14} style={{ color: 'var(--profit)' }} /> : <Copy size={14} />}
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px', marginTop: 'auto', flexWrap: 'wrap' }}>
                <button style={{ ...btnPrimaryStyle, flex: 1, justifyContent: 'center' }} onClick={handleDownloadEa} disabled={downloadingEa}>
                  {downloadingEa ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Download size={14} />}
                  Download .mq5
                </button>
                <button style={btnSecondaryStyle} onClick={handleCopyEaSource} disabled={copyingEa} title="Copy MQL5 Source">
                  {copyingEa ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Code size={14} />}
                  Copy
                </button>
              </div>
            </div>

            {/* Step 3 */}
            <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{
                  width: '26px', height: '26px', borderRadius: 'var(--r-full)',
                  background: 'var(--accent)', color: '#fff',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: '0.78rem', fontWeight: 800, flexShrink: 0,
                }}>3</span>
                <h2 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Attach in MetaTrader 5
                </h2>
              </div>

              <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.75 }}>
                <li>Copy file into <code style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem' }}>MQL5\Experts\</code></li>
                <li>Open in MetaEditor (<strong style={{ color: 'var(--text-primary)' }}>F4</strong>) → Compile (<strong style={{ color: 'var(--text-primary)' }}>F7</strong>)</li>
                <li>Drag onto any chart &amp; turn ON <strong style={{ color: 'var(--text-primary)' }}>Algo Trading</strong></li>
              </ul>

              <div style={{ display: 'flex', gap: '8px', marginTop: 'auto', flexWrap: 'wrap' }}>
                <button style={{ ...btnSecondaryStyle, flex: 1, justifyContent: 'center' }} onClick={handleTestPing} disabled={testingPing}>
                  {testingPing ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Zap size={14} />}
                  Test Server Pipeline
                </button>
              </div>
            </div>
          </div>

          {/* Collapsible Credentials Drawer (keeps default screen extra neat) */}
          <div style={{ ...cardStyle, padding: '14px 20px' }}>
            <button
              onClick={() => setShowCredentials((v) => !v)}
              style={{
                width: '100%', background: 'none', border: 'none', padding: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                cursor: 'pointer', color: 'var(--text-primary)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.86rem', fontWeight: 700 }}>
                <KeyRound size={15} style={{ color: 'var(--accent)' }} />
                Manual Webhook URL &amp; Personal API Token
              </div>
              {showCredentials ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            {showCredentials && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '14px', paddingTop: '14px', borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                    <span style={labelStyle}>Closed Deals Webhook</span>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <input readOnly value={config?.webhookUrl || ''} style={monoInputStyle} />
                      <button style={btnSecondaryStyle} onClick={() => handleCopy('webhook', config?.webhookUrl)}>
                        {copiedKey === 'webhook' ? <Check size={14} style={{ color: 'var(--profit)' }} /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                    <span style={labelStyle}>Heartbeat Endpoint</span>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <input readOnly value={config?.heartbeatUrl || ''} style={monoInputStyle} />
                      <button style={btnSecondaryStyle} onClick={() => handleCopy('heartbeat', config?.heartbeatUrl)}>
                        {copiedKey === 'heartbeat' ? <Check size={14} style={{ color: 'var(--profit)' }} /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={labelStyle}>Personal API Token (Header: X-MT5-Token)</span>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input readOnly value={maskedToken} style={monoInputStyle} />
                    <button style={btnSecondaryStyle} onClick={() => setShowToken((v) => !v)} title={showToken ? 'Hide' : 'Reveal'}>
                      {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                    <button style={btnSecondaryStyle} onClick={() => handleCopy('token', config?.apiToken)} title="Copy token">
                      {copiedKey === 'token' ? <Check size={14} style={{ color: 'var(--profit)' }} /> : <Copy size={14} />}
                    </button>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginTop: '2px' }}>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>
                      Rotating invalidates the old token immediately.
                    </span>
                    {!confirmRotate ? (
                      <button
                        onClick={() => setConfirmRotate(true)}
                        style={{
                          background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                          fontSize: '0.72rem', fontWeight: 600, color: 'var(--warn)',
                          display: 'inline-flex', alignItems: 'center', gap: '4px',
                        }}
                      >
                        <RotateCcw size={12} /> Rotate Token
                      </button>
                    ) : (
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button
                          onClick={handleRotateToken}
                          disabled={rotating}
                          style={{ ...btnPrimaryStyle, background: 'var(--warn)', color: '#111', padding: '4px 10px', fontSize: '0.72rem' }}
                        >
                          {rotating ? 'Rotating...' : 'Confirm'}
                        </button>
                        <button onClick={() => setConfirmRotate(false)} style={{ ...btnSecondaryStyle, padding: '4px 10px', fontSize: '0.72rem' }}>
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── TAB 2: SYNCED TRADES ─── */}
      {activeTab === 'trades' && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', flex: '1 1 240px', maxWidth: '340px', position: 'relative' }}>
              <Search size={14} style={{ position: 'absolute', left: '10px', color: 'var(--text-tertiary)' }} />
              <input
                value={tradeSearch}
                onChange={(e) => setTradeSearch(e.target.value)}
                placeholder="Search symbol, ticket, account..."
                style={{ ...monoInputStyle, fontFamily: 'inherit', paddingLeft: '32px' }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              {['All', 'Win', 'Loss', 'Long', 'Short'].map((f) => (
                <button
                  key={f}
                  onClick={() => setTradeFilter(f)}
                  style={{
                    padding: '6px 11px',
                    borderRadius: 'var(--r-full)',
                    border: tradeFilter === f ? '1px solid var(--border-accent)' : '1px solid var(--border)',
                    background: tradeFilter === f ? 'var(--accent-soft)' : 'var(--bg-tertiary)',
                    color: tradeFilter === f ? 'var(--accent)' : 'var(--text-secondary)',
                    fontSize: '0.73rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {f}
                </button>
              ))}
              <button style={btnSecondaryStyle} onClick={handleExportCsv} disabled={!filteredTrades.length}>
                <Download size={13} /> Export
              </button>
            </div>
          </div>

          {filteredTrades.length === 0 ? (
            <div style={{ padding: '44px 16px', textAlign: 'center', color: 'var(--text-tertiary)' }}>
              <Activity size={26} style={{ opacity: 0.45, marginBottom: '10px' }} />
              <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)' }}>No synced MT5 trades yet</div>
              <p style={{ fontSize: '0.78rem', margin: '6px auto 14px', maxWidth: '380px' }}>
                Connect the MT5 Bridge EA to sync all historical and live trades automatically.
              </p>
              <button style={btnPrimaryStyle} onClick={() => setActiveTab('connect')}>Open Connect Guide</button>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.79rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-tertiary)' }}>
                    <th style={{ padding: '10px 8px', fontWeight: 600 }}>Ticket</th>
                    <th style={{ padding: '10px 8px', fontWeight: 600 }}>Closed</th>
                    <th style={{ padding: '10px 8px', fontWeight: 600 }}>Symbol</th>
                    <th style={{ padding: '10px 8px', fontWeight: 600 }}>Side</th>
                    <th style={{ padding: '10px 8px', fontWeight: 600 }}>Lots</th>
                    <th style={{ padding: '10px 8px', fontWeight: 600 }}>Entry → Exit</th>
                    <th style={{ padding: '10px 8px', fontWeight: 600 }}>Comm.</th>
                    <th style={{ padding: '10px 8px', fontWeight: 600, textAlign: 'right' }}>P&amp;L</th>
                    <th style={{ padding: '10px 8px', fontWeight: 600 }}>Account</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTrades.map((t) => {
                    const pnl = Number(t.pnl) || 0;
                    const dp = t.symbol?.includes('JPY') ? 3 : t.symbol?.includes('XAU') ? 2 : 5;
                    return (
                      <tr key={t.id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                          {t.mt5Ticket ? `#${t.mt5Ticket}` : '—'}
                        </td>
                        <td style={{ padding: '10px 8px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                          {formatDateTime(t.exitTime || t.entryTime)}
                        </td>
                        <td style={{ padding: '10px 8px', fontWeight: 700, color: 'var(--text-primary)' }}>{t.symbol}</td>
                        <td style={{ padding: '10px 8px' }}>
                          <span style={{
                            padding: '2px 8px', borderRadius: 'var(--r-full)', fontSize: '0.69rem', fontWeight: 700,
                            color: t.type === 'Long' ? 'var(--profit)' : 'var(--loss)',
                            background: t.type === 'Long' ? 'var(--profit-soft)' : 'var(--loss-soft)',
                          }}>
                            {t.type}
                          </span>
                        </td>
                        <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)' }}>{Number(t.lotSize || 0).toFixed(2)}</td>
                        <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                          {Number(t.entryPrice || 0).toFixed(dp)} → {Number(t.exitPrice || 0).toFixed(dp)}
                        </td>
                        <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
                          {formatMoney(t.commission || 0)}
                        </td>
                        <td style={{
                          padding: '10px 8px', fontFamily: 'var(--font-mono)', fontWeight: 700, textAlign: 'right',
                          color: pnl > 0 ? 'var(--profit)' : pnl < 0 ? 'var(--loss)' : 'var(--text-primary)',
                        }}>
                          {pnl > 0 ? '+' : ''}{formatMoney(pnl)}
                        </td>
                        <td style={{ padding: '10px 8px', color: 'var(--text-tertiary)' }}>{t.accountName || 'Unassigned'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ─── TAB 3: SYNC LOGS ─── */}
      {activeTab === 'logs' && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Clock size={16} style={{ color: 'var(--accent)' }} />
              <h2 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>Sync Activity</h2>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                style={{ ...btnSecondaryStyle, color: autoRefreshLogs ? 'var(--profit)' : 'var(--text-secondary)' }}
                onClick={() => setAutoRefreshLogs((v) => !v)}
              >
                <RefreshCw size={13} />
                Live: {autoRefreshLogs ? 'On' : 'Off'}
              </button>
              {!confirmClearLogs ? (
                <button style={{ ...btnSecondaryStyle, color: 'var(--loss)' }} onClick={() => setConfirmClearLogs(true)} disabled={!logs.length}>
                  <Trash2 size={13} /> Clear
                </button>
              ) : (
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button style={{ ...btnPrimaryStyle, background: 'var(--loss)', padding: '6px 12px', fontSize: '0.73rem' }} onClick={handleClearLogs}>
                    Confirm
                  </button>
                  <button style={{ ...btnSecondaryStyle, padding: '6px 10px', fontSize: '0.73rem' }} onClick={() => setConfirmClearLogs(false)}>
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          {logs.length === 0 ? (
            <div style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: '0.82rem' }}>
              No sync activity yet.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {logs.map((entry) => {
                const meta = LOG_META[entry.event_type] || {
                  label: String(entry.event_type || 'EVENT').toUpperCase(),
                  color: 'var(--text-secondary)',
                  bg: 'var(--bg-tertiary)',
                  border: 'var(--border)',
                };
                return (
                  <div
                    key={entry.id}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      gap: '12px', flexWrap: 'wrap', padding: '10px 12px',
                      borderRadius: 'var(--r-md)', background: 'var(--bg-tertiary)', border: '1px solid var(--border)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 280px', minWidth: 0 }}>
                      <span style={{
                        padding: '2px 8px', borderRadius: 'var(--r-full)',
                        fontSize: '0.65rem', fontWeight: 700, fontFamily: 'var(--font-mono)',
                        color: meta.color, background: meta.bg, border: `1px solid ${meta.border}`, flexShrink: 0,
                      }}>
                        {meta.label}
                      </span>
                      {entry.symbol && <span style={{ fontSize: '0.74rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{entry.symbol}</span>}
                      {entry.ticket && <span style={{ fontSize: '0.72rem', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>#{entry.ticket}</span>}
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{entry.message}</span>
                    </div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
                      {formatDateTime(entry.created_at)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ─── TAB 4: TEST & CSV IMPORT ─── */}
      {activeTab === 'tools' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '16px' }}>
          {/* CSV Import */}
          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Import MT5 History CSV
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Quick fallback: MT5 → Terminal → History → Right-click → Report → CSV.
              </p>
            </div>

            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleCsvUpload(e.dataTransfer.files?.[0]);
              }}
              style={{
                border: '2px dashed var(--border-mid)', borderRadius: 'var(--r-lg)',
                padding: '34px 18px', display: 'flex', flexDirection: 'column',
                alignItems: 'center', gap: '8px', cursor: 'pointer',
                background: 'var(--bg-tertiary)', textAlign: 'center',
              }}
            >
              <input
                type="file"
                accept=".csv,.tsv,.txt"
                style={{ display: 'none' }}
                onChange={(e) => handleCsvUpload(e.target.files?.[0])}
                disabled={csvStatus === 'loading'}
              />
              {csvStatus === 'loading'
                ? <Loader size={26} style={{ color: 'var(--accent)', animation: 'spin 1s linear infinite' }} />
                : <Upload size={26} style={{ color: 'var(--accent)' }} />}
              <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                {csvStatus === 'loading' ? 'Importing...' : 'Drop MT5 CSV here or click to browse'}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>
                Supports comma or tab-separated reports
              </div>
            </label>

            {csvStatus && csvStatus !== 'loading' && (
              <div style={{
                padding: '10px 12px', borderRadius: 'var(--r-md)',
                display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.78rem',
                color: csvStatus === 'error' ? 'var(--loss)' : 'var(--profit)',
                background: csvStatus === 'error' ? 'var(--loss-soft)' : 'var(--profit-soft)',
                border: `1px solid ${csvStatus === 'error' ? 'var(--loss-border)' : 'var(--profit-border)'}`,
              }}>
                {csvStatus === 'success' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                <span>{csvMessage}</span>
              </div>
            )}
          </div>

          {/* Manual Webhook Test */}
          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
              <h2 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Test Webhook Payload
              </h2>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button style={{ ...btnSecondaryStyle, padding: '5px 10px', fontSize: '0.72rem' }} onClick={handleRandomTicket}>
                  Random Ticket
                </button>
                <button style={{ ...btnSecondaryStyle, padding: '5px 10px', fontSize: '0.72rem' }} onClick={() => setWebhookPayload(buildSamplePayload())}>
                  Reset
                </button>
              </div>
            </div>

            <textarea
              value={webhookPayload}
              onChange={(e) => setWebhookPayload(e.target.value)}
              rows={11}
              spellCheck={false}
              style={{ ...monoInputStyle, resize: 'vertical', lineHeight: 1.4, fontSize: '0.73rem' }}
            />

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>
                Re-send the same ticket to verify duplicate protection.
              </span>
              <button style={btnPrimaryStyle} onClick={handleSendWebhookTest} disabled={sendingWebhook}>
                {sendingWebhook ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={14} />}
                Send Deal
              </button>
            </div>

            {webhookResponse && (
              <pre style={{
                ...monoInputStyle,
                margin: 0, fontSize: '0.72rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                borderColor: webhookResponse.ok ? 'var(--profit-border)' : 'var(--loss-border)',
              }}>
                {JSON.stringify(webhookResponse.body, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
