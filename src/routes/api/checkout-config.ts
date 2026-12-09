import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import { checkoutProvider } from "@/server/payments/checkout-provider";
import { availableMethods, readCheckoutSettings } from "@/server/payments/checkout-settings";
import { itauConfig } from "@/server/payments/itau/client";

// Formas de pagamento que o checkout deve mostrar. Não expõe credencial nem configuração interna.
export const Route = createFileRoute("/api/checkout-config")({
  server: { handlers: {
    GET: async () => {
      const url = process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"] ?? "";
      const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
      if (!url || !serviceRoleKey) return Response.json({ provider: null, methods: [] }, { status: 503 });
      const db = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
      const settings = await readCheckoutSettings(db);
      const ready = settings.activeProvider === "itau" ? !!itauConfig() : !!checkoutProvider();
      const methods = ready ? availableMethods(settings, settings.activeProvider === "itau") : [];
      return Response.json(
        { provider: methods.length ? settings.activeProvider : null, methods, pixExpirationMinutes: settings.pixExpirationMinutes },
        { headers: { "Cache-Control": "no-store" } },
      );
    },
  } },
});
