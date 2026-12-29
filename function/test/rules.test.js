'use strict';
const assert = require('assert');
const { evaluate, derive } = require('../src/lib/rules');
const { validateMessage } = require('../src/lib/validate');

const now = new Date();
const g = (levelPct, mainsPower = true) => ({ levelPct, mainsPower, receivedAt: now });
const r = (levelPct, pumpState = 'off') => ({ levelPct, pumpState, receivedAt: now });
const run = (roof, ground, open = [], last = null) => evaluate({ roof, ground, openAlerts: new Set(open), lastAutoCommand: last, now });

// threshold exactly 20 % -> no alert
assert.deepStrictEqual(run(r(20), g(70)).raise, []);
// 19.9 % -> LOW_LEVEL + start pump
let d = run(r(19.9), g(70));
assert.strictEqual(d.raise[0].type, 'LOW_LEVEL'); assert.deepStrictEqual(d.command, { state: 'on', reason: 'roof tank low' });
// low but power cut -> alert, no command
d = run(r(15), g(70, false));
assert.strictEqual(d.raise[0].autoAction, 'waiting for mains power'); assert.strictEqual(d.command, null);
// power returns while alert open -> command, no duplicate alert
d = run(r(12), g(70, true), ['LOW_LEVEL']);
assert.strictEqual(d.raise.length, 0); assert.strictEqual(d.command.state, 'on');
// cooldown
d = run(r(12), g(70), ['LOW_LEVEL'], { state: 'on', at: new Date(now - 20000) });
assert.strictEqual(d.command, null);
// dry run
d = run(r(40, 'on'), g(3));
assert.strictEqual(d.raise[0].type, 'DRY_RUN'); assert.strictEqual(d.command.state, 'off');
// normal full stop at 90, no alert
d = run(r(91, 'on'), g(60));
assert.strictEqual(d.raise.length, 0); assert.strictEqual(d.command.state, 'off');
// overflow
d = run(r(96, 'on'), g(60));
assert.strictEqual(d.raise[0].type, 'OVERFLOW');
// clear low level at 25
d = run(r(26, 'on'), g(60), ['LOW_LEVEL']);
assert.deepStrictEqual(d.clear, ['LOW_LEVEL']);
// derived
assert.deepStrictEqual(derive(10, [10, 10], 600), { avgUsageLpm: 10, hoursLeft: 1 });

// validation
const ok = { deviceId: 'roof-tank-01', deviceType: 'roofTank', ts: now.toISOString(), seq: 1, levelPct: 50, volumeL: 1000, usageLpm: 5, pumpState: 'off' };
assert.ok(validateMessage(ok, 'roof-tank-01').ok);
assert.ok(validateMessage(JSON.stringify(ok), 'roof-tank-01').ok);
assert.strictEqual(validateMessage('{"deviceId":"roof-tank-01","levelPct":"abc", "seq":', 'roof-tank-01').reason, 'Body is not valid JSON');
assert.ok(!validateMessage({ ...ok, levelPct: 140 }, 'roof-tank-01').ok);
assert.ok(!validateMessage(ok, 'ground-tank-01').ok);   // spoofed device id
console.log('All rule and validation tests passed');
