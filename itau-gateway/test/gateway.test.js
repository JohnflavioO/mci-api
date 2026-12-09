import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHandler } from "../src/server.js";
import { createItauClient } from "../src/itau.js";
import { sign, verify } from "../src/signing.js";

const SECRET = "s".repeat(40);
const config = {
  gatewaySecret: SECRET, baseUrl: "https://itau.test/checkout", stsUrl: "https://sts.test/token", clientId: "cid", clientSecret: "csec",
  companyId: "12345678", tls: {}, certExpiresAt: new Date(Date.now() + 100 * 86_400_000), siteWebhookUrl: "https://loja.test/api/public/itau-webhook",
  webhookHeaderName: "authorization", webhookHeaderValue: "Bearer hook-token", webhookAllowedIps: ["127.0.0.1"], trustProxy: false, timeoutMs: 5000,
};

async function start(itau, opts = {}) {
  const logs = [];
  const server = createServer(createHandler(config, itau, { log: (e) => logs.push(e), ...opts }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, logs, close: () => new Promise((r) => server.close(r)) };
}
function signed(path, method, body = "") {
  const ts = Math.floor(Date.now() / 1000);
  return { "X-Gateway-Timestamp": String(ts), "X-Gateway-Signature": sign(SECRET, ts, method, path, body), "X-Customer-Ip": "200.200.200.200", "Content-Type": "application/json" };
}

test("vetor de assinatura (o mesmo do teste do site)", () => {
  assert.equal(sign("segredo-de-teste-com-mais-de-32-caracteres", 1765000000, "post", "/itau/v1/orders", '{"a":1}'),
    "2032ab31e5c90403f0f9dbf2a544bc1340eb980c766cd537ed565d92935faafe");
});

test("repassa rota permitida com assinatura válida e não registra o corpo", async () => {
  const calls = [];
  const gw = await start({ call: async (c) => { calls.push(c); return { status: 201, body: '{"orderId":"o1"}' }; } });
  const body = JSON.stringify({ order: { payments: { cards: [{ cardNumber: "5258214214657871", securityCode: "977" }] } } });
  const res = await fetch(`${gw.base}/itau/v1/orders`, { method: "POST", headers: signed("/itau/v1/orders", "POST", body), body });
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { orderId: "o1" });
  assert.equal(calls[0].path, "/v1/orders");
  assert.equal(calls[0].customerIp, "200.200.200.200");
  assert.ok(!JSON.stringify(gw.logs).includes("5258214214657871"), "número do cartão apareceu no log");
  assert.ok(!JSON.stringify(gw.logs).includes("977"));
  await gw.close();
});

test("recusa assinatura inválida, reenvio da mesma requisição e rota fora da lista", async () => {
  const gw = await start({ call: async () => ({ status: 200, body: "{}" }) });
  const body = "{}";
  const headers = signed("/itau/v1/orders", "POST", body);
  assert.equal((await fetch(`${gw.base}/itau/v1/orders`, { method: "POST", headers: { ...headers, "X-Gateway-Signature": "0".repeat(64) }, body })).status, 401);
  assert.equal((await fetch(`${gw.base}/itau/v1/orders`, { method: "POST", headers, body })).status, 200);
  assert.equal((await fetch(`${gw.base}/itau/v1/orders`, { method: "POST", headers, body })).status, 401, "reenvio aceito");
  assert.equal((await fetch(`${gw.base}/itau/v1/admin/qualquer`, { method: "GET", headers: signed("/itau/v1/admin/qualquer", "GET") })).status, 404);
  const old = Math.floor(Date.now() / 1000) - 600;
  assert.equal((await fetch(`${gw.base}/itau/v1/orders/abc`, { headers: { ...signed("/itau/v1/orders/abc", "GET"), "X-Gateway-Timestamp": String(old), "X-Gateway-Signature": sign(SECRET, old, "GET", "/itau/v1/orders/abc", "") } })).status, 401);
  await gw.close();
});

test("webhook: exige IP e token, repassa assinado e devolve erro se o site falhar", async () => {
  let forwarded = null, siteOk = true;
  const gw = await start({ call: async () => ({ status: 200, body: "{}" }) }, {
    fetchFn: async (url, init) => { forwarded = { url: String(url), init }; return { ok: siteOk, status: siteOk ? 200 : 500 }; },
  });
  const body = '{"orderId":"o1","pix":{"paymentStatus":"paid"}}';
  assert.equal((await fetch(`${gw.base}/webhooks/itau`, { method: "POST", body })).status, 401);
  const res = await fetch(`${gw.base}/webhooks/itau`, { method: "POST", headers: { Authorization: "Bearer hook-token" }, body });
  assert.equal(res.status, 200);
  const h = forwarded.init.headers;
  assert.ok(verify({ secret: SECRET, timestamp: h["X-Gateway-Timestamp"], signature: h["X-Gateway-Signature"], method: "POST", path: "/api/public/itau-webhook", body }).ok);
  siteOk = false;
  assert.equal((await fetch(`${gw.base}/webhooks/itau`, { method: "POST", headers: { Authorization: "Bearer hook-token" }, body })).status, 502);
  await gw.close();
});

test("cliente do Itaú: token em cache, headers obrigatórios e renovação em 401", async () => {
  const sent = [];
  let tokenCalls = 0, rejectOnce = true;
  const transport = async (r) => {
    sent.push(r);
    if (r.url === config.stsUrl) { tokenCalls += 1; return { status: 200, body: JSON.stringify({ access_token: `tok${tokenCalls}`, expires_in: 300 }) }; }
    if (rejectOnce) { rejectOnce = false; return { status: 401, body: '{"errorMessage":"Invalid token."}' }; }
    return { status: 200, body: '{"orderId":"o1"}' };
  };
  const client = createItauClient(config, { transport });
  const res = await client.call({ method: "GET", path: "/v1/orders/o1", customerIp: "1.2.3.4" });
  assert.equal(res.status, 200);
  assert.equal(tokenCalls, 2, "deveria renovar o token após 401");
  const last = sent[sent.length - 1];
  assert.equal(last.url, "https://itau.test/checkout/v1/orders/o1");
  assert.equal(last.headers.Authorization, "Bearer tok2");
  assert.equal(last.headers["X-Company-Id"], "12345678");
  assert.equal(last.headers["X-Forwarded-For"], "1.2.3.4");
  assert.match(last.headers["X-Request-Id"], /^[0-9a-f-]{36}$/);
  await client.call({ method: "GET", path: "/v1/orders/o2", customerIp: "1.2.3.4" });
  assert.equal(tokenCalls, 2, "token em cache não deveria ser renovado");
  assert.ok(sent[0].body.includes("grant_type=client_credentials"));
});

test("health informa dias até o certificado vencer", async () => {
  const gw = await start({ call: async () => ({ status: 200, body: "{}" }) });
  const data = await (await fetch(`${gw.base}/health`)).json();
  assert.equal(data.ok, true);
  assert.ok(data.certificateExpiresInDays >= 99);
  await gw.close();
});
