const money = (n) => `£${Number(n).toFixed(2)}`;
let subtotal = 0;

const session = await fetch('/api/session').then((r) => r.json());
const headers = { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' };

const cart = await fetch('/api/cart', { headers }).then((r) => r.json());
subtotal = cart.items.reduce((sum, item) => sum + item.price, 0);
document.querySelector('#items').innerHTML = cart.items.map((i) => `<li>${i.name} — ${money(i.price)}</li>`).join('');
document.querySelector('#subtotal').textContent = money(subtotal);
document.querySelector('#total').textContent = money(subtotal);

// Unrelated noise: a flaky side panel that fails in every environment.
fetch('/api/recommendations').then((r) => { if (!r.ok) console.warn('recommendations unavailable', r.status); });

document.querySelector('#coupon-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = document.querySelector('#coupon').value.trim().toUpperCase();
  const res = await fetch('/api/coupons', { method: 'POST', headers, body: JSON.stringify({ code, card: '4242424242424242' }) });
  const data = await res.json();
  if (!res.ok) { document.querySelector('#message').textContent = data.error; return; }
  // BUG: data.discount may be "10%" (string) — the arithmetic produces NaN.
  const total = subtotal * (1 - data.discount / 100);
  if (Number.isNaN(total)) console.error(`coupon ${code} produced NaN total from discount=${JSON.stringify(data.discount)} for token ${session.token}`);
  document.querySelector('#total').textContent = money(total);
  document.querySelector('#message').textContent = `Applied ${code}`;
});
