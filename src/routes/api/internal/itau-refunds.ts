import { createFileRoute } from "@tanstack/react-router";
import { timingSafeEqual } from "node:crypto";
import { itauConfig } from "@/server/payments/itau/client";
import { itauRefundDeps, runItauRefunds } from "@/server/payments/itau/refunds";

// Processa os estornos do Itaú. Feito para o Vercel Cron (que envia Authorization: Bearer CRON_SECRET)
// ou para ser chamado manualmente com o mesmo segredo.
async function handle(request: Request) {
  const secret = process.env["CRON_SECRET"] ?? "";
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (secret.length < 16 || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return Response.json({ error: "Não autorizado." }, { status: 401 });
  }
  const config = itauConfig();
  if (!config) return Response.json({ skipped: "itau_disabled" });
  try {
    return Response.json(await runItauRefunds(itauRefundDeps(config)));
  } catch {
    return Response.json({ error: "Falha ao processar estornos." }, { status: 503 });
  }
}

export const Route = createFileRoute("/api/internal/itau-refunds")({
  server: { handlers: { GET: ({ request }) => handle(request), POST: ({ request }) => handle(request) } },
});
