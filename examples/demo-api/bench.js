const { spawn } = require('node:child_process');
const ROUNDS = Number(process.argv[2] ?? 5), N = Number(process.argv[3] ?? 4000), C = Number(process.argv[4] ?? 16);
const PATHS = ['/products?category=books', '/users/3'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUp(port) {
  for (let i = 0; i < 100; i++) { try { await fetch(`http://localhost:${port}/users/1`); return; } catch { await sleep(200); } }
  throw new Error('API não subiu');
}

async function load(port) {
  const lat = [];
  let next = 0;
  const worker = async () => {
    while (next < N) {
      const i = next++;
      const t = process.hrtime.bigint();
      await (await fetch(`http://localhost:${port}${PATHS[i % PATHS.length]}`)).arrayBuffer();
      lat.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
  };
  const t0 = Date.now();
  await Promise.all(Array.from({ length: C }, worker));
  const secs = (Date.now() - t0) / 1000;
  lat.sort((a, b) => a - b);
  const q = (p) => lat[Math.floor(p * (lat.length - 1))];
  return { p50: q(0.5), p95: q(0.95), p99: q(0.99), rps: N / secs };
}

async function run(mode, port) {
  const child = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), ENDPOINTLENS: mode }, stdio: 'ignore' });
  try {
    await waitUp(port);
    await load(port);
    const r = await load(port);
    const pid = child.pid;
    const mem = await new Promise((res) => {
      const ps = spawn('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64`]);
      let out = ''; ps.stdout.on('data', (d) => (out += d)); ps.on('close', () => res(Number(out.trim()) / 1048576));
    });
    return { ...r, memMB: mem };
  } finally { child.kill(); await sleep(500); }
}

(async () => {
  const MODES = (process.env.MODES ?? 'off,on').split(',');
  const res = Object.fromEntries(MODES.map((m) => [m, []]));
  for (let i = 0; i < ROUNDS; i++) {
    for (const mode of i % 2 ? [...MODES].reverse() : MODES) res[mode].push(await run(mode, 3100 + i));
  }
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const summary = {};
  for (const mode of MODES) summary[mode] = Object.fromEntries(['p50', 'p95', 'p99', 'rps', 'memMB'].map((k) => [k, +med(res[mode].map((r) => r[k])).toFixed(3)]));
  for (const mode of MODES.filter((m) => m !== 'off')) {
    summary[`overhead_${mode}`] = Object.fromEntries(['p50', 'p95', 'p99', 'memMB', 'rps'].map((k) => [k, `${(100 * (summary[mode][k] / summary.off[k] - 1)).toFixed(1)}%`]));
  }
  console.log(JSON.stringify({ rounds: ROUNDS, requests: N, concurrency: C, ...summary, raw: res }, null, 1));
})();
