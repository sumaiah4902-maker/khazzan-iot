'use strict';
/**
 * Khazzan dashboard (Azure App Service).
 *  GET  /api/status   latest reading of each tank, open/recent alerts, recent commands
 *  GET  /api/history  recent readings for the chart
 *  POST /api/pump     send setPump on/off to roof-tank-01 (needs the dashboard PIN)
 * Secrets come from App Service settings, never from the code:
 *  KHAZZAN_DB_CONNECTION, IOTHUB_SERVICE_CONNECTION, DASHBOARD_PIN
 */
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const sql = require('mssql');
const { Client } = require('azure-iothub');

const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));
// Chart.js served from our own app (no third-party CDN at run time)
app.use('/vendor', express.static(path.join(path.dirname(require.resolve('chart.js')), '..', 'dist')));

const OFFLINE_AFTER_SEC = 90;   // 3 missed messages at 30 s

// ---------- database
let poolPromise = null;
function db() {
  if (!poolPromise) {
    const conn = process.env.SQLAZURECONNSTR_KhazzanDb || process.env.KHAZZAN_DB_CONNECTION;
    if (!conn) throw new Error('KHAZZAN_DB_CONNECTION is not configured');
    poolPromise = sql.connect(conn).catch((e) => { poolPromise = null; throw e; });
  }
  return poolPromise;
}

// ---------- IoT Hub (service policy: ServiceConnect only)
let hub = null;
function hubClient() {
  if (!hub) {
    let conn = process.env.IOTHUB_SERVICE_CONNECTION;
    if (!conn) throw new Error('IOTHUB_SERVICE_CONNECTION is not configured');
    // service operations must use the hub's service hostname
    conn = conn.replace('.device.azure-devices.net', '.service.azure-devices.net');
    hub = Client.fromConnectionString(conn);
  }
  return hub;
}

function pinOk(given) {
  const expected = process.env.DASHBOARD_PIN || '';
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(expected);
  return expected.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- API
app.get('/api/status', async (req, res) => {
  try {
    const pool = await db();
    const r = await pool.request().query(`
      SELECT TOP 1 * FROM dbo.Readings WHERE DeviceId = 'roof-tank-01'   ORDER BY ReadingId DESC;
      SELECT TOP 1 * FROM dbo.Readings WHERE DeviceId = 'ground-tank-01' ORDER BY ReadingId DESC;
      SELECT AlertId, DeviceId, AlertType, Message, LevelPct, AutoAction, RaisedAt, ClearedAt
        FROM dbo.Alerts WHERE ClearedAt IS NULL ORDER BY AlertId DESC;
      SELECT TOP 8 AlertId, DeviceId, AlertType, Message, AutoAction, RaisedAt, ClearedAt
        FROM dbo.Alerts ORDER BY AlertId DESC;
      SELECT TOP 6 CommandId, Payload, Source, ResultStatus, SentAt FROM dbo.Commands ORDER BY CommandId DESC;
      SELECT DeviceId, MIN(LevelPct) AS MinPct, MAX(LevelPct) AS MaxPct, AVG(LevelPct) AS AvgPct, COUNT(*) AS N
        FROM dbo.Readings WHERE ReceivedAt >= DATEADD(HOUR, -1, SYSUTCDATETIME()) GROUP BY DeviceId;
      SELECT COUNT(*) AS Rejected FROM dbo.RejectedMessages WHERE ReceivedAt >= DATEADD(DAY, -1, SYSUTCDATETIME());`);
    const [roof, ground, open, recent, cmds, stats, rej] = r.recordsets;
    const now = Date.now();
    const withAge = (row) => row ? {
      ...row,
      ageSec: Math.round((now - new Date(row.ReceivedAt).getTime()) / 1000),
      online: (now - new Date(row.ReceivedAt).getTime()) / 1000 <= OFFLINE_AFTER_SEC
    } : null;
    res.json({
      roof: withAge(roof[0]),
      ground: withAge(ground[0]),
      openAlerts: open,
      recentAlerts: recent,
      commands: cmds,
      lastHour: stats,
      rejectedLast24h: rej[0].Rejected,
      serverTime: new Date().toISOString()
    });
  } catch (err) {
    console.error('status failed', err.message);
    res.status(503).json({ error: 'Data is temporarily unavailable' });
  }
});

app.get('/api/history', async (req, res) => {
  const points = Math.min(Math.max(parseInt(req.query.points, 10) || 60, 10), 240);
  try {
    const pool = await db();
    const r = await pool.request()
      .input('N', sql.Int, points * 2)
      .query(`SELECT * FROM (
                SELECT TOP (@N) ReadingId, DeviceId, LevelPct, PumpState, MainsPower, ReceivedAt
                FROM dbo.Readings ORDER BY ReadingId DESC) t
              ORDER BY ReadingId ASC;`);
    res.json(r.recordset);
  } catch (err) {
    console.error('history failed', err.message);
    res.status(503).json({ error: 'Data is temporarily unavailable' });
  }
});

app.post('/api/pump', async (req, res) => {
  if (!pinOk(req.get('x-dashboard-pin'))) return res.status(401).json({ error: 'Wrong PIN' });
  const state = req.body && req.body.state;
  if (state !== 'on' && state !== 'off') return res.status(400).json({ error: 'state must be "on" or "off"' });

  let status = 504;
  let body = '';
  try {
    const result = await hubClient().invokeDeviceMethod('roof-tank-01', {
      methodName: 'setPump', payload: { state }, responseTimeoutInSeconds: 15, connectTimeoutInSeconds: 10
    });
    status = result.result.status;
    body = JSON.stringify(result.result.payload);
  } catch (err) {
    body = err.message;
  }
  try {
    const pool = await db();
    await pool.request()
      .input('Payload', sql.NVarChar(200), JSON.stringify({ state, reason: 'dashboard' }))
      .input('ResultStatus', sql.Int, status)
      .input('ResultBody', sql.NVarChar(500), body.slice(0, 500))
      .query(`INSERT INTO dbo.Commands (DeviceId, MethodName, Payload, Source, ResultStatus, ResultBody)
              VALUES ('roof-tank-01', 'setPump', @Payload, 'dashboard', @ResultStatus, @ResultBody);`);
  } catch (err) {
    console.error('command log failed', err.message);
  }
  if (status === 200) return res.json({ ok: true, device: JSON.parse(body) });
  res.status(502).json({ ok: false, error: 'The device did not confirm the command (is the simulator running?)' });
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Khazzan dashboard on port ${port}`));
