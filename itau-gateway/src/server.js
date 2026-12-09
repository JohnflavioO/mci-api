import { createServer } from "node:http";
import { isIP } from "node:net";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { createItauClient } from "./itau.js";
import { sign, verify } from "./signing.js";

const MAX_BODY = 1024 * 1024; // limite do Itaú Checkout (seção 4.6)
const ID = "[A-Za-z0-9-]{1,64}";

/** Únicas rotas que o gateway repassa ao Itaú. Qualquer outra resposta é 404. */
export const ALLOWED_ROUTES = [
  { method: "POST", pattern: new RegExp("^/v1/orders$"), name: "create_order" },
  { method: "GET", pattern: new RegExp(`^/v1/orders/${ID}$`), name: "get_order" },
  { method: "POST", pattern: new RegExp(`^/v1/orders/${ID}/payments/${ID}/refunds$`), name: "refund" },
  { method: "POST", pattern: new RegExp(`^/v1/orders/${ID}/payments/${ID}/captures$`), name: "capture" },
];

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(Object.assign(new Error("body_too_large"), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const json = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
};

const safeEqual = (a, b) => {
  const x = Buffer.from(a ?? ""), y = Buffer.from(b ?? "");
  return x.length === y.length && timingSafeEqual(x, y);
};

/** IP de quem chamou: com proxy confiável, o último salto do X-Forwarded-For (adicionado pelo nosso proxy). */
export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const hops = String(req.headers["x-forwarded-for"] ?? "").split(",").map((h) => h.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
}

/**
 * Handler HTTP do gateway. Nunca registra corpos (podem conter número do cartão e CVV): só método, rota,
 * status, duração e o id da requisição.
 */
export function createHandler(config, itau, { fetchFn = fetch, now = () => Date.now(), log = (e) => console.log(JSON.stringify(e)) } = {}) {
  const seen = new Map();

  return async function handler(req, res) {
    const started = now();
    const url = new URL(req.url ?? "/", "http://gateway.local");
    const done = (route, status, extra = {}) => log({ at: new Date(started).toISOString(), route, status, ms: now() - started, ...extra });

    try {
      // Saúde e dias restantes do certificado (365 dias; renovar antes de vencer).
      if (req.method === "GET" && url.pathname === "/health") {
        const days = Math.floor((config.certExpiresAt.getTime() - now()) / 86_400_000);
        json(res, 200, { ok: true, certificateExpiresInDays: days });
        return;
      }

      // Webhook do Itaú: confere IP de origem e token, e repassa ao site assinado.
      if (req.method === "POST" && url.pathname === "/webhooks/itau") {
        const ip = clientIp(req, config.trustProxy);
        if (!config.webhookAllowedIps.includes(ip)) { json(res, 403, { error: "forbidden" }); done("webhook", 403, { reason: "ip" }); return; }
        if (config.webhookHeaderValue && !safeEqual(String(req.headers[config.webhookHeaderName] ?? ""), config.webhookHeaderValue)) {
          json(res, 401, { error: "unauthorized" }); done("webhook", 401, { reason: "token" }); return;
        }
        const body = await readBody(req, 256 * 1024);
        const ts = Math.floor(now() / 1000);
        const target = new URL(config.siteWebhookUrl);
        const forwarded = await fetchFn(target, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Gateway-Timestamp": String(ts), "X-Gateway-Signature": sign(config.gatewaySecret, ts, "POST", target.pathname, body) },
          body,
          signal: AbortSignal.timeout(config.timeoutMs),
        });
        // Se o site não confirmar, respondemos erro para o Itaú tentar de novo.
        const status = forwarded.ok ? 200 : 502;
        json(res, status, { received: forwarded.ok });
        done("webhook", status, { site: forwarded.status });
        return;
      }

      // Chamadas do site ao Itaú: /itau/v1/...
      if (url.pathname.startsWith("/itau/")) {
        const path = url.pathname.slice("/itau".length);
        const route = ALLOWED_ROUTES.find((r) => r.method === req.method && r.pattern.test(path));
        if (!route) { json(res, 404, { error: "route_not_allowed" }); done("itau", 404); return; }
        const body = req.method === "POST" ? await readBody(req) : "";
        const check = verify({
          secret: config.gatewaySecret, timestamp: req.headers["x-gateway-timestamp"], signature: req.headers["x-gateway-signature"],
          method: req.method, path: url.pathname, body, now: now(), seen,
        });
        if (!check.ok) { json(res, 401, { error: "invalid_signature" }); done(route.name, 401, { reason: check.reason }); return; }
        const customerIp = String(req.headers["x-customer-ip"] ?? "");
        if (!isIP(customerIp)) { json(res, 400, { error: "invalid_customer_ip" }); done(route.name, 400); return; }
        const requestId = String(req.headers["x-request-id"] ?? "");
        const upstream = await itau.call({ method: req.method, path, body: body || undefined, customerIp, requestId: /^[0-9a-f-]{36}$/i.test(requestId) ? requestId : undefined });
        res.writeHead(upstream.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(upstream.body);
        done(route.name, upstream.status, { requestId });
        return;
      }

      json(res, 404, { error: "not_found" });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 502;
      // Timeout não significa que a operação falhou no Itaú: o site deve consultar antes de reenviar (seção 12.1.2).
      const message = error instanceof Error && error.message === "itau_timeout" ? "itau_timeout" : status === 413 ? "body_too_large" : "upstream_error";
      json(res, status, { error: message });
      done("error", status, { error: message });
    }
  };
}

// Execução direta: node src/server.js
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const config = loadConfig();
  const server = createServer(createHandler(config, createItauClient(config)));
  server.listen(config.port, config.host, () => {
    console.log(JSON.stringify({ at: new Date().toISOString(), event: "listening", port: config.port, certificateExpiresAt: config.certExpiresAt.toISOString() }));
  });
}
