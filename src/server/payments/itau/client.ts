import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { ChargeSnapshot, PaymentProvider } from "../types";
import { signGatewayRequest } from "./signing";
import { summarizeItauOrder, type ItauOrder } from "./status";

export type ItauConfig = { gatewayUrl: string; gatewaySecret: string; supabaseUrl: string; serviceRoleKey: string };

/** Configuração do Itaú Checkout (só servidor). null = integração desligada ou incompleta: nunca há fallback silencioso. */
export function itauConfig(env: Record<string, string | undefined> = process.env): ItauConfig | null {
  const gatewayUrl = (env["ITAU_GATEWAY_URL"] ?? "").replace(/\/$/, "");
  const gatewaySecret = env["ITAU_GATEWAY_SECRET"] ?? "";
  const supabaseUrl = env["SUPABASE_URL"] ?? env["VITE_SUPABASE_URL"] ?? "";
  const serviceRoleKey = env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
  if (env["ITAU_ENABLED"] !== "true" || !/^https:\/\//i.test(gatewayUrl) || gatewaySecret.length < 32 || !supabaseUrl || !serviceRoleKey) return null;
  return { gatewayUrl, gatewaySecret, supabaseUrl, serviceRoleKey };
}

/** Erro da API do Itaú. A mensagem nunca inclui o corpo enviado (pode conter dados de cartão). */
export class ItauApiError extends Error {
  constructor(public status: number, message: string, public fields: Record<string, string> = {}, public timeout = false) {
    super(message);
  }
}

type Fetch = typeof fetch;

/** Chamada ao Itaú através do gateway, assinada. Timeout de 30 s (seção 12.1.1). */
export async function itauCall<T = unknown>(
  config: ItauConfig,
  req: { method: "GET" | "POST"; path: string; body?: unknown; customerIp: string },
  fetchFn: Fetch = fetch,
): Promise<T> {
  if (!/^\/v1\/orders(\/|$)/.test(req.path)) throw new ItauApiError(400, "Rota do Itaú inválida.");
  const customerIp = isIP(req.customerIp) ? req.customerIp : "0.0.0.0";
  const gatewayPath = `/itau${req.path}`;
  const body = req.body === undefined ? "" : JSON.stringify(req.body);
  const ts = Math.floor(Date.now() / 1000);
  let res: Response;
  try {
    res = await fetchFn(config.gatewayUrl + gatewayPath, {
      method: req.method,
      headers: {
        "Content-Type": "application/json",
        "X-Gateway-Timestamp": String(ts),
        "X-Gateway-Signature": signGatewayRequest(config.gatewaySecret, ts, req.method, gatewayPath, body),
        "X-Customer-Ip": customerIp,
        "X-Request-Id": randomUUID(),
      },
      ...(body ? { body } : {}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    // Timeout não quer dizer que falhou no Itaú: consultar antes de reenviar.
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new ItauApiError(504, timeout ? "O Itaú não respondeu a tempo." : "Não foi possível falar com o Itaú.", {}, timeout);
  }
  const data = await res.json().catch(() => ({})) as T & { errorMessage?: string; error?: string; details?: { body?: Record<string, string> } };
  if (!res.ok) {
    const timeout = res.status === 504 || data.error === "itau_timeout";
    throw new ItauApiError(res.status, data.errorMessage || data.error || `Erro ${res.status} no Itaú.`, data.details?.body ?? {}, timeout);
  }
  return data;
}

export const getItauOrder = (config: ItauConfig, itauOrderId: string, customerIp = "0.0.0.0", fetchFn?: Fetch) =>
  itauCall<ItauOrder>(config, { method: "GET", path: `/v1/orders/${encodeURIComponent(itauOrderId)}`, customerIp }, fetchFn);

/**
 * Adaptador do Itaú para o contrato de provedor (types.ts). chargeId = orderId do Itaú,
 * que é gravado em orders.provider_charge_id; o id do pagamento vem da consulta.
 */
export function createItauProvider(config: ItauConfig, fetchFn?: Fetch): PaymentProvider {
  return {
    name: "itau",
    async getCharge(chargeId: string): Promise<ChargeSnapshot> {
      const summary = summarizeItauOrder(await getItauOrder(config, chargeId, "0.0.0.0", fetchFn));
      if (!summary) throw new ItauApiError(502, "Resposta do Itaú sem pedido.");
      return { chargeId: summary.itauOrderId, orderId: summary.companyOrderId, status: summary.status, amount: (summary.amountCents ?? 0) / 100 };
    },
    async requestRefund(chargeId: string, idempotencyKey: string) {
      const summary = summarizeItauOrder(await getItauOrder(config, chargeId, "0.0.0.0", fetchFn));
      if (!summary?.paymentId || summary.amountCents == null) throw new ItauApiError(502, "Pagamento do Itaú não encontrado para estorno.");
      // Mesmo endpoint para cancelamento e estorno (seção 3.5); companyRefundId fixo torna o pedido repetível.
      await itauCall(config, {
        method: "POST",
        path: `/v1/orders/${encodeURIComponent(chargeId)}/payments/${encodeURIComponent(summary.paymentId)}/refunds`,
        body: { companyRefundId: idempotencyKey.slice(0, 50), refundAmount: summary.amountCents },
        customerIp: "0.0.0.0",
      }, fetchFn);
    },
  };
}
