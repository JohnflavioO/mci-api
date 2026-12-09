import { trackPurchase } from "@/lib/analytics";

/** Registra a compra na medição com os valores gravados no pedido (o comprador lê o próprio pedido pelo RLS). */
export async function trackConfirmedPurchase(orderId: string) {
  try {
    const { getSupabase, isSupabaseConfigured } = await import("@/lib/supabase");
    if (!isSupabaseConfigured()) return;
    const { data } = await getSupabase().from("orders")
      .select("id,total,currency,shipping_amount,order_items(product_id,name_snapshot,qty,unit_price)")
      .eq("id", orderId).maybeSingle();
    if (!data) return;
    const items = ((data.order_items ?? []) as { product_id: string; name_snapshot: string; qty: number; unit_price: number }[])
      .map((item) => ({ id: item.product_id, name: item.name_snapshot, price: Number(item.unit_price), quantity: item.qty }));
    trackPurchase(data.id, items, Number(data.total), Number(data.shipping_amount ?? 0), data.currency ?? "BRL");
  } catch { /* medição nunca interfere na confirmação do pagamento */ }
}
