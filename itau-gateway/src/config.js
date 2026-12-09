import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";

// IPs de saída dos webhooks do Itaú Checkout (seção 11.1 da documentação v3.3).
const ITAU_WEBHOOK_IPS = ["18.96.64.24", "18.96.64.25", "18.96.64.26", "18.96.64.27", "18.96.64.28", "18.96.64.29"];

function required(env, name) {
  const value = (env[name] ?? "").trim();
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`);
  return value;
}

/** Lê e valida a configuração. Falha cedo, com o nome da variável, e nunca imprime valores. */
export function loadConfig(env = process.env, readFile = (p) => readFileSync(p)) {
  const gatewaySecret = required(env, "GATEWAY_SECRET");
  if (gatewaySecret.length < 32) throw new Error("GATEWAY_SECRET precisa ter pelo menos 32 caracteres.");
  const baseUrl = required(env, "ITAU_BASE_URL").replace(/\/$/, "");
  if (!/^https:\/\//.test(baseUrl)) throw new Error("ITAU_BASE_URL precisa ser https.");
  const siteWebhookUrl = required(env, "SITE_WEBHOOK_URL");
  if (!/^https:\/\//.test(siteWebhookUrl)) throw new Error("SITE_WEBHOOK_URL precisa ser https.");
  const companyId = required(env, "ITAU_COMPANY_ID");
  if (!/^\d{1,9}$/.test(companyId)) throw new Error("ITAU_COMPANY_ID (código PV) deve ter até 9 dígitos.");

  const cert = readFile(required(env, "ITAU_CERT_PATH"));
  const key = readFile(required(env, "ITAU_KEY_PATH"));
  const ca = env["ITAU_CA_PATH"] ? readFile(env["ITAU_CA_PATH"]) : undefined;
  const certExpiresAt = new Date(new X509Certificate(cert).validTo);

  return {
    port: Number(env["PORT"] ?? 8080),
    host: env["HOST"] ?? "127.0.0.1",
    // Atrás do proxy TLS (Caddy/nginx) o IP real do Itaú vem no último X-Forwarded-For.
    trustProxy: env["TRUST_PROXY"] === "true",
    gatewaySecret,
    baseUrl,
    stsUrl: (env["ITAU_STS_URL"] ?? "https://sts.itau.com.br/as/token.oauth2").trim(),
    clientId: required(env, "ITAU_CLIENT_ID"),
    clientSecret: required(env, "ITAU_CLIENT_SECRET"),
    companyId,
    tls: { cert, key, ...(ca ? { ca } : {}) },
    certExpiresAt,
    siteWebhookUrl,
    // Token ou header que a Rede envia nos webhooks (cadastrado na Central E-Commerce).
    webhookHeaderName: (env["ITAU_WEBHOOK_HEADER"] ?? "authorization").toLowerCase(),
    webhookHeaderValue: env["ITAU_WEBHOOK_TOKEN"] ? (env["ITAU_WEBHOOK_HEADER"] ? env["ITAU_WEBHOOK_TOKEN"] : `Bearer ${env["ITAU_WEBHOOK_TOKEN"]}`) : null,
    webhookAllowedIps: (env["WEBHOOK_ALLOWED_IPS"] ?? ITAU_WEBHOOK_IPS.join(",")).split(",").map((ip) => ip.trim()).filter(Boolean),
    timeoutMs: 30_000,
  };
}
