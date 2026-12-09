import { itauCall, ItauApiError, type ItauConfig } from "./client";
import { toCents } from "./status";

/** Data/hora em ISO 8601 no fuso de Brasília (UTC-03:00, sem horário de verão), como o Itaú pede. */
export function toBrasiliaIso(date: Date) {
  const shifted = new Date(date.getTime() - 3 * 3_600_000);
  return shifted.toISOString().replace(/\.\d{3}Z$/, "-03:00");
}

/** Corpo do POST /v1/orders para Pix com QR Code dinâmico (seção 5.2.4). */
export function buildPixOrder(orderId: string, totalReais: number, expiresAt: Date) {
  const cents = toCents(totalReais);
  if (!Number.isInteger(cents) || cents <= 0) throw new ItauApiError(400, "Valor do pedido inválido para Pix.");
  return {
    order: {
      companyOrderId: orderId,
      orderAmount: cents,
      currency: "BRL",
      payments: { pix: [{ type: "DYNAMIC_QR_CODE", companyPaymentId: orderId, paymentAmount: cents, expirationDate: toBrasiliaIso(expiresAt) }] },
    },
  };
}

export type PixCharge = { itauOrderId: string; paymentId: string | null; txId: string | null; emv: string; qrBase64: string | null; expiresAt: string };

type PixResponse = {
  orderId?: string;
  payments?: { pix?: Array<{ paymentId?: string; txId?: string; emv?: string; base64?: string; expirationDateTime?: string }> };
};

/** Emite a cobrança Pix no Itaú. Devolve o QR Code (Base64), o Copia e Cola (EMV) e a expiração. */
export async function createPixCharge(
  config: ItauConfig,
  input: { orderId: string; total: number; customerIp: string; expirationMinutes: number; now?: Date },
  fetchFn?: typeof fetch,
): Promise<PixCharge> {
  const minutes = Math.min(1440, Math.max(5, Math.round(input.expirationMinutes)));
  const expires = new Date((input.now ?? new Date()).getTime() + minutes * 60_000);
  const data = await itauCall<PixResponse>(config, {
    method: "POST", path: "/v1/orders", body: buildPixOrder(input.orderId, input.total, expires), customerIp: input.customerIp,
  }, fetchFn);
  const pix = data.payments?.pix?.[0];
  if (typeof data.orderId !== "string" || !pix || typeof pix.emv !== "string" || !pix.emv) {
    throw new ItauApiError(502, "O Itaú não devolveu o QR Code do Pix.");
  }
  return {
    itauOrderId: data.orderId,
    paymentId: pix.paymentId ?? null,
    txId: pix.txId ?? null,
    emv: pix.emv,
    qrBase64: typeof pix.base64 === "string" && /^[A-Za-z0-9+/=]+$/.test(pix.base64) ? pix.base64 : null,
    expiresAt: pix.expirationDateTime && Number.isFinite(Date.parse(pix.expirationDateTime)) ? new Date(pix.expirationDateTime).toISOString() : expires.toISOString(),
  };
}
