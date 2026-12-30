'use strict';
/**
 * processTelemetry - triggered by IoT Hub (built-in Event Hub-compatible endpoint, consumer group "func").
 * For every message: validate -> store (or reject) -> derive values -> evaluate rules -> alert / command.
 */
const { app } = require('@azure/functions');
const { validateMessage } = require('../lib/validate');
const { evaluate, derive } = require('../lib/rules');
const db = require('../lib/db');
const pump = require('../lib/pump');

function rawText(body) {
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  if (typeof body === 'string') return body;
  try { return JSON.stringify(body); } catch { return String(body); }
}

async function handleOne(body, hubDeviceId, context) {
  const result = validateMessage(body, hubDeviceId);
  if (!result.ok) {
    context.warn(`Rejected message from ${hubDeviceId}: ${result.reason}`);
    await db.insertRejected(hubDeviceId, result.reason, rawText(body));
    return;
  }

  const rd = result.reading;
  let derived = { avgUsageLpm: null, hoursLeft: null };
  if (rd.deviceType === 'roofTank') {
    derived = derive(rd.usageLpm, await db.recentUsages(rd.deviceId, 5), rd.volumeL);
  }
  await db.insertReading(rd, derived);

  // rules use the latest reading of BOTH tanks
  const state = await db.currentState();
  const decision = evaluate(state);

  for (const type of decision.clear) {
    await db.clearAlert(type);
    context.log(`Alert cleared: ${type}`);
  }
  for (const alert of decision.raise) {
    await db.raiseAlert(alert);
    context.warn(`ALERT ${alert.type}: ${alert.message}`);
  }
  if (decision.command) {
    const { state: wanted, reason } = decision.command;
    try {
      const res = await pump.setPump(wanted);
      await db.logCommand('roof-tank-01', 'setPump', { state: wanted, reason }, 'auto', res.status, JSON.stringify(res.payload));
      context.log(`Auto command setPump=${wanted} (${reason}) -> ${res.status}`);
    } catch (err) {
      // device offline or timeout: record the failure, the rule will retry after the cooldown
      await db.logCommand('roof-tank-01', 'setPump', { state: wanted, reason }, 'auto', 504, err.message);
      context.warn(`Auto command setPump=${wanted} failed: ${err.message}`);
    }
  }
}

app.eventHub('processTelemetry', {
  connection: 'IOTHUB_EVENTHUB_CONNECTION',      // Event Hub-compatible endpoint of the IoT Hub
  eventHubName: '%IOTHUB_EVENTHUB_NAME%',
  consumerGroup: 'func',
  dataType: 'string',
  cardinality: 'many',
  handler: async (messages, context) => {
    const props = context.triggerMetadata.systemPropertiesArray || [];
    for (let i = 0; i < messages.length; i++) {
      const deviceId = props[i] && props[i]['iothub-connection-device-id'];
      try {
        await handleOne(messages[i], deviceId, context);
      } catch (err) {
        context.error(`Failed to process message ${i} from ${deviceId}: ${err.stack || err.message}`);
      }
    }
  }
});
