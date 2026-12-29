'use strict';
/**
 * Alert rules and automatic pump control for Khazzan.
 * Pure logic: no database or network calls, so it can be unit-tested.
 *
 *   LOW_LEVEL  roof tank below 20 %                     -> alert, start the pump if it is safe
 *   DRY_RUN    pump running while ground tank below 5 % -> alert, stop the pump
 *   OVERFLOW   pump running while roof tank at 95 %+    -> alert, stop the pump
 *   Normal stop: pump is switched off when the roof tank reaches 90 % (no alert).
 */

const RULES = {
  LOW_LEVEL_PCT: 20,        // alert when the roof level is strictly below this
  LOW_LEVEL_CLEAR_PCT: 25,  // hysteresis: alert clears at or above this
  FULL_STOP_PCT: 90,        // normal automatic stop
  OVERFLOW_PCT: 95,         // pump still running at this level = overflow alert
  DRY_RUN_PCT: 5,           // ground tank below this with the pump running = dry run
  DRY_RUN_CLEAR_PCT: 10,
  MIN_GROUND_TO_START_PCT: 10,
  COMMAND_COOLDOWN_MS: 60 * 1000,   // do not repeat the same command within 60 s
  STALE_MS: 5 * 60 * 1000           // a reading older than 5 min is not trusted for automation
};

/**
 * @param {object} p
 * @param {object|null} p.roof   latest roof reading  { levelPct, pumpState, receivedAt }
 * @param {object|null} p.ground latest ground reading { levelPct, mainsPower, receivedAt }
 * @param {Set<string>} p.openAlerts alert types currently open
 * @param {{state:string, at:Date}|null} p.lastAutoCommand
 * @param {Date} [p.now]
 * @returns {{ raise: Array<{type,deviceId,message,levelPct,autoAction}>, clear: string[], command: null|{state:string, reason:string} }}
 */
function evaluate({ roof, ground, openAlerts, lastAutoCommand, now = new Date() }) {
  const out = { raise: [], clear: [], command: null };
  if (!roof) return out;

  const fresh = (r) => r && now - new Date(r.receivedAt) <= RULES.STALE_MS;
  const pumpOn = roof.pumpState === 'on';
  const groundOk = fresh(ground);

  const wantCommand = (state, reason) => {
    const recent = lastAutoCommand && lastAutoCommand.state === state &&
      now - new Date(lastAutoCommand.at) < RULES.COMMAND_COOLDOWN_MS;
    if (!recent && !out.command) out.command = { state, reason };
  };

  // ---- DRY_RUN (checked first: protecting the pump wins)
  const dryRun = pumpOn && groundOk && ground.levelPct < RULES.DRY_RUN_PCT;
  if (dryRun) {
    wantCommand('off', 'dry run protection');
    if (!openAlerts.has('DRY_RUN')) {
      out.raise.push({
        type: 'DRY_RUN', deviceId: 'ground-tank-01', levelPct: ground.levelPct,
        message: `Pump running but ground tank is only ${ground.levelPct}% - pump stopped to prevent damage`,
        autoAction: 'setPump off'
      });
    }
  } else if (openAlerts.has('DRY_RUN') && (!pumpOn || (groundOk && ground.levelPct >= RULES.DRY_RUN_CLEAR_PCT))) {
    out.clear.push('DRY_RUN');
  }

  // ---- OVERFLOW
  if (pumpOn && roof.levelPct >= RULES.OVERFLOW_PCT) {
    wantCommand('off', 'overflow protection');
    if (!openAlerts.has('OVERFLOW')) {
      out.raise.push({
        type: 'OVERFLOW', deviceId: 'roof-tank-01', levelPct: roof.levelPct,
        message: `Roof tank at ${roof.levelPct}% with the pump still running - pump stopped`,
        autoAction: 'setPump off'
      });
    }
  } else if (openAlerts.has('OVERFLOW') && (!pumpOn || roof.levelPct < RULES.FULL_STOP_PCT)) {
    out.clear.push('OVERFLOW');
  } else if (pumpOn && roof.levelPct >= RULES.FULL_STOP_PCT) {
    wantCommand('off', 'roof tank full');
  }

  // ---- LOW_LEVEL
  if (roof.levelPct < RULES.LOW_LEVEL_PCT) {
    let action = null;
    if (!pumpOn) {
      if (!groundOk) action = 'no recent ground reading - pump not started';
      else if (!ground.mainsPower) action = 'waiting for mains power';
      else if (ground.levelPct < RULES.MIN_GROUND_TO_START_PCT) action = 'ground tank too low - pump not started';
      else { action = 'setPump on'; wantCommand('on', 'roof tank low'); }
    }
    if (!openAlerts.has('LOW_LEVEL')) {
      out.raise.push({
        type: 'LOW_LEVEL', deviceId: 'roof-tank-01', levelPct: roof.levelPct,
        message: `Roof tank low: ${roof.levelPct}% (threshold ${RULES.LOW_LEVEL_PCT}%)`,
        autoAction: action
      });
    }
  } else if (openAlerts.has('LOW_LEVEL') && roof.levelPct >= RULES.LOW_LEVEL_CLEAR_PCT) {
    out.clear.push('LOW_LEVEL');
  }

  return out;
}

/** Rolling average of usage and the derived "hours of water left". */
function derive(currentUsage, previousUsages, volumeL) {
  const values = [currentUsage, ...previousUsages].filter((v) => typeof v === 'number').slice(0, 6);
  if (!values.length) return { avgUsageLpm: null, hoursLeft: null };
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const hoursLeft = avg > 0.1 ? Math.min(999, volumeL / avg / 60) : null;
  return {
    avgUsageLpm: Math.round(avg * 10) / 10,
    hoursLeft: hoursLeft === null ? null : Math.round(hoursLeft * 10) / 10
  };
}

module.exports = { evaluate, derive, RULES };
