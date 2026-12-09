// Assinatura das chamadas entre o site (Vercel) e o gateway, nos dois sentidos.
// O mesmo algoritmo está em src/server/payments/itau/signing.ts no site; os testes dos dois lados usam o mesmo vetor.
//
// assinatura = HMAC-SHA256(segredo, `${timestamp}.${MÉTODO}.${caminho}.${sha256(corpo)}`) em hexadecimal
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const MAX_SKEW_SECONDS = 60;

export function bodyHash(body) {
  return createHash("sha256").update(body ?? "").digest("hex");
}

export function sign(secret, timestamp, method, path, body) {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${method.toUpperCase()}.${path}.${bodyHash(body)}`)
    .digest("hex");
}

/**
 * Confere assinatura e horário. `seen` (Map assinatura -> expiração) bloqueia a reutilização da mesma
 * requisição dentro da janela, para que uma cobrança interceptada não possa ser reenviada.
 */
export function verify({ secret, timestamp, signature, method, path, body, now = Date.now(), seen }) {
  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(now / 1000 - ts) > MAX_SKEW_SECONDS) return { ok: false, reason: "expired" };
  if (typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) return { ok: false, reason: "malformed" };
  const expected = Buffer.from(sign(secret, ts, method, path, body), "hex");
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return { ok: false, reason: "invalid" };
  if (seen) {
    for (const [key, until] of seen) if (until < now) seen.delete(key);
    if (seen.has(signature)) return { ok: false, reason: "replayed" };
    seen.set(signature, now + MAX_SKEW_SECONDS * 2 * 1000);
  }
  return { ok: true };
}
