import { createFileRoute } from "@tanstack/react-router";
import { itauConfig } from "@/server/payments/itau/client";
import { itauReconcileDeps } from "@/server/payments/itau/deps";
import { reconcileItauOrder } from "@/server/payments/itau/reconcile";
import { verifyGatewaySignature } from "@/server/payments/itau/signing";

const PATH = "/api/public/itau-webhook";

// Webhooks do Itaú Checkout, repassados pelo itau-gateway (que confere IP e token do Itaú) e assinados por ele.
// O corpo só serve para achar o pedido: o status vem da consulta ao Itaú.
export const Route = createFileRoute("/api/public/itau-webhook")({
  server: { handlers: {
    POST: async ({ request }) => {
      const config = itauConfig();
      if (!config) return Response.json({ error: "Itaú Checkout não configurado." }, { status: 503 });
      const body = await request.text();
      if (body.length > 256 * 1024) return Response.json({ error: "Payload muito grande." }, { status: 413 });
      const valid = verifyGatewaySignature({
        secret: config.gatewaySecret,
        timestamp: request.headers.get("x-gateway-timestamp"),
        signature: request.headers.get("x-gateway-signature"),
        method: "POST", path: PATH, body,
      });
      if (!valid) return Response.json({ error: "Assinatura inválida." }, { status: 401 });
      let payload: { orderId?: unknown } | null = null;
      try { payload = JSON.parse(body); } catch { return Response.json({ outcome: "invalid_json" }, { status: 200 }); }
      const itauOrderId = typeof payload?.orderId === "string" ? payload.orderId : "";
      const result = await reconcileItauOrder(itauOrderId, itauReconcileDeps(config));
      return Response.json({ outcome: result.outcome }, { status: result.http });
    },
  } },
});
