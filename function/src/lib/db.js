'use strict';
/** Azure SQL access. Every query is parameterised; the connection string comes from app settings. */
const sql = require('mssql');

let poolPromise = null;

function getPool() {
  if (!poolPromise) {
    const conn = process.env.SQLAZURECONNSTR_KhazzanDb || process.env.KHAZZAN_DB_CONNECTION;
    if (!conn) throw new Error('Database connection string is not configured (connection string "KhazzanDb")');
    poolPromise = sql.connect(conn).catch((err) => {
      poolPromise = null;     // allow a retry on the next invocation
      throw err;
    });
  }
  return poolPromise;
}

async function insertRejected(deviceId, reason, rawBody) {
  const pool = await getPool();
  await pool.request()
    .input('DeviceId', sql.NVarChar(50), deviceId || null)
    .input('Reason', sql.NVarChar(300), String(reason).slice(0, 300))
    .input('RawBody', sql.NVarChar(2000), rawBody ? String(rawBody).slice(0, 2000) : null)
    .query('INSERT INTO dbo.RejectedMessages (DeviceId, Reason, RawBody) VALUES (@DeviceId, @Reason, @RawBody);');
}

async function recentUsages(deviceId, count) {
  const pool = await getPool();
  const r = await pool.request()
    .input('DeviceId', sql.NVarChar(50), deviceId)
    .input('N', sql.Int, count)
    .query(`SELECT TOP (@N) UsageLpm FROM dbo.Readings
            WHERE DeviceId = @DeviceId AND UsageLpm IS NOT NULL
            ORDER BY ReadingId DESC;`);
  return r.recordset.map((row) => Number(row.UsageLpm));
}

async function insertReading(rd, derived) {
  const pool = await getPool();
  await pool.request()
    .input('DeviceId', sql.NVarChar(50), rd.deviceId)
    .input('DeviceType', sql.NVarChar(20), rd.deviceType)
    .input('Seq', sql.Int, rd.seq)
    .input('DeviceTs', sql.DateTime2(0), rd.deviceTs)
    .input('LevelPct', sql.Decimal(5, 1), rd.levelPct)
    .input('VolumeL', sql.Int, rd.volumeL)
    .input('UsageLpm', sql.Decimal(6, 1), rd.usageLpm)
    .input('PumpState', sql.NVarChar(3), rd.pumpState)
    .input('CityInflowLpm', sql.Decimal(6, 1), rd.cityInflowLpm)
    .input('MainsPower', sql.Bit, rd.mainsPower)
    .input('AvgUsageLpm', sql.Decimal(6, 1), derived.avgUsageLpm)
    .input('HoursLeft', sql.Decimal(6, 1), derived.hoursLeft)
    .query(`INSERT INTO dbo.Readings
              (DeviceId, DeviceType, Seq, DeviceTs, LevelPct, VolumeL, UsageLpm, PumpState,
               CityInflowLpm, MainsPower, AvgUsageLpm, HoursLeft)
            VALUES (@DeviceId, @DeviceType, @Seq, @DeviceTs, @LevelPct, @VolumeL, @UsageLpm, @PumpState,
               @CityInflowLpm, @MainsPower, @AvgUsageLpm, @HoursLeft);`);
}

/** Latest reading of each device, open alert types and the last automatic command. */
async function currentState() {
  const pool = await getPool();
  const r = await pool.request().query(`
    SELECT TOP 1 LevelPct, PumpState, ReceivedAt FROM dbo.Readings WHERE DeviceId = 'roof-tank-01' ORDER BY ReadingId DESC;
    SELECT TOP 1 LevelPct, MainsPower, ReceivedAt FROM dbo.Readings WHERE DeviceId = 'ground-tank-01' ORDER BY ReadingId DESC;
    SELECT AlertType FROM dbo.Alerts WHERE ClearedAt IS NULL;
    SELECT TOP 1 Payload, SentAt FROM dbo.Commands WHERE Source = 'auto' ORDER BY CommandId DESC;`);
  const [roofRows, groundRows, alertRows, cmdRows] = r.recordsets;
  const num = (row, key) => (row ? Number(row[key]) : null);
  const roof = roofRows[0] ? { levelPct: num(roofRows[0], 'LevelPct'), pumpState: roofRows[0].PumpState,
    receivedAt: roofRows[0].ReceivedAt } : null;
  const ground = groundRows[0] ? { levelPct: num(groundRows[0], 'LevelPct'), mainsPower: !!groundRows[0].MainsPower,
    receivedAt: groundRows[0].ReceivedAt } : null;
  let lastAutoCommand = null;
  if (cmdRows[0]) {
    try { lastAutoCommand = { state: JSON.parse(cmdRows[0].Payload).state, at: cmdRows[0].SentAt }; } catch { /* ignore */ }
  }
  return { roof, ground, openAlerts: new Set(alertRows.map((a) => a.AlertType)), lastAutoCommand };
}

async function raiseAlert(a) {
  const pool = await getPool();
  await pool.request()
    .input('DeviceId', sql.NVarChar(50), a.deviceId)
    .input('AlertType', sql.NVarChar(20), a.type)
    .input('Message', sql.NVarChar(300), a.message)
    .input('LevelPct', sql.Decimal(5, 1), a.levelPct)
    .input('AutoAction', sql.NVarChar(50), a.autoAction ? String(a.autoAction).slice(0, 50) : null)
    .query(`INSERT INTO dbo.Alerts (DeviceId, AlertType, Message, LevelPct, AutoAction)
            VALUES (@DeviceId, @AlertType, @Message, @LevelPct, @AutoAction);`);
}

async function clearAlert(type) {
  const pool = await getPool();
  await pool.request()
    .input('AlertType', sql.NVarChar(20), type)
    .query('UPDATE dbo.Alerts SET ClearedAt = SYSUTCDATETIME() WHERE AlertType = @AlertType AND ClearedAt IS NULL;');
}

async function logCommand(deviceId, methodName, payload, source, status, body) {
  const pool = await getPool();
  await pool.request()
    .input('DeviceId', sql.NVarChar(50), deviceId)
    .input('MethodName', sql.NVarChar(50), methodName)
    .input('Payload', sql.NVarChar(200), JSON.stringify(payload))
    .input('Source', sql.NVarChar(20), source)
    .input('ResultStatus', sql.Int, status)
    .input('ResultBody', sql.NVarChar(500), body ? String(body).slice(0, 500) : null)
    .query(`INSERT INTO dbo.Commands (DeviceId, MethodName, Payload, Source, ResultStatus, ResultBody)
            VALUES (@DeviceId, @MethodName, @Payload, @Source, @ResultStatus, @ResultBody);`);
}

module.exports = { insertRejected, recentUsages, insertReading, currentState, raiseAlert, clearAlert, logCommand };
