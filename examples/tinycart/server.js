// TinyCart: a deliberately buggy demo shop used to show IssueCapsule.
// The bug: /api/coupons returns the discount as the string "10%", and the
// browser code divides it by 100, so the total becomes NaN.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./public/', import.meta.url));
const port = Number(process.env.PORT || 4173);
// Synthetic, fake value used only to show that IssueCapsule redacts it.
const demoToken = process.env.TINYCART_API_TOKEN || 'tc_live_51HfakeDEMOtoken0000000000';

const coupons = { SAVE10: '10%', WELCOME5: 5 };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/session') {
    res.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': `tc_session=sess_${demoToken.slice(-8)}; HttpOnly; Path=/`,
    });
    return res.end(JSON.stringify({ token: demoToken, user: 'demo@example.test' }));
  }
  if (url.pathname === '/api/cart') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ items: [{ name: 'Brake pads', price: 30 }, { name: 'Wiper blades', price: 20 }] }));
  }
  if (url.pathname === '/api/coupons' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { code } = JSON.parse(body || '{}');
    if (!(code in coupons)) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unknown coupon' }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ code, discount: coupons[code] }));
  }
  if (url.pathname === '/api/recommendations') {
    res.writeHead(503, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'recommendations offline' }));
  }
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (file.includes('..')) { res.writeHead(400); return res.end(); }
  try {
    const data = await readFile(join(root, file));
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
server.listen(port, '127.0.0.1', () => console.log(`TinyCart on http://127.0.0.1:${port}`));
