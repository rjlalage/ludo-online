// Online relay over public MQTT brokers (WebSocket). No server of our own is needed.
// The HOST device is the referee: it rolls every die and checks every move,
// so no other player can fake a number.
/* global mqtt */
const OVERRIDE = new URLSearchParams(location.search).get('broker');
export const BROKERS = OVERRIDE ? [OVERRIDE, OVERRIDE, OVERRIDE] : [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PREFIX = 'ludofair/v1/';

export function codeBroker(code) {
  let h = 0;
  for (const ch of code) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % BROKERS.length;
}
export function makeCode(brokerIdx) {
  while (true) {
    let c = '';
    const b = new Uint8Array(5);
    crypto.getRandomValues(b);
    for (const x of b) c += ALPH[x % ALPH.length];
    if (codeBroker(c) === brokerIdx) return c;
  }
}

function connect(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(url, { connectTimeout: 8000, reconnectPeriod: 2000, keepalive: 20, clean: true, ...opts });
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; client.end(true); reject(new Error('timeout')); } }, 9000);
    client.once('connect', () => { if (!done) { done = true; clearTimeout(t); resolve(client); } });
    client.once('error', e => { if (!done) { done = true; clearTimeout(t); client.end(true); reject(e); } });
  });
}

// Find a broker that works for the host
export async function connectHost(code, onAct, onStatus) {
  let idx = code ? codeBroker(code) : null;
  const order = idx != null ? [idx] : [0, 1, 2];
  let client, err;
  for (const i of order) {
    try {
      const c = code || makeCode(i);
      const t = PREFIX + c;
      client = await connect(BROKERS[i], { will: { topic: t + '/hb', payload: 'gone', qos: 0, retain: false } });
      code = c; idx = i;
      break;
    } catch (e) { err = e; }
  }
  if (!client) throw err || new Error('No server reachable');
  const t = PREFIX + code;
  client.subscribe(t + '/act', { qos: 1 });
  client.on('message', (topic, buf) => {
    if (topic !== t + '/act') return;
    try { onAct(JSON.parse(buf.toString())); } catch { /* ignore junk */ }
  });
  client.on('offline', () => onStatus && onStatus('offline'));
  client.on('connect', () => { client.subscribe(t + '/act', { qos: 1 }); onStatus && onStatus('online'); });
  const hb = setInterval(() => client.connected && client.publish(t + '/hb', 'alive'), 4000);
  return {
    code,
    publishState(state) { client.publish(t + '/state', JSON.stringify(state), { qos: 1, retain: true }); },
    direct(pid, msg) { client.publish(t + '/p/' + pid, JSON.stringify(msg), { qos: 1 }); },
    close() { clearInterval(hb); client.publish(t + '/state', '', { retain: true }); setTimeout(() => client.end(true), 300); },
  };
}

export async function connectClient(code, pid, onState, onDirect, onHost, onStatus) {
  const i = codeBroker(code);
  const t = PREFIX + code;
  const client = await connect(BROKERS[i], {
    will: { topic: t + '/act', payload: JSON.stringify({ type: 'leave', pid }), qos: 1, retain: false },
  });
  const sub = () => client.subscribe([t + '/state', t + '/hb', t + '/p/' + pid], { qos: 1 });
  sub();
  client.on('connect', () => { sub(); onStatus && onStatus('online'); });
  client.on('offline', () => onStatus && onStatus('offline'));
  client.on('message', (topic, buf) => {
    const s = buf.toString();
    if (topic === t + '/hb') return onHost(s);
    if (!s) { if (topic === t + '/state') onState(null); return; }
    try {
      const m = JSON.parse(s);
      if (topic === t + '/state') onState(m); else onDirect(m);
    } catch { /* ignore */ }
  });
  return {
    send(msg) { client.publish(t + '/act', JSON.stringify({ ...msg, pid }), { qos: 1 }); },
    close() { client.end(true); },
  };
}
