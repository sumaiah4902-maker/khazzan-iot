'use strict';
/**
 * Message validation for Khazzan telemetry.
 * Returns { ok: true, reading } or { ok: false, reason }.
 */

const DEVICE_TYPES = {
  'roof-tank-01': 'roofTank',
  'ground-tank-01': 'groundTank'
};

const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;   // device time may be at most 10 min ahead of the cloud

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function inRange(v, min, max) {
  return isNum(v) && v >= min && v <= max;
}

/**
 * @param {unknown} body      message body (object, string or Buffer)
 * @param {string} hubDeviceId device id taken from IoT Hub system properties (cannot be spoofed by the payload)
 */
function validateMessage(body, hubDeviceId) {
  let msg = body;
  if (Buffer.isBuffer(msg)) msg = msg.toString('utf8');
  if (typeof msg === 'string') {
    try {
      msg = JSON.parse(msg);
    } catch {
      return { ok: false, reason: 'Body is not valid JSON' };
    }
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return { ok: false, reason: 'Body is not a JSON object' };
  }

  const errors = [];
  const expectedType = DEVICE_TYPES[hubDeviceId];
  if (!expectedType) errors.push(`Unknown device "${hubDeviceId}"`);
  if (msg.deviceId !== hubDeviceId) errors.push('deviceId in payload does not match the authenticated device');
  if (msg.deviceType !== expectedType) errors.push(`deviceType must be "${expectedType}"`);
  if (!Number.isInteger(msg.seq) || msg.seq < 0) errors.push('seq must be a non-negative integer');

  const ts = typeof msg.ts === 'string' ? Date.parse(msg.ts) : NaN;
  if (Number.isNaN(ts)) errors.push('ts must be an ISO 8601 time');
  else if (ts - Date.now() > MAX_CLOCK_SKEW_MS) errors.push('ts is in the future');

  if (!inRange(msg.levelPct, 0, 100)) errors.push('levelPct must be a number from 0 to 100');
  if (!inRange(msg.volumeL, 0, 20000)) errors.push('volumeL must be a number from 0 to 20000');

  if (expectedType === 'roofTank') {
    if (!inRange(msg.usageLpm, 0, 200)) errors.push('usageLpm must be a number from 0 to 200');
    if (msg.pumpState !== 'on' && msg.pumpState !== 'off') errors.push('pumpState must be "on" or "off"');
  }
  if (expectedType === 'groundTank') {
    if (!inRange(msg.cityInflowLpm, 0, 200)) errors.push('cityInflowLpm must be a number from 0 to 200');
    if (typeof msg.mainsPower !== 'boolean') errors.push('mainsPower must be true or false');
  }

  if (errors.length) return { ok: false, reason: errors.join('; ') };

  return {
    ok: true,
    reading: {
      deviceId: hubDeviceId,
      deviceType: expectedType,
      seq: msg.seq,
      deviceTs: new Date(ts),
      levelPct: Math.round(msg.levelPct * 10) / 10,
      volumeL: Math.round(msg.volumeL),
      usageLpm: expectedType === 'roofTank' ? msg.usageLpm : null,
      pumpState: expectedType === 'roofTank' ? msg.pumpState : null,
      cityInflowLpm: expectedType === 'groundTank' ? msg.cityInflowLpm : null,
      mainsPower: expectedType === 'groundTank' ? msg.mainsPower : null
    }
  };
}

module.exports = { validateMessage, DEVICE_TYPES };
