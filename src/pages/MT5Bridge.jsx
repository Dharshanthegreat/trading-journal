import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Wifi, WifiOff, RefreshCw, Download, Copy, Check, Eye, EyeOff,
  Shield, Terminal, Activity, Pause, Play, KeyRound, Send, Trash2,
  Upload, AlertTriangle, CheckCircle2, Clock, Search, Server,
  Code, Loader, Info, Zap, RotateCcw, Database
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
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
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
  const ticket = String(Math.floor(10000000 + Math.random() * 89999999));
  return JSON.stringify(
    {
      ticket,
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
  duplicate_skipped: { label: 'DUPLICATE', color: 'var(--warn)', bg: 'var(--warn-soft)', border: 'var(--border)' },
  heartbeat: { label: 'HEARTBEAT', color: 'var(--info)', bg: 'var(--info-soft)', border: 'var(--border)' },
  test_ping: { label: 'SELF-TEST', color: 'var(--accent)', bg: 'var(--accent-soft)', border: 'var(--border-accent)' },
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
  fontSize: '0.72rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  color: 'var(--text-tertiary)',
};

const monoInputStyle = {
  width: '100%',
  fontFamily: 'var(--font-mono)',
  fontSize: '0.78rem',
  padding: '10px 12px',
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
  padding: '8px 15px',
  borderRadius: 'var(--r-md)',
  border: 'none',
  background: 'var(--accent)',
  color: '#fff',
  fontSize: '0.78rem',
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'all var(--t-fast)',
};

export default function MT5Bridge() {
  const { user } = useAuth();
  const { fetchTrades, fetchAnalytics, importTrades } = useTrades();

  const [activeTab, setActiveTab] = useState('setup');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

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
        mt5Api.bridgeTrades(150).catch(() => ({ trades: [] })),
      ]);
      setConfig(cfgRes);
      setSelectedAccountId(cfgRes?.accountId ? String(cfgRes.accountId) : '');
      const normalizedAccounts = Array.isArray(accRes) ? accRes : accRes?.accounts || [];
      setAccountsList(normalizedAccounts);
      setLogs(logsRes?.logs || []);
      setSyncedTrades(tradesRes?.trades || []);
    } catch (err) {
      notify('error', err.message || 'Failed to load MT5 Bridge data.');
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
    const id = setInterval(() => {
      loadAll(false);
    }, 15000);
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
      notify('success', 'MT5 Bridge settings saved.');
    } catch (err) {
      notify('error', err.message || 'Failed to save bridge settings.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleToggleAutoSync = async () => {
    if (!config) return;
    await handleSaveConfig({ autoSyncEnabled: !config.autoSyncEnabled });
  };

  const handleRotateToken = async () => {
    setRotating(true);
    try {
      const updated = await mt5Api.rotateBridgeToken();
      setConfig(updated);
      setConfirmRotate(false);
      setShowToken(true);
      notify('success', 'New API token generated. Update InpApiToken in your MT5 EA.');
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
      notify('success', res.message || 'Bridge self-test passed.');
      const logsRes = await mt5Api.bridgeLogs(60).catch(() => null);
      if (logsRes) setLogs(logsRes.logs || []);
    } catch (err) {
      notify('error', err.message || 'Bridge self-test failed.');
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
      notify('success', 'Downloaded TradingJournal_MT5_Bridge.mq5 pre-configured with your URL & token.');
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
      notify('success', 'MQL5 Expert Advisor source copied to clipboard.');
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
      notify('success', 'Bridge activity logs cleared.');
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
      notify('success', res.message || 'Webhook processed successfully.');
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
        setCsvMessage('No valid closed trades detected in this CSV.');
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
    a.download = `mt5-bridge-trades-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const statusMeta = useMemo(() => {
    if (!config) return { label: 'Loading', color: 'var(--text-muted)', bg: 'var(--bg-tertiary)', icon: <Loader size={13} /> };
    if (!config.autoSyncEnabled) {
      return { label: 'Sync Paused', color: 'var(--warn)', bg: 'var(--warn-soft)', icon: <Pause size={13} /> };
    }
    if (config.online) {
      return { label: 'EA Online', color: 'var(--profit)', bg: 'var(--profit-soft)', icon: <Wifi size={13} /> };
    }
    return { label: 'Waiting for EA', color: 'var(--info)', bg: 'var(--info-soft)', icon: <WifiOff size={13} /> };
  }, [config]);

  const totalSyncedNetPnl = useMemo(
    () => syncedTrades.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0),
    [syncedTrades]
  );

  const maskedToken = config?.apiToken
    ? showToken
      ? config.apiToken
      : `${config.apiToken.slice(0, 11)}${'•'.repeat(26)}${config.apiToken.slice(-4)}`
    : '';

  const tabs = [
    { id: 'setup', label: 'Bridge Setup', icon: <Terminal size={14} /> },
    { id: 'trades', label: `Synced Trades (${syncedTrades.length})`, icon: <Activity size={14} /> },
    { id: 'logs', label: `Activity Logs (${logs.length})`, icon: <Server size={14} /> },
    { id: 'tester', label: 'Webhook Tester', icon: <Send size={14} /> },
    { id: 'csv', label: 'CSV Import', icon: <Upload size={14} /> },
  ];

  const linkedAccount = accountsList.find((a) => String(a.id) === String(config?.accountId || ''));

  if (loading) {
    return (
      <div style={{ padding: '48px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', color: 'var(--text-tertiary)' }}>
        <Loader size={24} style={{ animation: 'spin 1s linear infinite', color: 'var(--accent)' }} />
        <span style={{ fontSize: '0.85rem' }}>Loading MT5 Bridge configuration...</span>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '1240px', margin: '0 auto', paddingBottom: '32px' }}>
      {/* Header Banner */}
      <div style={{ ...cardStyle, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div style={{
            width: '46px', height: '46px', borderRadius: 'var(--r-lg)',
            background: 'var(--accent-soft)', border: '1px solid var(--border-accent)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent)',
          }}>
            <Wifi size={22} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h1 style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}>
                MetaTrader 5 Bridge
              </h1>
              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: '6px',
                padding: '4px 10px', borderRadius: 'var(--r-full)',
                fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.02em',
                color: statusMeta.color, background: statusMeta.bg,
                border: '1px solid var(--border)',
              }}>
                {statusMeta.icon}
                {statusMeta.label}
              </span>
              {config?.localMode && (
                <span style={{
                  display: 'inline-flex', alignItems: 'center', gap: '4px',
                  padding: '3px 8px', borderRadius: 'var(--r-full)',
                  fontSize: '0.68rem', fontWeight: 600,
                  color: 'var(--warn)', background: 'var(--warn-soft)',
                  border: '1px solid var(--border)',
                }}>
                  <Database size={11} /> Local Mode
                </span>
              )}
            </div>
            <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              Auto-sync closed MT5 deals and live account telemetry via Expert Advisor WebRequest webhooks with ticket deduplication.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            style={btnSecondaryStyle}
            onClick={handleTestPing}
            disabled={testingPing}
          >
            {testingPing ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Zap size={14} />}
            Test Ping
          </button>
          <button
            style={btnSecondaryStyle}
            onClick={() => loadAll(false)}
            disabled={refreshing}
          >
            <RefreshCw size={14} style={{ animation: refreshing ? 'spin 1s linear infinite' : 'none' }} />
            Refresh
          </button>
          <button
            style={btnPrimaryStyle}
            onClick={handleDownloadEa}
            disabled={downloadingEa}
          >
            {downloadingEa ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Download size={14} />}
            Download EA (.mq5)
          </button>
        </div>
      </div>

      {/* Inline Feedback Banner */}
      <AnimatePresence>
        {banner && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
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

      {/* KPI Row */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
        <div style={cardStyle}>
          <div style={labelStyle}>Last Heartbeat</div>
          <div style={{ fontSize: '1.2rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '6px' }}>
            {formatRelativeTime(config?.lastHeartbeatAt)}
          </div>
          <div style={{ fontSize: '0.73rem', color: 'var(--text-tertiary)', marginTop: '4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {config?.lastServer ? `${config.lastServer} ${config.lastAccountLogin ? `(#${config.lastAccountLogin})` : ''}` : 'Attach EA in MT5 to stream telemetry'}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={labelStyle}>Synced MT5 Deals</div>
          <div style={{ fontSize: '1.2rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', marginTop: '6px' }}>
            {syncedTrades.length}
          </div>
          <div style={{ fontSize: '0.73rem', color: 'var(--text-tertiary)', marginTop: '4px' }}>
            Last sync: {formatRelativeTime(config?.lastSyncAt)}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={labelStyle}>MT5 Balance / Equity</div>
          <div style={{ fontSize: '1.2rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', marginTop: '6px' }}>
            {config?.lastEquity !== null && config?.lastEquity !== undefined
              ? formatMoney(config.lastEquity, config.lastCurrency)
              : linkedAccount
                ? formatMoney(linkedAccount.currentBalance ?? linkedAccount.startingBalance, linkedAccount.currency)
                : '—'}
          </div>
          <div style={{ fontSize: '0.73rem', color: 'var(--text-tertiary)', marginTop: '4px' }}>
            {config?.lastBalance !== null && config?.lastBalance !== undefined
              ? `Balance ${formatMoney(config.lastBalance, config.lastCurrency)} • ${config.lastOpenPositions || 0} open`
              : linkedAccount
                ? `Linked: ${linkedAccount.accountName}`
                : 'No MT5 heartbeat or account linked yet'}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={labelStyle}>MT5 Net P&amp;L</div>
          <div style={{
            fontSize: '1.2rem',
            fontWeight: 700,
            fontFamily: 'var(--font-mono)',
            color: totalSyncedNetPnl > 0 ? 'var(--profit)' : totalSyncedNetPnl < 0 ? 'var(--loss)' : 'var(--text-primary)',
            marginTop: '6px',
          }}>
            {totalSyncedNetPnl >= 0 ? '+' : ''}{formatMoney(totalSyncedNetPnl)}
          </div>
          <div style={{ fontSize: '0.73rem', color: 'var(--text-tertiary)', marginTop: '4px' }}>
            Across {syncedTrades.length} synced trade{syncedTrades.length === 1 ? '' : 's'}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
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
                padding: '8px 14px',
                borderRadius: 'var(--r-md)',
                border: active ? '1px solid var(--border-accent)' : '1px solid transparent',
                background: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-secondary)',
                fontSize: '0.8rem',
                fontWeight: active ? 700 : 500,
                cursor: 'pointer',
                transition: 'all var(--t-fast)',
              }}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ─── TAB 1: BRIDGE SETUP ─── */}
      {activeTab === 'setup' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '16px' }}>
          {/* Credentials & Endpoints */}
          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <KeyRound size={16} style={{ color: 'var(--accent)' }} />
                <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Endpoints &amp; Bridge Token
                </h2>
              </div>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-tertiary)' }}>Header: X-MT5-Token</span>
            </div>

            {/* Webhook URL */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={labelStyle}>Closed Deals Webhook URL</span>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input readOnly value={config?.webhookUrl || ''} style={monoInputStyle} />
                <button style={btnSecondaryStyle} onClick={() => handleCopy('webhook', config?.webhookUrl)}>
                  {copiedKey === 'webhook' ? <Check size={14} style={{ color: 'var(--profit)' }} /> : <Copy size={14} />}
                </button>
              </div>
            </div>

            {/* Heartbeat URL */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={labelStyle}>Heartbeat Status URL</span>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input readOnly value={config?.heartbeatUrl || ''} style={monoInputStyle} />
                <button style={btnSecondaryStyle} onClick={() => handleCopy('heartbeat', config?.heartbeatUrl)}>
                  {copiedKey === 'heartbeat' ? <Check size={14} style={{ color: 'var(--profit)' }} /> : <Copy size={14} />}
                </button>
              </div>
            </div>

            {/* Personal API Token */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={labelStyle}>Personal MT5 Bridge API Token</span>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input readOnly value={maskedToken} style={monoInputStyle} />
                <button style={btnSecondaryStyle} onClick={() => setShowToken((v) => !v)} title={showToken ? 'Hide token' : 'Reveal token'}>
                  {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
                <button style={btnSecondaryStyle} onClick={() => handleCopy('token', config?.apiToken)} title="Copy token">
                  {copiedKey === 'token' ? <Check size={14} style={{ color: 'var(--profit)' }} /> : <Copy size={14} />}
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginTop: '2px' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>
                  Keep this token secret. Anyone with it can submit deals to your journal.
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
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <button
                      onClick={handleRotateToken}
                      disabled={rotating}
                      style={{ ...btnPrimaryStyle, background: 'var(--warn)', color: '#111', padding: '4px 10px', fontSize: '0.72rem' }}
                    >
                      {rotating ? 'Rotating...' : 'Confirm Rotate'}
                    </button>
                    <button
                      onClick={() => setConfirmRotate(false)}
                      style={{ ...btnSecondaryStyle, padding: '4px 10px', fontSize: '0.72rem' }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div style={{ height: '1px', background: 'var(--border)' }} />

            {/* Routing & Auto-sync settings */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={labelStyle}>Target Journal Account</span>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <select
                    value={selectedAccountId}
                    onChange={(e) => setSelectedAccountId(e.target.value)}
                    style={{ ...monoInputStyle, fontFamily: 'inherit', flex: '1 1 200px' }}
                  >
                    <option value="">Unassigned (no specific account)</option>
                    {accountsList.map((acc) => (
                      <option key={acc.id} value={String(acc.id)}>
                        {acc.accountName} ({acc.accountType}) — {formatMoney(acc.currentBalance ?? acc.startingBalance, acc.currency)}
                      </option>
                    ))}
                  </select>
                  <button
                    style={btnPrimaryStyle}
                    onClick={() => handleSaveConfig()}
                    disabled={savingConfig}
                  >
                    {savingConfig ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Check size={14} />}
                    Save
                  </button>
                </div>
              </div>

              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
                padding: '12px', borderRadius: 'var(--r-md)',
                background: 'var(--bg-tertiary)', border: '1px solid var(--border)',
              }}>
                <div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    Incoming Webhook Sync
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>
                    {config?.autoSyncEnabled
                      ? 'Closed MT5 deals are logged automatically and deduplicated by ticket.'
                      : 'Paused — incoming EA deals are ignored until resumed.'}
                  </div>
                </div>
                <button
                  style={{
                    ...btnSecondaryStyle,
                    color: config?.autoSyncEnabled ? 'var(--warn)' : 'var(--profit)',
                  }}
                  onClick={handleToggleAutoSync}
                  disabled={savingConfig}
                >
                  {config?.autoSyncEnabled ? <Pause size={14} /> : <Play size={14} />}
                  {config?.autoSyncEnabled ? 'Pause' : 'Resume'}
                </button>
              </div>
            </div>
          </div>

          {/* EA Script & Setup Guide */}
          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Shield size={16} style={{ color: 'var(--profit)' }} />
                <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  MetaTrader 5 EA Setup Guide
                </h2>
              </div>
              <button style={btnSecondaryStyle} onClick={handleCopyEaSource} disabled={copyingEa}>
                {copyingEa ? <Loader size={13} style={{ animation: 'spin 1s linear infinite' }} /> : <Code size={13} />}
                Copy MQL5 Code
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {[
                {
                  step: '1',
                  title: 'Download your pre-configured EA',
                  desc: 'Click "Download EA (.mq5)" above. It already includes your live Webhook URL, Heartbeat URL, and personal token.',
                },
                {
                  step: '2',
                  title: 'Place inside MT5 Experts folder',
                  desc: 'In MetaTrader 5, click File → Open Data Folder, then copy TradingJournal_MT5_Bridge.mq5 into MQL5\\Experts\\.',
                },
                {
                  step: '3',
                  title: 'Compile in MetaEditor',
                  desc: 'Open the file in MetaEditor (F4) and press F7 to compile into TradingJournal_MT5_Bridge.ex5 with 0 errors.',
                },
                {
                  step: '4',
                  title: 'Whitelist the server origin for WebRequest',
                  desc: `Go to Tools → Options → Expert Advisors, check "Allow WebRequest for listed URL", and add: ${config?.origin || 'http://localhost:3001'}`,
                },
                {
                  step: '5',
                  title: 'Attach to any chart & turn on Algo Trading',
                  desc: 'Drag the EA onto any chart, enable Algo Trading, and check the Experts tab. Your status above turns "EA Online" within seconds.',
                },
              ].map((item) => (
                <div
                  key={item.step}
                  style={{
                    display: 'flex',
                    gap: '12px',
                    padding: '10px 12px',
                    borderRadius: 'var(--r-md)',
                    background: 'var(--bg-tertiary)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div style={{
                    width: '24px', height: '24px', borderRadius: 'var(--r-full)',
                    background: 'var(--accent-soft)', color: 'var(--accent)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: '0.72rem', fontWeight: 800, flexShrink: 0,
                  }}>
                    {item.step}
                  </div>
                  <div>
                    <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>{item.title}</div>
                    <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: '2px', lineHeight: 1.45 }}>
                      {item.desc}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div style={{
              display: 'flex', gap: '8px', alignItems: 'flex-start',
              padding: '10px 12px', borderRadius: 'var(--r-md)',
              background: 'var(--info-soft)', border: '1px solid var(--border)',
              fontSize: '0.73rem', color: 'var(--text-secondary)', lineHeight: 1.45,
            }}>
              <Info size={14} style={{ color: 'var(--info)', flexShrink: 0, marginTop: '2px' }} />
              <span>
                The EA syncs both historical closing deals and new live closes using <strong style={{ color: 'var(--text-primary)' }}>WebRequest</strong>. Each MT5 deal ticket is uniquely indexed in PostgreSQL so repeated syncs never create duplicate trades.
              </span>
            </div>
          </div>
        </div>
      )}

      {/* ─── TAB 2: SYNCED TRADES ─── */}
      {activeTab === 'trades' && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 240px', maxWidth: '340px', position: 'relative' }}>
              <Search size={14} style={{ position: 'absolute', left: '10px', color: 'var(--text-tertiary)' }} />
              <input
                value={tradeSearch}
                onChange={(e) => setTradeSearch(e.target.value)}
                placeholder="Search symbol, ticket, notes..."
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
                <Download size={13} /> Export CSV
              </button>
            </div>
          </div>

          {filteredTrades.length === 0 ? (
            <div style={{ padding: '44px 16px', textAlign: 'center', color: 'var(--text-tertiary)' }}>
              <Activity size={28} style={{ opacity: 0.45, marginBottom: '10px' }} />
              <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                No synced MT5 trades yet
              </div>
              <p style={{ fontSize: '0.78rem', margin: '6px auto 14px', maxWidth: '420px' }}>
                Attach the MT5 Bridge Expert Advisor in MetaTrader 5, send a test deal in the Webhook Tester tab, or import an MT5 CSV report.
              </p>
              <button style={btnPrimaryStyle} onClick={() => setActiveTab('setup')}>
                Go to Bridge Setup
              </button>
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
                    return (
                      <tr key={t.id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                          {t.mt5Ticket ? `#${t.mt5Ticket}` : '—'}
                        </td>
                        <td style={{ padding: '10px 8px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                          {formatDateTime(t.exitTime || t.entryTime)}
                        </td>
                        <td style={{ padding: '10px 8px', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {t.symbol}
                        </td>
                        <td style={{ padding: '10px 8px' }}>
                          <span style={{
                            padding: '2px 8px',
                            borderRadius: 'var(--r-full)',
                            fontSize: '0.69rem',
                            fontWeight: 700,
                            color: t.type === 'Long' ? 'var(--profit)' : 'var(--loss)',
                            background: t.type === 'Long' ? 'var(--profit-soft)' : 'var(--loss-soft)',
                          }}>
                            {t.type}
                          </span>
                        </td>
                        <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)' }}>
                          {Number(t.lotSize || 0).toFixed(2)}
                        </td>
                        <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                          {Number(t.entryPrice || 0).toFixed(t.symbol?.includes('JPY') ? 3 : t.symbol?.includes('XAU') ? 2 : 5)}
                          {' → '}
                          {Number(t.exitPrice || 0).toFixed(t.symbol?.includes('JPY') ? 3 : t.symbol?.includes('XAU') ? 2 : 5)}
                        </td>
                        <td style={{ padding: '10px 8px', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
                          {formatMoney(t.commission || 0)}
                        </td>
                        <td style={{
                          padding: '10px 8px',
                          fontFamily: 'var(--font-mono)',
                          fontWeight: 700,
                          textAlign: 'right',
                          color: pnl > 0 ? 'var(--profit)' : pnl < 0 ? 'var(--loss)' : 'var(--text-primary)',
                        }}>
                          {pnl > 0 ? '+' : ''}{formatMoney(pnl)}
                        </td>
                        <td style={{ padding: '10px 8px', color: 'var(--text-tertiary)' }}>
                          {t.accountName || 'Unassigned'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ─── TAB 3: ACTIVITY LOGS ─── */}
      {activeTab === 'logs' && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Clock size={16} style={{ color: 'var(--accent)' }} />
              <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Webhook &amp; Heartbeat Logs
              </h2>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                style={{
                  ...btnSecondaryStyle,
                  color: autoRefreshLogs ? 'var(--profit)' : 'var(--text-secondary)',
                }}
                onClick={() => setAutoRefreshLogs((v) => !v)}
              >
                <RefreshCw size={13} />
                Auto-refresh: {autoRefreshLogs ? 'On' : 'Off'}
              </button>
              {!confirmClearLogs ? (
                <button
                  style={{ ...btnSecondaryStyle, color: 'var(--loss)' }}
                  onClick={() => setConfirmClearLogs(true)}
                  disabled={!logs.length}
                >
                  <Trash2 size={13} /> Clear Logs
                </button>
              ) : (
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    style={{ ...btnPrimaryStyle, background: 'var(--loss)', padding: '6px 12px', fontSize: '0.73rem' }}
                    onClick={handleClearLogs}
                  >
                    Confirm Clear
                  </button>
                  <button
                    style={{ ...btnSecondaryStyle, padding: '6px 10px', fontSize: '0.73rem' }}
                    onClick={() => setConfirmClearLogs(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          {logs.length === 0 ? (
            <div style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: '0.82rem' }}>
              No bridge events logged yet. Click <strong>Test Ping</strong> or connect your MT5 EA to see activity here.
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
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      flexWrap: 'wrap',
                      padding: '10px 12px',
                      borderRadius: 'var(--r-md)',
                      background: 'var(--bg-tertiary)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 280px', minWidth: 0 }}>
                      <span style={{
                        padding: '3px 8px',
                        borderRadius: 'var(--r-full)',
                        fontSize: '0.66rem',
                        fontWeight: 700,
                        fontFamily: 'var(--font-mono)',
                        color: meta.color,
                        background: meta.bg,
                        border: `1px solid ${meta.border}`,
                        flexShrink: 0,
                      }}>
                        {meta.label}
                      </span>
                      {entry.symbol && (
                        <span style={{ fontSize: '0.74rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                          {entry.symbol}
                        </span>
                      )}
                      {entry.ticket && (
                        <span style={{ fontSize: '0.72rem', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
                          #{entry.ticket}
                        </span>
                      )}
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                        {entry.message}
                      </span>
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

      {/* ─── TAB 4: WEBHOOK TESTER ─── */}
      {activeTab === 'tester' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '16px' }}>
          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Send size={16} style={{ color: 'var(--accent)' }} />
                <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Send Test Webhook Deal
                </h2>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button style={btnSecondaryStyle} onClick={handleRandomTicket}>
                  Random Ticket
                </button>
                <button style={btnSecondaryStyle} onClick={() => setWebhookPayload(buildSamplePayload())}>
                  Reset
                </button>
              </div>
            </div>

            <div style={{
              padding: '9px 12px',
              borderRadius: 'var(--r-md)',
              background: 'var(--warn-soft)',
              border: '1px solid var(--border)',
              fontSize: '0.74rem',
              color: 'var(--text-secondary)',
            }}>
              Submitting sends a real <code style={{ fontFamily: 'var(--font-mono)' }}>POST /api/mt5/webhook</code> using your bridge token and saves the deal to your journal. Send the same ticket twice to verify deduplication.
            </div>

            <textarea
              value={webhookPayload}
              onChange={(e) => setWebhookPayload(e.target.value)}
              rows={18}
              spellCheck={false}
              style={{ ...monoInputStyle, resize: 'vertical', lineHeight: 1.45 }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button style={btnPrimaryStyle} onClick={handleSendWebhookTest} disabled={sendingWebhook}>
                {sendingWebhook ? <Loader size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={14} />}
                Send Webhook Payload
              </button>
            </div>
          </div>

          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Terminal size={16} style={{ color: 'var(--info)' }} />
                <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Response Inspector
                </h2>
              </div>
              {webhookResponse && (
                <span style={{
                  padding: '3px 9px',
                  borderRadius: 'var(--r-full)',
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  fontFamily: 'var(--font-mono)',
                  color: webhookResponse.ok ? 'var(--profit)' : 'var(--loss)',
                  background: webhookResponse.ok ? 'var(--profit-soft)' : 'var(--loss-soft)',
                }}>
                  {webhookResponse.status}{webhookResponse.latencyMs !== undefined ? ` • ${webhookResponse.latencyMs}ms` : ''}
                </span>
              )}
            </div>

            <pre style={{
              ...monoInputStyle,
              margin: 0,
              minHeight: '220px',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              flex: 1,
            }}>
              {webhookResponse
                ? JSON.stringify(webhookResponse.body, null, 2)
                : '// Click "Send Webhook Payload" to inspect the live response.\n// Example batch format: { "deals": [ { "ticket": "1", "symbol": "EURUSD", "profit": 50 } ] }'}
            </pre>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={labelStyle}>cURL Example</span>
                <button
                  style={{ ...btnSecondaryStyle, padding: '4px 9px', fontSize: '0.7rem' }}
                  onClick={() => handleCopy(
                    'curl',
                    `curl -X POST "${config?.webhookUrl || 'http://localhost:3001/api/mt5/webhook'}" -H "Content-Type: application/json" -H "X-MT5-Token: ${config?.apiToken || '<YOUR_TOKEN>'}" -d '{"ticket":"99001","symbol":"EURUSD","type":"Long","volume":1.0,"entryPrice":1.084,"exitPrice":1.086,"profit":200,"commission":-7}'`
                  )}
                >
                  {copiedKey === 'curl' ? <Check size={12} style={{ color: 'var(--profit)' }} /> : <Copy size={12} />}
                  Copy cURL
                </button>
              </div>
              <pre style={{ ...monoInputStyle, margin: 0, fontSize: '0.72rem', overflowX: 'auto' }}>
{`curl -X POST "${config?.webhookUrl || 'http://localhost:3001/api/mt5/webhook'}" \\
  -H "Content-Type: application/json" \\
  -H "X-MT5-Token: ${showToken ? (config?.apiToken || '<YOUR_TOKEN>') : '<YOUR_MT5_BRIDGE_TOKEN>'}" \\
  -d '{"ticket":"99001","symbol":"EURUSD","type":"Long","volume":1.0,"entryPrice":1.084,"exitPrice":1.086,"profit":200,"commission":-7}'`}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* ─── TAB 5: CSV IMPORT ─── */}
      {activeTab === 'csv' && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '720px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
              Import MT5 History CSV
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              Prefer manual import? Export from MetaTrader 5 (Terminal → History → Right-click → Report → CSV) and drop the file below.
            </p>
          </div>

          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleCsvUpload(e.dataTransfer.files?.[0]);
            }}
            style={{
              border: '2px dashed var(--border-mid)',
              borderRadius: 'var(--r-lg)',
              padding: '38px 20px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '10px',
              cursor: 'pointer',
              background: 'var(--bg-tertiary)',
              textAlign: 'center',
            }}
          >
            <input
              type="file"
              accept=".csv,.tsv,.txt"
              style={{ display: 'none' }}
              onChange={(e) => handleCsvUpload(e.target.files?.[0])}
              disabled={csvStatus === 'loading'}
            />
            {csvStatus === 'loading' ? (
              <Loader size={30} style={{ color: 'var(--accent)', animation: 'spin 1s linear infinite' }} />
            ) : (
              <Upload size={30} style={{ color: 'var(--accent)' }} />
            )}
            <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-primary)' }}>
              {csvStatus === 'loading' ? 'Processing CSV...' : 'Drop MT5 CSV file here or click to browse'}
            </div>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-tertiary)' }}>
              Supports comma- or tab-separated MetaTrader 5 trade history reports
            </div>
          </label>

          {csvStatus && csvStatus !== 'loading' && (
            <div style={{
              padding: '10px 14px',
              borderRadius: 'var(--r-md)',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '0.8rem',
              color: csvStatus === 'error' ? 'var(--loss)' : 'var(--profit)',
              background: csvStatus === 'error' ? 'var(--loss-soft)' : 'var(--profit-soft)',
              border: `1px solid ${csvStatus === 'error' ? 'var(--loss-border)' : 'var(--profit-border)'}`,
            }}>
              {csvStatus === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
              <span>{csvMessage}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
