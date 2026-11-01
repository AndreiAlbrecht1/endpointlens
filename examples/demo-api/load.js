const base = process.env.API ?? 'http://localhost:3000';
const end = Date.now() + 1000 * Number(process.argv[2] ?? 120);
const skus = Array.from({ length: 30 }, (_, i) => `SKU-${i}`);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rand = (n) => 1 + Math.floor(Math.random() * n);

async function hit(method, path, body) {
  try {
    await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  } catch {}
}

(async () => {
  while (Date.now() < end) {
    const r = Math.random();
    if (r < 0.3) await hit('GET', `/users/${rand(60)}`);
    else if (r < 0.5) await hit('GET', `/products?category=${pick(['books', 'games', 'tools'])}`);
    else if (r < 0.8) await hit('POST', '/orders', { userId: rand(55), items: [{ sku: pick(skus), quantity: rand(25) }], coupon: pick([undefined, 'WELCOME10', 'VIP20', 'GAME5']) });
    else if (r < 0.9) await hit('GET', '/orders/report');
    else await hit('POST', '/orders/import', [{ userId: 1, items: [] }]);
  }
})();
