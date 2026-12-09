import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import { itauConfig } from "@/server/payments/itau/client";
import { itauReconcileDeps } from "@/server/payments/itau/deps";
import { reconcileItauOrder } from "@/server/payments/itau/reconcile";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/api/orders/$orderId")({
  server: {
    handlers: {
      // Status do pedido para o dono (página do Pix). Pix do Itaú ainda pendente: confere no Itaú,
      // porque o webhook pode atrasar e no Sandbox nem existe.
      GET: async ({ request, params }) => {
        const url = process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"] ?? "";
        const publishableKey = process.env["SUPABASE_PUBLISHABLE_KEY"] ?? process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ?? "";
        const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
        if (!url || !publishableKey || !serviceRoleKey) return Response.json({ error: "Serviço de pedidos não configurado." }, { status: 503 });
        if (!UUID.test(params.orderId)) return Response.json({ error: "Pedido inválido." }, { status: 400 });
        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
        if (!token) return Response.json({ error: "Entre na sua conta." }, { status: 401 });
        const userClient = createClient(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
        const { data: auth, error: authError } = await userClient.auth.getUser(token);
        if (authError || !auth.user) return Response.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
        const db = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
        const fields = "id,status,total,provider,payment_method,itau_order_id,pix_emv,pix_qr_base64,pix_expires_at,loyalty_discount_amount";
        const load = () => db.from("orders").select(fields).eq("id", params.orderId).eq("user_id", auth.user.id).maybeSingle();
        let { data: order, error } = await load();
        if (error) return Response.json({ error: "Não foi possível consultar o pedido." }, { status: 503 });
        if (!order) return Response.json({ error: "Pedido não encontrado nesta conta." }, { status: 404 });
        const itau = order.provider === "itau" && order.status === "pending_payment" && order.itau_order_id ? itauConfig() : null;
        if (itau && order.itau_order_id) {
          await reconcileItauOrder(order.itau_order_id, itauReconcileDeps(itau)).catch(() => undefined);
          ({ data: order } = await load());
          if (!order) return Response.json({ error: "Pedido não encontrado nesta conta." }, { status: 404 });
        }
        const pix = order.payment_method === "pix" && order.pix_emv
          ? { emv: order.pix_emv, qrBase64: order.pix_qr_base64, expiresAt: order.pix_expires_at }
          : null;
        return Response.json({
          id: order.id, status: order.status, total: Number(order.total), paymentMethod: order.payment_method,
          loyaltyDiscount: Number(order.loyalty_discount_amount ?? 0), pix,
        }, { headers: { "Cache-Control": "no-store" } });
      },
      DELETE: async ({ request, params }) => {
        const url = process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"] ?? "";
        const publishableKey = process.env["SUPABASE_PUBLISHABLE_KEY"] ?? process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ?? "";
        const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
        if (!url || !publishableKey || !serviceRoleKey) {
          return Response.json({ error: "Serviço de pedidos não configurado." }, { status: 503 });
        }
        if (!UUID.test(params.orderId)) return Response.json({ error: "Pedido inválido." }, { status: 400 });

        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
        if (!token) return Response.json({ error: "Entre na sua conta para excluir o pedido." }, { status: 401 });

        const userClient = createClient(url, publishableKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { data: auth, error: authError } = await userClient.auth.getUser(token);
        if (authError || !auth.user) return Response.json({ error: "Sessão inválida ou expirada." }, { status: 401 });

        const db = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
        const { data: order, error: orderError } = await db.from("orders")
          .select("id,user_id,status,provider_charge_id,provider_checkout_url,payment_link_created_at")
          .eq("id", params.orderId).eq("user_id", auth.user.id).maybeSingle();

        if (orderError) return Response.json({ error: "Não foi possível validar o pedido." }, { status: 503 });
        if (!order) return Response.json({ error: "Pedido não encontrado nesta conta." }, { status: 404 });

        if (order.status !== "pending_payment" && order.status !== "rejected") {
          return Response.json({ error: "Somente pedidos não pagos podem ser excluídos." }, { status: 409 });
        }
        // Cancelamento lógico preserva o histórico financeiro.
        // Se houver pagamento tardio no link externo, a reconciliação da InfinitePay
        // encaminha o pedido para refund_required em vez de reconhecê-lo como venda.
        const { data: cancelled, error: cancelError } = await db.from("orders").update({
          status: "cancelled",
          updated_at: new Date().toISOString(),
        })
          .eq("id", params.orderId)
          .eq("user_id", auth.user.id)
          .in("status", ["pending_payment", "rejected"])
          .is("provider_charge_id", null)
          .select("id")
          .maybeSingle();

        if (cancelError) return Response.json({ error: "Não foi possível cancelar o pedido. Tente novamente." }, { status: 503 });
        if (!cancelled) return Response.json({ error: "O pedido foi atualizado e não pode mais ser cancelado." }, { status: 409 });
        return Response.json({ success: true, orderId: cancelled.id, cancelled: true });
      },
    },
  },
});
