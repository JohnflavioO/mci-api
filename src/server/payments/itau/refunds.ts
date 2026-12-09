import { createClient } from "@supabase/supabase-js";
import { createItauProvider, type ItauConfig } from "./client";
import { itauReconcileDeps } from "./deps";
import { reconcileItauOrder, type ReconcileResult } from "./reconcile";

export type RefundJob = { orderId: string; chargeId: string; idempotencyKey: string };

export type RefundWorkerDeps = {
  claim(): Promise<RefundJob | null>;
  requestRefund(chargeId: string, idempotencyKey: string): Promise<void>;
  markRequested(orderId: string): Promise<void>;
  recordFailure(orderId: string, error: string): Promise<void>;
  /** Pedidos do Itaú com estorno já pedido e ainda sem confirmação (orderId do Itaú). */
  listAwaiting(): Promise<string[]>;
  reconcile(itauOrderId: string): Promise<ReconcileResult>;
};

/**
 * 1. Pede ao Itaú o estorno dos pedidos em refund_required (pagos e que não podem ser atendidos,
 *    ex.: sem estoque ou pagos depois de cancelados). Cada pedido é pedido UMA vez (refund_requested_at).
 * 2. Confere no Itaú os estornos já pedidos; quando o Itaú confirma, o pedido vira 'refunded'.
 * No Pix a devolução é assíncrona e pode ser feita até 90 dias após o pagamento (seção 5.2.6).
 */
export async function runItauRefunds(deps: RefundWorkerDeps, max = 10) {
  const requested: { orderId: string; ok: boolean }[] = [];
  for (let i = 0; i < max; i++) {
    const job = await deps.claim();
    if (!job) break;
    try {
      await deps.requestRefund(job.chargeId, job.idempotencyKey);
      await deps.markRequested(job.orderId);
      requested.push({ orderId: job.orderId, ok: true });
    } catch (error) {
      await deps.recordFailure(job.orderId, error instanceof Error ? error.message : "erro").catch(() => undefined);
      requested.push({ orderId: job.orderId, ok: false });
    }
  }
  const confirmed: { itauOrderId: string; outcome: string }[] = [];
  for (const itauOrderId of await deps.listAwaiting()) {
    const result = await deps.reconcile(itauOrderId);
    confirmed.push({ itauOrderId, outcome: result.outcome });
  }
  return { requested, confirmed };
}

/** Dependências reais (Supabase com service_role + gateway). Só servidor. */
export function itauRefundDeps(config: ItauConfig): RefundWorkerDeps {
  const db = createClient(config.supabaseUrl, config.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const provider = createItauProvider(config);
  const reconcileDeps = itauReconcileDeps(config);
  return {
    async claim() {
      const { data, error } = await db.rpc("claim_refund_for_provider", { p_provider: "itau", p_lease_seconds: 120 });
      if (error) throw error;
      const r = (data as { order_id: string; provider_charge_id: string; refund_idempotency_key: string }[] | null)?.[0];
      return r ? { orderId: r.order_id, chargeId: r.provider_charge_id, idempotencyKey: r.refund_idempotency_key } : null;
    },
    requestRefund: (chargeId, key) => provider.requestRefund(chargeId, key),
    async markRequested(orderId) {
      const { error } = await db.rpc("mark_refund_requested", { p_order_id: orderId });
      if (error) throw error;
    },
    async recordFailure(orderId, message) {
      await db.rpc("record_refund_failure", { p_order_id: orderId, p_error: message });
    },
    async listAwaiting() {
      const { data, error } = await db.from("orders").select("itau_order_id")
        .eq("provider", "itau").eq("status", "refund_required").not("refund_requested_at", "is", null).not("itau_order_id", "is", null)
        .order("refund_requested_at", { ascending: true }).limit(20);
      if (error) throw error;
      return (data ?? []).map((r) => r.itau_order_id as string);
    },
    reconcile: (itauOrderId) => reconcileItauOrder(itauOrderId, reconcileDeps),
  };
}
