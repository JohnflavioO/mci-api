import type { NormalizedStatus } from "../types";
import { summarizeItauOrder, type ItauOrder, type ItauPaymentSummary } from "./status";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITAU_ID = /^[A-Za-z0-9-]{1,64}$/;

export type ReconcileDeps = {
  /** Consulta o pedido no Itaú (fonte da verdade). */
  getItauOrder(itauOrderId: string): Promise<ItauOrder>;
  /** Pedido da loja: só o necessário para conferir que a cobrança é dele. */
  loadOrder(orderId: string): Promise<{ id: string; provider: string | null; itau_order_id: string | null; status: string } | null>;
  /** Grava os dados do pagamento (bandeira, final, autorização, NSU...). Nunca número de cartão. */
  saveDetails(orderId: string, summary: ItauPaymentSummary): Promise<void>;
  /** apply_payment_status (idempotente; confere valor e transições no banco). */
  applyStatus(a: { orderId: string; chargeId: string; status: NormalizedStatus; eventId: string; amount: number }): Promise<string>;
};

export type ReconcileResult = { http: number; outcome: string };

/**
 * Concilia um pedido do Itaú com o pedido da loja. O aviso (webhook ou retorno) só traz o id: o status
 * vem sempre da consulta ao Itaú, como já é feito com a InfinitePay.
 * Erro temporário => 5xx (o gateway devolve erro ao Itaú, que reenvia).
 */
export async function reconcileItauOrder(itauOrderId: string, deps: ReconcileDeps): Promise<ReconcileResult> {
  if (!ITAU_ID.test(itauOrderId)) return { http: 200, outcome: "invalid_reference" };
  let summary: ItauPaymentSummary | null;
  try { summary = summarizeItauOrder(await deps.getItauOrder(itauOrderId)); } catch { return { http: 502, outcome: "itau_unavailable" }; }
  if (!summary) return { http: 200, outcome: "itau_order_not_found" };
  if (!summary.companyOrderId || !UUID.test(summary.companyOrderId)) return { http: 200, outcome: "unknown_order" };
  if (!summary.status) return { http: 200, outcome: "status_needs_review" };

  let order;
  try { order = await deps.loadOrder(summary.companyOrderId); } catch { return { http: 503, outcome: "order_lookup_failed" }; }
  if (!order) return { http: 200, outcome: "unknown_order" };
  // A cobrança precisa ser deste pedido e deste provedor.
  if (order.provider !== "itau" || (order.itau_order_id && order.itau_order_id !== summary.itauOrderId)) return { http: 200, outcome: "charge_mismatch" };

  // Cancelamento de algo que já estava pago é estorno (cartão cancelado no mesmo dia, por exemplo).
  const status = summary.status === "canceled" && (order.status === "paid" || order.status === "refund_required") ? "refunded" : summary.status;
  try { await deps.saveDetails(order.id, summary); } catch { return { http: 503, outcome: "details_save_failed" }; }
  try {
    const applied = await deps.applyStatus({
      orderId: order.id, chargeId: summary.itauOrderId, status,
      eventId: `itau:${summary.itauOrderId}:${summary.paymentId ?? "-"}:${status}`,
      amount: (summary.amountCents ?? 0) / 100,
    });
    return { http: 200, outcome: applied };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "23514" || code === "P0002" || code === "22023") return { http: 200, outcome: `rejected_${code}` };
    return { http: 503, outcome: "status_update_failed" };
  }
}
