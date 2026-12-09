import { request as httpsRequest } from "node:https";
import { randomUUID } from "node:crypto";

/** Chamada HTTPS com o certificado do cliente (mTLS). Retorna status e corpo em texto; nunca registra o corpo. */
export function httpsTransport({ method, url, headers, body, tls, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method, headers, ...tls, minVersion: "TLSv1.2" }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("itau_timeout")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Cliente do Itaú Checkout: token OAuth (5 min) em cache com renovação antecipada e
 * repasse das chamadas com os headers obrigatórios (Authorization, X-Company-Id, X-Forwarded-For, X-Request-Id).
 */
export function createItauClient(config, { transport = httpsTransport, now = () => Date.now() } = {}) {
  let cached = null; // { token, until }
  let inflight = null;

  async function fetchToken() {
    const form = new URLSearchParams({ grant_type: "client_credentials", client_id: config.clientId, client_secret: config.clientSecret }).toString();
    const res = await transport({
      method: "POST", url: config.stsUrl, tls: config.tls, timeoutMs: config.timeoutMs, body: form,
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(form) },
    });
    if (res.status !== 200) throw new Error(`itau_token_http_${res.status}`);
    const data = JSON.parse(res.body);
    if (typeof data.access_token !== "string" || !data.access_token) throw new Error("itau_token_missing");
    const ttl = Number(data.expires_in) > 0 ? Number(data.expires_in) : 300;
    // Renova 60 s antes de vencer (o token vale 5 minutos).
    cached = { token: data.access_token, until: now() + Math.max(30, ttl - 60) * 1000 };
    return cached.token;
  }

  async function token(force = false) {
    if (!force && cached && cached.until > now()) return cached.token;
    // Várias requisições simultâneas reaproveitam a mesma renovação.
    inflight ??= fetchToken().finally(() => { inflight = null; });
    return inflight;
  }

  async function call({ method, path, body, customerIp, requestId }) {
    const send = async (accessToken) => transport({
      method, url: config.baseUrl + path, tls: config.tls, timeoutMs: config.timeoutMs, body,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "X-Company-Id": config.companyId,
        "X-Forwarded-For": customerIp,
        "X-Request-Id": requestId || randomUUID(),
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
      },
    });
    let res = await send(await token());
    // 401 = token recusado: a operação não foi processada, então é seguro renovar e tentar uma vez.
    if (res.status === 401) res = await send(await token(true));
    return res;
  }

  return { call, token };
}
