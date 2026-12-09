import type { SupabaseClient } from "@supabase/supabase-js";

export type CheckoutSettings = {
  activeProvider: "infinitepay" | "itau";
  maxInstallments: number;
  minInstallmentAmount: number;
  pixExpirationMinutes: number;
};

const DEFAULTS: CheckoutSettings = { activeProvider: "infinitepay", maxInstallments: 1, minInstallmentAmount: 100, pixExpirationMinutes: 30 };

/**
 * Provedor ativo e regras do checkout, escolhidos no admin (tabela checkout_settings).
 * Antes de o SQL da fase 1 ser aplicado a tabela não existe: segue com a InfinitePay, como hoje.
 */
export async function readCheckoutSettings(db: SupabaseClient): Promise<CheckoutSettings> {
  const { data, error } = await db.from("checkout_settings").select("active_provider,max_installments,min_installment_amount,pix_expiration_minutes").eq("id", true).maybeSingle();
  if (error || !data) return DEFAULTS;
  return {
    activeProvider: data.active_provider === "itau" ? "itau" : "infinitepay",
    maxInstallments: Number(data.max_installments ?? 1),
    minInstallmentAmount: Number(data.min_installment_amount ?? 100),
    pixExpirationMinutes: Number(data.pix_expiration_minutes ?? 30),
  };
}

/** Formas de pagamento disponíveis em cada provedor (a fase 2 do Itaú libera só o Pix). */
export function availableMethods(settings: CheckoutSettings, itauReady: boolean): Array<"redirect" | "pix"> {
  if (settings.activeProvider === "itau") return itauReady ? ["pix"] : [];
  return ["redirect"];
}
