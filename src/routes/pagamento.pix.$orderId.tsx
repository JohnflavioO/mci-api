import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock3, Copy, QrCode, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { SiteShell } from "@/components/shop/SiteShell";
import { getSupabase } from "@/lib/supabase";
import { trackConfirmedPurchase } from "@/lib/trackConfirmedPurchase";

export const Route = createFileRoute("/pagamento/pix/$orderId")({
  head: () => ({ meta: [{ title: "Pagamento via Pix | Store House" }, { name: "robots", content: "noindex" }] }),
  component: PixPayment,
});

type OrderStatus = {
  id: string; status: string; total: number; paymentMethod: string | null; loyaltyDiscount: number;
  pix: { emv: string; qrBase64: string | null; expiresAt: string | null } | null;
};

async function loadOrder(orderId: string): Promise<OrderStatus> {
  const { data } = await getSupabase().auth.getSession();
  if (!data.session) throw new Error("Entre na sua conta para ver o pagamento.");
  const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${data.session.access_token}` }, cache: "no-store" });
  const body = await response.json().catch(() => ({})) as OrderStatus & { error?: string };
  if (!response.ok) throw new Error(body.error || "Não foi possível consultar o pedido.");
  return body;
}

const money = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function useCountdown(expiresAt: string | null | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  if (!expiresAt) return null;
  return Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
}

function PixPayment() {
  const { orderId } = Route.useParams();
  const query = useQuery({
    queryKey: ["pix-order", orderId],
    queryFn: () => loadOrder(orderId),
    retry: 1,
    // Atualiza sozinho enquanto o Pix está aguardando pagamento.
    refetchInterval: (q) => (q.state.data?.status === "pending_payment" ? 5000 : false),
    refetchOnWindowFocus: true,
  });
  const d = query.data;
  const seconds = useCountdown(d?.pix?.expiresAt);
  const tracked = useRef(false);
  useEffect(() => {
    if (d?.status === "paid" && !tracked.current) { tracked.current = true; void trackConfirmedPurchase(d.id); }
  }, [d?.status, d?.id]);

  const copy = () => {
    if (!d?.pix?.emv) return;
    void navigator.clipboard.writeText(d.pix.emv).then(() => toast.success("Código Pix copiado."), () => toast.error("Não foi possível copiar. Selecione o código e copie manualmente."));
  };

  return <SiteShell>
    <div className="mx-auto max-w-xl px-4 py-10 sm:py-14">
      {query.isPending ? <div className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">Carregando o pagamento…</div>
        : query.isError ? <div className="rounded-2xl border bg-card p-8 text-center"><p className="font-semibold">Não foi possível carregar o pagamento.</p><p className="mt-2 text-sm text-muted-foreground">{query.error.message}</p><Link to="/meus-pedidos" className="mt-4 inline-flex h-10 items-center rounded-md border px-4 text-sm font-medium">Ver meus pedidos</Link></div>
        : d!.status === "paid" ? <div className="rounded-2xl border border-emerald-200 bg-white p-8 text-center shadow-sm">
          <CheckCircle2 className="mx-auto size-12 text-emerald-600" />
          <h1 className="mt-4 text-2xl font-bold">Pagamento confirmado!</h1>
          <p className="mt-2 text-sm text-muted-foreground">Recebemos o seu Pix de {money(d!.total)}. Você acompanha a separação e a entrega em Meus pedidos.</p>
          <Link to="/meus-pedidos" className="mt-6 inline-flex h-11 items-center rounded-md bg-brand px-5 text-sm font-semibold text-brand-foreground">Ver meus pedidos</Link>
        </div>
        : d!.status !== "pending_payment" || !d!.pix || seconds === 0 ? <div className="rounded-2xl border bg-white p-8 text-center shadow-sm">
          <XCircle className="mx-auto size-12 text-muted-foreground" />
          <h1 className="mt-4 text-2xl font-bold">{seconds === 0 || d!.status === "cancelled" ? "Este Pix expirou" : "Pagamento indisponível"}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{seconds === 0 || d!.status === "cancelled" ? "O prazo do QR Code acabou sem pagamento. Se você pagou agora há pouco, aguarde alguns minutos e confira em Meus pedidos. Para comprar de novo, volte ao carrinho." : "Este pedido não está mais aguardando pagamento por Pix."}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Link to="/carrinho" className="inline-flex h-11 items-center rounded-md bg-brand px-5 text-sm font-semibold text-brand-foreground">Voltar ao carrinho</Link>
            <Link to="/meus-pedidos" className="inline-flex h-11 items-center rounded-md border px-5 text-sm font-medium">Meus pedidos</Link>
          </div>
        </div>
        : <div className="rounded-2xl border bg-white p-6 shadow-sm sm:p-8">
          <div className="flex items-center gap-3"><span className="grid size-11 place-items-center rounded-xl bg-emerald-50 text-emerald-700"><QrCode className="size-6" /></span><div><h1 className="text-xl font-bold">Pague com Pix</h1><p className="text-sm text-muted-foreground">Total: <strong className="text-foreground">{money(d!.total)}</strong>{d!.loyaltyDiscount > 0 ? ` (já com ${money(d!.loyaltyDiscount)} do Store House Pontos)` : ""}</p></div></div>
          <p className="mt-5 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900"><Clock3 className="size-4 shrink-0" />Expira em <strong className="tabular-nums">{String(Math.floor((seconds ?? 0) / 60)).padStart(2, "0")}:{String((seconds ?? 0) % 60).padStart(2, "0")}</strong></p>
          {d!.pix!.qrBase64 && <img src={`data:image/png;base64,${d!.pix!.qrBase64}`} alt="QR Code do Pix" className="mx-auto mt-5 size-64 rounded-lg border bg-white p-2" />}
          <ol className="mt-5 space-y-1 text-sm text-muted-foreground"><li>1. Abra o app do seu banco e escolha pagar com Pix.</li><li>2. Leia o QR Code ou use o código Copia e Cola abaixo.</li><li>3. Confirme o pagamento: esta página atualiza sozinha.</li></ol>
          <label className="mt-5 block text-sm font-medium">Pix Copia e Cola<textarea readOnly value={d!.pix!.emv} rows={3} onFocus={(e) => e.currentTarget.select()} className="mt-1.5 w-full resize-none rounded-md border bg-secondary/40 p-3 font-mono text-xs" /></label>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={copy} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-md bg-brand px-4 text-sm font-semibold text-brand-foreground"><Copy className="size-4" />Copiar código</button>
            <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching} className="inline-flex h-11 items-center justify-center gap-2 rounded-md border px-4 text-sm font-medium disabled:opacity-50"><RefreshCw className={`size-4 ${query.isFetching ? "animate-spin" : ""}`} />Já paguei</button>
          </div>
          <p className="mt-4 text-xs text-muted-foreground">Pagamento processado pelo Itaú. A confirmação pode levar alguns segundos depois do Pix.</p>
        </div>}
    </div>
  </SiteShell>;
}
