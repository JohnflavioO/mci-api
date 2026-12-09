// Assinatura entre o site e o itau-gateway. Mesmo algoritmo de itau-gateway/src/signing.js
// (os dois lados testam o mesmo vetor).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const MAX_SKEW_SECONDS = 60;

const bodyHash = (body: string) => createHash("sha256").update(body).digest("hex");

export function signGatewayRequest(secret: string, timestamp: number, method: string, path: string, body: string) {
  return createHmac("sha256", secret).update(`${timestamp}.${method.toUpperCase()}.${path}.${bodyHash(body)}`).digest("hex");
}

/** Confere a assinatura de um webhook repassado pelo gateway. */
export function verifyGatewaySignature(a: { secret: string; timestamp: string | null; signature: string | null; method: string; path: string; body: string; now?: number }) {
  const ts = Number(a.timestamp);
  const now = a.now ?? Date.now();
  if (!Number.isInteger(ts) || Math.abs(now / 1000 - ts) > MAX_SKEW_SECONDS) return false;
  if (!a.signature || !/^[0-9a-f]{64}$/.test(a.signature)) return false;
  const expected = Buffer.from(signGatewayRequest(a.secret, ts, a.method, a.path, a.body), "hex");
  return timingSafeEqual(expected, Buffer.from(a.signature, "hex"));
}
