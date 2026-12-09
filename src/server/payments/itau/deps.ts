import { createClient } from "@supabase/supabase-js";
import { getItauOrder, type ItauConfig } from "./client";
import type { ReconcileDeps } from "./reconcile";

/** Dependências reais da conciliação (Supabase com service_role + gateway). Só servidor. */
export function itauReconcileDeps(config: ItauConfig): ReconcileDeps {
  const db = createClient(config.supabaseUrl, config.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  return {
    getItauOrder: (id) => getItauOrder(config, id),
    async loadOrder(orderId) {
      const { data, error } = await db.from("orders").select("id,provider,itau_order_id,status").eq("id", orderId).maybeSingle();
      if (error) throw error;
      return data;
    },
    async saveDetails(orderId, s) {
      const { error } = await db.from("orders").update({
        itau_order_id: s.itauOrderId,
        itau_payment_id: s.paymentId,
        // payment_method é gravado na criação do pedido (crédito, débito, Pix, Itaú Pay) e não muda aqui.
        ...(s.installments ? { installments: s.installments } : {}),
        card_brand: s.cardBrand,
        card_last4: s.cardLast4,
        provider_authorization_code: s.authorizationCode,
        provider_tid: s.tid,
        provider_nsu: s.nsu,
        pix_txid: s.pixTxId,
      }).eq("id", orderId).eq("provider", "itau");
      if (error) throw error;
    },
    async applyStatus(a) {
      const { data, error } = await db.rpc("apply_payment_status", {
        p_order_id: a.orderId, p_provider: "itau", p_charge_id: a.chargeId, p_status: a.status, p_event_id: a.eventId, p_amount: a.amount,
      });
      if (error) throw Object.assign(new Error("db"), { code: error.code });
      return String(data ?? "processed");
    },
  };
}
