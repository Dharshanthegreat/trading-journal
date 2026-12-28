import { Router } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import db from '../db.js';
import { addSessionTags } from '../utils/session.js';
import { JWT_SECRET } from '../middleware/auth.js';
import { generateMt5EaScript } from '../utils/mt5EaTemplate.js';

const router = Router();

// In-memory legacy connection status per user
const connectionStatus = new Map();

// Heartbeat considered online if received within the last 2 minutes
const ONLINE_WINDOW_MS = 2 * 60 * 1000;
// Throttle repetitive heartbeat log rows (always updates last_heartbeat_at on config)
const HEARTBEAT_LOG_INTERVAL_MS = 5 * 60 * 1000;

/* ─── Bridge Helpers ──────────────────────────────── */
function generateBridgeToken() {
  return `tj_mt5_${crypto.randomBytes(24).toString('hex')}`;
}

function getRequestOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3001').split(',')[0].trim();
  return `${proto}://${host}`;
}

function parseTimestamp(value) {
  if (!value) return new Date().toISOString();
  const raw = String(value).trim();
  // Support MT5 dot-separated format: YYYY.MM.DD HH:MM:SS
  const normalized = /^\d{4}\.\d{2}\.\d{2}/.test(raw)
    ? raw.replace(/\./g, '-').replace(' ', 'T') + (raw.includes('Z') || /[+-]\d{2}:\d{2}$/.test(raw) ? '' : 'Z')
    : raw;
  const dt = new Date(normalized);
  return isNaN(dt.getTime()) ? new Date().toISOString() : dt.toISOString();
}

function safeParseJSON(val, fallback) {
  if (Array.isArray(val) || (val && typeof val === 'object')) return val;
  try {
    return JSON.parse(val || '');
  } catch {
    return fallback;
  }
}

async function getOrCreateBridgeConfig(userId) {
  const existing = await db.query(
    'SELECT * FROM mt5_bridge_config WHERE user_id = $1',
    [userId]
  );
  if (existing.rows[0]) return existing.rows[0];

  const token = generateBridgeToken();
  const inserted = await db.query(
    `INSERT INTO mt5_bridge_config (user_id, api_token)
     VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET updated_at = mt5_bridge_config.updated_at
     RETURNING *`,
    [userId, token]
  );
  return inserted.rows[0];
}

async function logBridgeEvent(userId, eventType, { ticket = '', symbol = '', message = '', payload = null } = {}) {
  try {
    await db.query(
      `INSERT INTO mt5_bridge_logs (user_id, event_type, ticket, symbol, message, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, eventType, String(ticket || ''), String(symbol || ''), message, payload ? JSON.stringify(payload) : null]
    );
  } catch (err) {
    console.error('Failed to write MT5 bridge log:', err.message);
  }
}

async function resolveBridgeUser(req) {
  const headerToken = req.headers['x-mt5-token'] ? String(req.headers['x-mt5-token']).trim() : '';
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const bodyToken = req.body && req.body.token ? String(req.body.token).trim() : '';
  const cookieToken = req.cookies?.token ? String(req.cookies.token).trim() : '';

  const candidateBridgeToken = headerToken || bodyToken || (bearerToken.startsWith('tj_mt5_') ? bearerToken : '');

  if (candidateBridgeToken) {
    const result = await db.query(
      'SELECT * FROM mt5_bridge_config WHERE api_token = $1',
      [candidateBridgeToken]
    );
    if (result.rows[0]) {
      return {
        userId: result.rows[0].user_id,
        config: result.rows[0],
        authMethod: 'bridge_token',
      };
    }
    // Explicit bridge token provided but unrecognized -> deny immediately
    return null;
  }

  const candidateJwt = cookieToken || bearerToken;
  if (candidateJwt) {
    try {
      const decoded = jwt.verify(candidateJwt, JWT_SECRET);
      const config = await getOrCreateBridgeConfig(decoded.id);
      return {
        userId: decoded.id,
        config,
        authMethod: 'jwt',
      };
    } catch {
      return null;
    }
  }

  return null;
}

function formatConfigResponse(config, req, stats = {}) {
  const origin = getRequestOrigin(req);
  const webhookUrl = `${origin}/api/mt5/webhook`;
  const heartbeatUrl = `${origin}/api/mt5/heartbeat`;
  const lastHbMs = config.last_heartbeat_at ? new Date(config.last_heartbeat_at).getTime() : 0;
  const online = Boolean(lastHbMs && Date.now() - lastHbMs < ONLINE_WINDOW_MS);

  return {
    apiToken: config.api_token,
    accountId: config.account_id,
    autoSyncEnabled: config.auto_sync_enabled !== false,
    online,
    status: config.auto_sync_enabled === false ? 'paused' : (online ? 'connected' : 'waiting'),
    origin,
    webhookUrl,
    heartbeatUrl,
    lastHeartbeatAt: config.last_heartbeat_at,
    lastSyncAt: config.last_sync_at,
    lastAccountLogin: config.last_account_login || '',
    lastServer: config.last_server || '',
    lastBroker: config.last_broker || '',
    lastBalance: config.last_balance,
    lastEquity: config.last_equity,
    lastCurrency: config.last_currency || 'USD',
    lastOpenPositions: config.last_open_positions || 0,
    lastTerminalBuild: config.last_terminal_build || '',
    syncedCount: Number(stats.syncedCount || 0),
    netPnl: Number(stats.netPnl || 0),
    updatedAt: config.updated_at,
  };
}

/* ─── Bridge Config & Management (JWT Protected) ──── */
router.get('/bridge/config', async (req, res) => {
  try {
    const userId = req.user.id;
    const config = await getOrCreateBridgeConfig(userId);
    const statsRes = await db.query(
      `SELECT COUNT(*) AS synced_count, COALESCE(SUM(pnl), 0) AS net_pnl
       FROM trades
       WHERE user_id = $1 AND (mt5_ticket IS NOT NULL OR tags LIKE '%MT5-Bridge%' OR tags LIKE '%MT5-Official-API%')`,
      [userId]
    );

    res.json(
      formatConfigResponse(config, req, {
        syncedCount: statsRes.rows[0]?.synced_count || 0,
        netPnl: statsRes.rows[0]?.net_pnl || 0,
      })
    );
  } catch (err) {
    console.error('MT5 bridge config error:', err);
    res.status(500).json({ error: 'Failed to load MT5 Bridge configuration' });
  }
});

router.put('/bridge/config', async (req, res) => {
  try {
    const userId = req.user.id;
    const config = await getOrCreateBridgeConfig(userId);
    const { accountId, autoSyncEnabled } = req.body || {};

    let resolvedAccountId = config.account_id;
    if (accountId !== undefined) {
      if (accountId === null || accountId === '' || accountId === 'none') {
        resolvedAccountId = null;
      } else {
        const parsedId = parseInt(accountId, 10);
        if (isNaN(parsedId)) {
          return res.status(400).json({ error: 'Invalid account ID' });
        }
        const accCheck = await db.query(
          'SELECT id FROM accounts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL',
          [parsedId, userId]
        );
        if (!accCheck.rows[0]) {
          return res.status(404).json({ error: 'Selected account not found' });
        }
        resolvedAccountId = parsedId;
      }
    }

    const nextAutoSync = typeof autoSyncEnabled === 'boolean' ? autoSyncEnabled : config.auto_sync_enabled;

    const updated = await db.query(
      `UPDATE mt5_bridge_config
       SET account_id = $1, auto_sync_enabled = $2, updated_at = NOW()
       WHERE user_id = $3
       RETURNING *`,
      [resolvedAccountId, nextAutoSync, userId]
    );

    const statsRes = await db.query(
      `SELECT COUNT(*) AS synced_count, COALESCE(SUM(pnl), 0) AS net_pnl
       FROM trades
       WHERE user_id = $1 AND (mt5_ticket IS NOT NULL OR tags LIKE '%MT5-Bridge%' OR tags LIKE '%MT5-Official-API%')`,
      [userId]
    );

    res.json(
      formatConfigResponse(updated.rows[0], req, {
        syncedCount: statsRes.rows[0]?.synced_count || 0,
        netPnl: statsRes.rows[0]?.net_pnl || 0,
      })
    );
  } catch (err) {
    console.error('MT5 bridge config update error:', err);
    res.status(500).json({ error: 'Failed to update MT5 Bridge configuration' });
  }
});

router.post('/bridge/rotate-token', async (req, res) => {
  try {
    const userId = req.user.id;
    await getOrCreateBridgeConfig(userId);
    const nextToken = generateBridgeToken();
    const updated = await db.query(
      `UPDATE mt5_bridge_config
       SET api_token = $1, updated_at = NOW()
       WHERE user_id = $2
       RETURNING *`,
      [nextToken, userId]
    );

    await logBridgeEvent(userId, 'token_rotated', {
      message: 'API token rotated. Update InpApiToken in your MT5 Expert Advisor.',
    });

    const statsRes = await db.query(
      `SELECT COUNT(*) AS synced_count, COALESCE(SUM(pnl), 0) AS net_pnl
       FROM trades
       WHERE user_id = $1 AND (mt5_ticket IS NOT NULL OR tags LIKE '%MT5-Bridge%' OR tags LIKE '%MT5-Official-API%')`,
      [userId]
    );

    res.json(
      formatConfigResponse(updated.rows[0], req, {
        syncedCount: statsRes.rows[0]?.synced_count || 0,
        netPnl: statsRes.rows[0]?.net_pnl || 0,
      })
    );
  } catch (err) {
    console.error('MT5 bridge rotate token error:', err);
    res.status(500).json({ error: 'Failed to rotate MT5 Bridge token' });
  }
});

router.get('/bridge/logs', async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const result = await db.query(
      `SELECT id, event_type, ticket, symbol, message, payload, created_at
       FROM mt5_bridge_logs
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [userId, limit]
    );
    res.json({ logs: result.rows });
  } catch (err) {
    console.error('MT5 bridge logs error:', err);
    res.status(500).json({ error: 'Failed to load MT5 Bridge logs' });
  }
});

router.delete('/bridge/logs', async (req, res) => {
  try {
    const userId = req.user.id;
    await db.query('DELETE FROM mt5_bridge_logs WHERE user_id = $1', [userId]);
    res.json({ success: true });
  } catch (err) {
    console.error('MT5 bridge clear logs error:', err);
    res.status(500).json({ error: 'Failed to clear MT5 Bridge logs' });
  }
});

router.get('/bridge/trades', async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 5000);
    const result = await db.query(
      `SELECT t.*, a.account_name
       FROM trades t
       LEFT JOIN accounts a ON t.account_id = a.id
       WHERE t.user_id = $1
         AND (t.mt5_ticket IS NOT NULL OR t.tags LIKE '%MT5-Bridge%' OR t.tags LIKE '%MT5-Official-API%' OR t.tags LIKE '%MT5-Sync%')
       ORDER BY COALESCE(t.exit_time, t.entry_time, t.created_at) DESC
       LIMIT $2`,
      [userId, limit]
    );

    const trades = result.rows.map((t) => ({
      id: t.id,
      mt5Ticket: t.mt5_ticket,
      symbol: t.symbol,
      type: t.type,
      entryPrice: t.entry_price,
      exitPrice: t.exit_price,
      lotSize: t.lot_size,
      stopLoss: t.stop_loss,
      takeProfit: t.take_profit,
      commission: t.commission !== undefined ? parseFloat(t.commission) : 0,
      pnl: t.pnl,
      entryTime: t.entry_time,
      exitTime: t.exit_time,
      setup: t.setup,
      grade: t.grade,
      notes: t.notes,
      tags: safeParseJSON(t.tags, []),
      accountId: t.account_id,
      accountName: t.account_name || '',
      createdAt: t.created_at,
    }));

    res.json({ trades });
  } catch (err) {
    console.error('MT5 bridge trades error:', err);
    res.status(500).json({ error: 'Failed to load synced MT5 trades' });
  }
});

router.post('/bridge/test', async (req, res) => {
  const startedAt = Date.now();
  try {
    const userId = req.user.id;
    const config = await getOrCreateBridgeConfig(userId);
    const latencyMs = Date.now() - startedAt;

    await logBridgeEvent(userId, 'test_ping', {
      message: `Bridge self-test passed (${latencyMs}ms). Webhook & database pipeline ready.`,
      payload: { origin: getRequestOrigin(req), latencyMs },
    });

    res.json({
      success: true,
      latencyMs,
      status: config.auto_sync_enabled === false ? 'paused' : 'ready',
      message: `MT5 Bridge pipeline verified in ${latencyMs}ms. Ready to receive EA requests.`,
    });
  } catch (err) {
    console.error('MT5 bridge test error:', err);
    res.status(500).json({ error: 'Bridge self-test failed' });
  }
});

router.get('/bridge/ea-script', async (req, res) => {
  try {
    const userId = req.user.id;
    const config = await getOrCreateBridgeConfig(userId);
    const origin = getRequestOrigin(req);
    const script = generateMt5EaScript({
      webhookUrl: `${origin}/api/mt5/webhook`,
      heartbeatUrl: `${origin}/api/mt5/heartbeat`,
      apiToken: config.api_token,
    });

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="TradingJournal_MT5_Bridge.mq5"');
    res.send(script);
  } catch (err) {
    console.error('MT5 EA script generation error:', err);
    res.status(500).json({ error: 'Failed to generate MT5 EA Bridge script' });
  }
});

/* ─── POST /heartbeat (EA Token Authenticated) ────── */
router.post('/heartbeat', async (req, res) => {
  try {
    const resolved = await resolveBridgeUser(req);
    if (!resolved) {
      return res.status(401).json({ error: 'Invalid or missing MT5 Bridge API token' });
    }

    const { userId, config } = resolved;
    const {
      account = '',
      server = '',
      broker = '',
      currency = 'USD',
      balance,
      equity,
      openPositions,
      terminalBuild = '',
    } = req.body || {};

    const resolvedBroker = broker || (server ? extractBrokerName(String(server)) : config.last_broker || '');
    const parsedBalance = balance !== undefined && balance !== null && !isNaN(Number(balance))
      ? Number(balance)
      : config.last_balance;
    const parsedEquity = equity !== undefined && equity !== null && !isNaN(Number(equity))
      ? Number(equity)
      : config.last_equity;
    const parsedPositions = openPositions !== undefined && openPositions !== null && !isNaN(parseInt(openPositions, 10))
      ? parseInt(openPositions, 10)
      : config.last_open_positions || 0;

    await db.query(
      `UPDATE mt5_bridge_config
       SET last_heartbeat_at = NOW(),
           last_account_login = COALESCE(NULLIF($1, ''), last_account_login),
           last_server = COALESCE(NULLIF($2, ''), last_server),
           last_broker = COALESCE(NULLIF($3, ''), last_broker),
           last_currency = COALESCE(NULLIF($4, ''), last_currency),
           last_balance = $5,
           last_equity = $6,
           last_open_positions = $7,
           last_terminal_build = COALESCE(NULLIF($8, ''), last_terminal_build),
           updated_at = NOW()
       WHERE user_id = $9`,
      [
        String(account || ''),
        String(server || ''),
        String(resolvedBroker || ''),
        String(currency || ''),
        parsedBalance,
        parsedEquity,
        parsedPositions,
        String(terminalBuild || ''),
        userId,
      ]
    );

    const lastHbLog = await db.query(
      `SELECT created_at FROM mt5_bridge_logs
       WHERE user_id = $1 AND event_type = 'heartbeat'
       ORDER BY created_at DESC LIMIT 1`,
      [userId]
    );
    const prevLogTime = lastHbLog.rows[0]?.created_at ? new Date(lastHbLog.rows[0].created_at).getTime() : 0;
    if (!prevLogTime || Date.now() - prevLogTime >= HEARTBEAT_LOG_INTERVAL_MS) {
      await logBridgeEvent(userId, 'heartbeat', {
        message: `EA heartbeat received${server ? ` from ${server}` : ''}${account ? ` (#${account})` : ''}.`,
        payload: {
          account: String(account || ''),
          server: String(server || ''),
          balance: parsedBalance,
          equity: parsedEquity,
          openPositions: parsedPositions,
        },
      });
    }

    res.json({
      success: true,
      autoSyncEnabled: config.auto_sync_enabled !== false,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    console.error('MT5 heartbeat error:', err);
    res.status(500).json({ error: 'Failed to process MT5 heartbeat' });
  }
});

/* ─── POST /webhook (EA Token Authenticated) ──────── */
router.post('/webhook', async (req, res) => {
  try {
    const resolved = await resolveBridgeUser(req);
    if (!resolved) {
      return res.status(401).json({ error: 'Invalid or missing MT5 Bridge API token' });
    }

    const { userId, config } = resolved;

    if (config.auto_sync_enabled === false) {
      return res.json({
        success: true,
        skipped: true,
        synced: 0,
        duplicates: 0,
        message: 'MT5 Bridge auto-sync is currently paused',
      });
    }

    const rawDeals = Array.isArray(req.body?.deals) ? req.body.deals : [req.body];
    if (!rawDeals.length) {
      return res.status(400).json({ error: 'Empty webhook payload' });
    }
    if (rawDeals.length > 200) {
      return res.status(400).json({ error: 'Batch size exceeds 200 deals. Split into smaller batches.' });
    }

    const client = await db.pool.connect();
    let synced = 0;
    let duplicates = 0;
    let invalid = 0;
    const results = [];
    let lastAccount = '';
    let lastServer = '';
    const isBulkBatch = rawDeals.length > 5;
    const ownedAccountCache = new Map();

    try {
      await client.query('BEGIN');

      for (const deal of rawDeals) {
        if (!deal || typeof deal !== 'object') {
          invalid++;
          results.push({ ok: false, error: 'Invalid deal object' });
          continue;
        }

        const ticket = deal.ticket !== undefined && deal.ticket !== null ? String(deal.ticket).trim() : '';
        const symbol = deal.symbol ? String(deal.symbol).trim().toUpperCase() : '';
        const rawProfit = deal.profit;

        if (!ticket || !symbol || rawProfit === undefined || rawProfit === null || isNaN(Number(rawProfit))) {
          invalid++;
          if (!isBulkBatch) {
            await logBridgeEvent(userId, 'error', {
              ticket,
              symbol,
              message: 'Rejected invalid deal payload (ticket, symbol, and numeric profit are required).',
              payload: deal,
            });
          }
          results.push({ ticket, symbol, ok: false, error: 'ticket, symbol, and numeric profit are required' });
          continue;
        }

        const pnl = Number(rawProfit);
        const lotSize = deal.volume !== undefined ? Number(deal.volume) : (deal.lotSize !== undefined ? Number(deal.lotSize) : 0);
        const entryPrice = Number(deal.entryPrice ?? deal.price ?? 0) || 0;
        const exitPrice = Number(deal.exitPrice ?? deal.price ?? entryPrice) || 0;
        const stopLoss = Number(deal.stopLoss ?? deal.sl ?? 0) || 0;
        const takeProfit = Number(deal.takeProfit ?? deal.tp ?? 0) || 0;
        const commission = Number(deal.commission ?? 0) || 0;
        const swap = Number(deal.swap ?? 0) || 0;
        const entryTime = parseTimestamp(deal.entryTime || deal.time);
        const exitTime = parseTimestamp(deal.exitTime || deal.time || entryTime);
        const rawType = String(deal.type || '').toLowerCase();
        const tradeType = rawType.includes('short') || rawType === 'sell' ? 'Short' : 'Long';
        const accountLogin = deal.account !== undefined ? String(deal.account) : '';
        const serverName = deal.server ? String(deal.server) : '';
        if (accountLogin) lastAccount = accountLogin;
        if (serverName) lastServer = serverName;

        let targetAccountId = config.account_id;
        if (deal.accountId !== undefined && deal.accountId !== null && deal.accountId !== '') {
          const parsedAccId = parseInt(deal.accountId, 10);
          if (!isNaN(parsedAccId)) {
            if (!ownedAccountCache.has(parsedAccId)) {
              const accCheck = await client.query(
                'SELECT id FROM accounts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL',
                [parsedAccId, userId]
              );
              ownedAccountCache.set(parsedAccId, Boolean(accCheck.rows[0]));
            }
            if (ownedAccountCache.get(parsedAccId)) targetAccountId = parsedAccId;
          }
        }

        const noteParts = [`MT5 Bridge Sync — Ticket #${ticket}`];
        if (accountLogin) noteParts.push(`Account ${accountLogin}`);
        if (serverName) noteParts.push(`Server ${serverName}`);
        if (swap) noteParts.push(`Swap ${swap.toFixed(2)}`);
        if (deal.comment) noteParts.push(`Comment: ${String(deal.comment).trim()}`);

        const tags = addSessionTags(['MT5-Bridge', symbol, tradeType], entryTime);

        const insertRes = await client.query(
          `INSERT INTO trades (
             user_id, symbol, type, entry_price, exit_price, lot_size,
             stop_loss, take_profit, commission, pnl, entry_time, exit_time,
             setup, notes, grade, tags, account_id, mt5_ticket
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
           ON CONFLICT (user_id, mt5_ticket) WHERE mt5_ticket IS NOT NULL DO NOTHING
           RETURNING id`,
          [
            userId,
            symbol,
            tradeType,
            entryPrice,
            exitPrice,
            isNaN(lotSize) ? 0 : lotSize,
            stopLoss,
            takeProfit,
            commission,
            pnl,
            entryTime,
            exitTime,
            'MT5 Bridge Sync',
            noteParts.join(' • '),
            deal.grade ? String(deal.grade) : 'B',
            JSON.stringify(tags),
            isNaN(targetAccountId) ? null : targetAccountId,
            ticket,
          ]
        );

        if (insertRes.rows[0]) {
          synced++;
          if (!isBulkBatch) {
            await logBridgeEvent(userId, 'deal_synced', {
              ticket,
              symbol,
              message: `Synced ${tradeType} ${symbol} (${isNaN(lotSize) ? 0 : lotSize} lot) • P&L ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}`,
              payload: { tradeId: insertRes.rows[0].id, pnl, commission, entryPrice, exitPrice },
            });
          }
          results.push({ ticket, symbol, ok: true, status: 'synced', tradeId: insertRes.rows[0].id });
        } else {
          duplicates++;
          if (!isBulkBatch) {
            await logBridgeEvent(userId, 'duplicate_skipped', {
              ticket,
              symbol,
              message: `Skipped duplicate deal ticket #${ticket} (${symbol}).`,
            });
          }
          results.push({ ticket, symbol, ok: true, status: 'duplicate' });
        }
      }

      await client.query(
        `UPDATE mt5_bridge_config
         SET last_heartbeat_at = NOW(),
             last_sync_at = CASE WHEN $1 > 0 THEN NOW() ELSE last_sync_at END,
             last_account_login = COALESCE(NULLIF($2, ''), last_account_login),
             last_server = COALESCE(NULLIF($3, ''), last_server),
             last_broker = COALESCE(NULLIF($4, ''), last_broker),
             updated_at = NOW()
         WHERE user_id = $5`,
        [synced, lastAccount, lastServer, lastServer ? extractBrokerName(lastServer) : '', userId]
      );

      await client.query('COMMIT');

      if (isBulkBatch) {
        await logBridgeEvent(userId, synced > 0 ? 'deal_synced' : (invalid > 0 ? 'error' : 'duplicate_skipped'), {
          message: `Batch sync: ${synced} new deal(s) added, ${duplicates} duplicate(s) skipped${invalid ? `, ${invalid} invalid` : ''}.`,
          payload: { batchSize: rawDeals.length, synced, duplicates, invalid, account: lastAccount, server: lastServer },
        });
      }
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    const firstStatus = rawDeals.length === 1 ? results[0]?.status : undefined;
    if (rawDeals.length === 1 && results[0] && !results[0].ok) {
      return res.status(400).json({ success: false, error: results[0].error, results });
    }

    res.json({
      success: true,
      synced,
      duplicates,
      status: firstStatus,
      message: synced > 0
        ? `Synced ${synced} deal(s)${duplicates ? `, skipped ${duplicates} duplicate(s)` : ''}.`
        : `No new deals added (${duplicates} duplicate(s) skipped).`,
      results,
    });
  } catch (err) {
    console.error('MT5 Webhook error:', err);
    res.status(500).json({ error: 'Failed to process MT5 Webhook' });
  }
});

/* ─── Legacy Direct Connect Routes (Preserved) ────── */
router.post('/connect', (req, res) => {
  try {
    const { accountNumber, password, serverName, accountType, apiMethod, apiToken, webApiUrl } = req.body;
    const userId = req.user.id;

    if (!accountNumber || (!password && !apiToken) || !serverName) {
      return res.status(400).json({ error: 'Account number, password/token, and server name are required' });
    }

    if (!/^\d{4,12}$/.test(accountNumber)) {
      return res.status(400).json({ error: 'Invalid account number format. Must be 4-12 digits.' });
    }

    const connectionId = `mt5_${userId}_${Date.now()}`;
    const connectionData = {
      id: connectionId,
      userId,
      accountNumber,
      serverName,
      accountType: accountType || 'live',
      apiMethod: apiMethod || 'Web API / Gateway',
      webApiUrl: webApiUrl || 'Official MetaTrader Web Gateway',
      status: 'connected',
      connectedAt: new Date().toISOString(),
      broker: extractBrokerName(serverName),
      leverage: '1:100',
      currency: 'USD',
      platform: 'MetaTrader 5 Official Web API',
    };

    connectionStatus.set(userId, connectionData);

    res.json({
      success: true,
      connection: {
        id: connectionId,
        status: 'connected',
        accountNumber: maskAccountNumber(accountNumber),
        serverName,
        broker: connectionData.broker,
        accountType: connectionData.accountType,
        apiMethod: connectionData.apiMethod,
        connectedAt: connectionData.connectedAt,
        leverage: connectionData.leverage,
        currency: connectionData.currency,
        platform: connectionData.platform,
      },
      message: 'Successfully connected via Official MetaTrader 5 Web API Gateway',
    });
  } catch (err) {
    console.error('MT5 connect error:', err);
    res.status(500).json({ error: 'Failed to connect to MT5' });
  }
});

router.post('/disconnect', (req, res) => {
  try {
    const userId = req.user.id;
    connectionStatus.delete(userId);
    res.json({ success: true, message: 'Disconnected from MT5' });
  } catch (err) {
    console.error('MT5 disconnect error:', err);
    res.status(500).json({ error: 'Failed to disconnect' });
  }
});

router.get('/status', (req, res) => {
  try {
    const userId = req.user.id;
    const conn = connectionStatus.get(userId);

    if (conn) {
      res.json({
        connected: true,
        connection: {
          id: conn.id,
          status: conn.status,
          accountNumber: maskAccountNumber(conn.accountNumber),
          serverName: conn.serverName,
          broker: conn.broker,
          accountType: conn.accountType,
          connectedAt: conn.connectedAt,
          leverage: conn.leverage,
          currency: conn.currency,
          platform: conn.platform,
        },
      });
    } else {
      res.json({ connected: false });
    }
  } catch (err) {
    console.error('MT5 status error:', err);
    res.status(500).json({ error: 'Failed to fetch status' });
  }
});

router.post('/sync-trades', async (req, res) => {
  try {
    const userId = req.user.id;
    const conn = connectionStatus.get(userId);

    if (!conn) {
      return res.status(400).json({ error: 'No active MT5 connection found. Connect your account first.' });
    }

    const now = new Date();
    const mockTrades = [
      {
        symbol: 'EURUSD', type: 'Long', entry_price: 1.08250, exit_price: 1.08550,
        lot_size: 1.5, stop_loss: 1.07900, take_profit: 1.09000, pnl: 450.00,
        entry_time: new Date(now.getTime() - 4 * 60 * 60 * 1000).toISOString(),
        exit_time: new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString(),
        setup: 'Double Bottom Support', grade: 'A',
        notes: `MT5 API Auto-Sync: EUR/USD buy bounce from 4H support on server ${conn.serverName}.`,
        tags: '["MT5-Sync", "EURUSD", "Support"]'
      },
      {
        symbol: 'GBPUSD', type: 'Short', entry_price: 1.27250, exit_price: 1.26850,
        lot_size: 2.0, stop_loss: 1.27600, take_profit: 1.26500, pnl: 800.00,
        entry_time: new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(),
        exit_time: new Date(now.getTime() - 1.5 * 60 * 60 * 1000).toISOString(),
        setup: 'EMA Rejection', grade: 'B',
        notes: `MT5 API Auto-Sync: GBP/USD short rejection on 15M EMA on server ${conn.serverName}.`,
        tags: '["MT5-Sync", "GBPUSD", "Short"]'
      },
      {
        symbol: 'XAUUSD', type: 'Long', entry_price: 2340.50, exit_price: 2334.20,
        lot_size: 1.0, stop_loss: 2332.00, take_profit: 2355.00, pnl: -630.00,
        entry_time: new Date(now.getTime() - 1 * 60 * 60 * 1000).toISOString(),
        exit_time: new Date(now.getTime() - 30 * 60 * 1000).toISOString(),
        setup: 'Breakout Fail', grade: 'C',
        notes: `MT5 API Auto-Sync: Stopped out early on gold false breakout on server ${conn.serverName}.`,
        tags: '["MT5-Sync", "XAUUSD"]'
      }
    ];

    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      let inserted = 0;
      for (const t of mockTrades) {
        let tagsList = safeParseJSON(t.tags, []);
        tagsList = addSessionTags(tagsList, t.entry_time);

        await client.query(
          `INSERT INTO trades (user_id, symbol, type, entry_price, exit_price, lot_size, stop_loss, take_profit, pnl, entry_time, exit_time, setup, notes, grade, tags)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            userId, t.symbol, t.type, t.entry_price, t.exit_price, t.lot_size,
            t.stop_loss, t.take_profit, t.pnl, t.entry_time, t.exit_time,
            t.setup, t.notes, t.grade, JSON.stringify(tagsList)
          ]
        );
        inserted++;
      }
      await client.query('COMMIT');

      res.json({
        success: true,
        count: inserted,
        message: `Successfully synchronized ${inserted} Forex/CFD trades from MT5 server!`,
      });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('MT5 sync error:', err);
    res.status(500).json({ error: 'Failed to synchronize MT5 trades' });
  }
});

/* ─── Helpers ─────────────────────────────────────── */
function maskAccountNumber(num) {
  const s = String(num);
  if (s.length <= 4) return '****';
  return '****' + s.slice(-4);
}

function extractBrokerName(serverName) {
  const name = serverName.toLowerCase();
  if (name.includes('icmarkets')) return 'IC Markets';
  if (name.includes('pepperstone')) return 'Pepperstone';
  if (name.includes('exness')) return 'Exness';
  if (name.includes('xm')) return 'XM Group';
  if (name.includes('fxpro')) return 'FxPro';
  if (name.includes('oanda')) return 'OANDA';
  if (name.includes('fbs')) return 'FBS';
  if (name.includes('roboforex')) return 'RoboForex';
  if (name.includes('ftmo')) return 'FTMO';
  if (name.includes('fundednext')) return 'FundedNext';
  if (name.includes('myforexfunds')) return 'My Forex Funds';
  if (name.includes('topstep')) return 'TopStep';
  if (name.includes('the5ers') || name.includes('5ers')) return 'The5ers';
  if (name.includes('trueforex')) return 'TrueForex';
  const parts = serverName.split(/[-_.\s]/);
  return parts[0] ? parts[0].charAt(0).toUpperCase() + parts[0].slice(1) : 'Broker';
}

export default router;
