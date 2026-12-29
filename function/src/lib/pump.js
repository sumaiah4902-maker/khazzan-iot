'use strict';
/** Cloud-to-device: invoke the direct method "setPump" on the roof tank device. */
const { Client } = require('azure-iothub');

let client = null;

function getClient() {
  if (!client) {
    const conn = process.env.IOTHUB_SERVICE_CONNECTION;   // shared access policy "service" (ServiceConnect only)
    if (!conn) throw new Error('IOTHUB_SERVICE_CONNECTION is not configured');
    client = Client.fromConnectionString(conn);
  }
  return client;
}

/**
 * @param {'on'|'off'} state
 * @returns {Promise<{status:number, payload:any}>}
 */
async function setPump(state) {
  const result = await getClient().invokeDeviceMethod('roof-tank-01', {
    methodName: 'setPump',
    payload: { state },
    responseTimeoutInSeconds: 15,
    connectTimeoutInSeconds: 10
  });
  return { status: result.result.status, payload: result.result.payload };
}

module.exports = { setPump };
