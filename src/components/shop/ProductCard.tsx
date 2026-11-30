import { Link } from "@tanstack/react-router";
import { Heart, Package, ShoppingBag } from "lucide-react";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { catalogSource } from "@/lib/api";
import { createSupabaseCatalog } from "@/services/supabaseCatalog";
import { toast } from "sonner";
import { useCart } from "@/lib/cart";
import { trackAddToCart } from "@/lib/analytics";
import { canSell } from "@/lib/cart";
import { formatPrice, slugifyProductName, type CatalogProduct } from "@/services/catalog";

export function ProductImage({ src, alt = "", className = "" }: { src?: string | undefined; alt?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed)
    return <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className={`bg-white object-contain ${className}`} />;
  return (
    <div data-testid="image-fallback" className={`flex items-center justify-center bg-secondary text-muted-foreground ${className}`}>
      <Package className="size-10 opacity-40" aria-hidden />
    </div>
  );
}

export const availabilityLabel = (p: CatalogProduct) =>
  p.inStock === false || p.stock === 0 ? "Indisponível" : p.stock == null ? "Estoque a confirmar" : "Disponível";

export const priceLabel = (p: CatalogProduct) =>
  p.customerPrice != null ? formatPrice(p.customerPrice, p.currency) : "Preço sob consulta";

export function ProductCard({ product }: { product: CatalogProduct }) {
  const cart = useCart();
  const unavailable = !canSell(product);
  const queryClient = useQueryClient();
  const [userId, setUserId] = useState<string | null>(null);

  // A sessão faz parte da chave para que os preços sejam recalculados ao entrar/sair
  // da conta, inclusive ao voltar à home sem recarregar a aplicação.
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const supabase = getSupabase();
    void supabase.auth.getSession().then(({ data }) => setUserId(data.session?.user.id ?? null));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      setUserId(session?.user.id ?? null);
    });
    return () => listener.subscription.unsubscribe();
  }, []);


  const favoriteQuery = useQuery({
    queryKey: ["storefront-favorite", userId, product.slug],
    enabled: !!userId && catalogSource() === "supabase",
    queryFn: async () => {
      const { data, error } = await getSupabase().from("user_favorites").select("product_id").eq("product_id", product.slug).maybeSingle();
      if (error) throw error;
      return !!data;
    },
    staleTime: 15_000,
  });
  const favoriteMutation = useMutation({
    mutationFn: async () => {
      if (!userId) throw new Error("Entre na sua conta para salvar produtos favoritos.");
      if (favoriteQuery.data) {
        const { error } = await getSupabase().from("user_favorites").delete().eq("user_id", userId).eq("product_id", product.slug);
        if (error) throw error;
        return false;
      }
      const { error } = await getSupabase().from("user_favorites").insert({ user_id: userId, product_id: product.slug });
      if (error) throw error;
      return true;
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ["storefront-favorite", userId] });
      await queryClient.invalidateQueries({ queryKey: ["storefront-favorites", userId] });
      toast.success(saved ? "Produto salvo nos favoritos." : "Produto removido dos favoritos.");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const favorite = favoriteQuery.data === true;

  const resellerPriceQuery = useQuery({
    queryKey: ["storefront-reseller-price", userId, product.slug],
    enabled: !!userId && catalogSource() === "supabase",
    staleTime: 30_000,
    queryFn: async () => {
      const supabase = getSupabase();
      const { data: isReseller, error } = await supabase.rpc("has_role", { _role: "revendedor" });
      if (error || isReseller !== true) return null;
      return createSupabaseCatalog().resellerPrice(product.slug);
    },
  });
  const resellerPrice = resellerPriceQuery.data ?? null;
  const hasResellerPrice = resellerPrice != null && product.customerPrice != null;
  const discountPercent = hasResellerPrice && product.customerPrice! > resellerPrice!
    ? Math.round(((product.customerPrice! - resellerPrice!) / product.customerPrice!) * 100)
    : null;
  const hasResellerDiscount = discountPercent != null && discountPercent > 0;

  const secondImage = product.images.length > 1 ? product.images[1] : undefined;
  const addToCart = () => {
    if (cart.add({ slug: product.slug, name: product.name, image: product.images[0] ?? null, maxQty: product.stock })) {
      toast.success("Adicionado ao carrinho");
      trackAddToCart({ id: product.slug, name: product.name, price: product.customerPrice, quantity: 1, category: product.category, brand: product.brand }, product.currency ?? "BRL");
    }
    else toast.error("Quantidade máxima em estoque já está no carrinho.");
  };

  const lowStock = !unavailable && product.stock != null && product.stock > 0 && product.stock <= 3;
  const overline = [product.brand, product.category].filter(Boolean).join(" · ");
  const priceClass = "font-display text-xl font-bold tracking-tight text-[#171a1f] sm:text-2xl";

  return (
    <article className="group relative flex h-full flex-col overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-[0_10px_30px_-24px_rgba(15,23,42,.45)] transition-all duration-300 hover:-translate-y-1 hover:shadow-[0_24px_44px_-30px_rgba(15,23,42,.6)] focus-within:ring-2 focus-within:ring-brand/40">
      <Link to="/produto/$slug" params={{ slug: slugifyProductName(product.name) }} className="flex flex-1 flex-col outline-none">
        <div className="relative isolate overflow-hidden bg-[#f5f5f3]">
          <ProductImage src={product.images[0]} alt={product.name} className="aspect-square w-full object-contain p-4 mix-blend-multiply transition-transform duration-500 group-hover:scale-[1.04] sm:p-6" />
          {secondImage && (
            <ProductImage src={secondImage} alt={product.name + " — segunda imagem"} className="pointer-events-none absolute inset-0 aspect-square w-full object-contain p-4 opacity-0 mix-blend-multiply transition-opacity duration-300 group-hover:opacity-100 sm:p-6" />
          )}
          {(hasResellerDiscount || lowStock || unavailable) && (
            <div className="pointer-events-none absolute left-2.5 top-2.5 z-10 flex flex-col items-start gap-1 sm:left-3 sm:top-3">
              {hasResellerDiscount && (
                <span className="rounded-md bg-brand px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white shadow-sm sm:text-[11px]" aria-label={`Preço de revenda ${discountPercent}% abaixo do preço para cliente final`}>
                  -{discountPercent}% revenda
                </span>
              )}
              {lowStock && <span className="rounded-md bg-[#171a1f] px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white shadow-sm sm:text-[11px]">Últimas unidades</span>}
              {unavailable && <span className="rounded-md bg-white/95 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-foreground shadow-sm ring-1 ring-black/10 sm:text-[11px]">Indisponível</span>}
            </div>
          )}
        </div>
        <div className="flex flex-1 flex-col px-3 pt-3 sm:px-4 sm:pt-4">
          {overline && <p className="truncate text-[10px] font-semibold uppercase tracking-[0.14em] text-brand sm:text-[11px]">{overline}</p>}
          <h3 className="mt-1 line-clamp-2 min-h-[2.5rem] font-display text-sm font-semibold leading-snug text-foreground sm:min-h-[2.75rem] sm:text-base">{product.name}</h3>
          <div className="mt-auto pt-3">
            {hasResellerPrice ? (
              <>
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Seu preço de revenda</p>
                <p className={priceClass}>{formatPrice(resellerPrice!, product.currency)}</p>
                <p className="truncate text-[11px] text-muted-foreground sm:text-xs">
                  {hasResellerDiscount ? <span className="line-through">{formatPrice(product.customerPrice!, product.currency)}</span> : formatPrice(product.customerPrice!, product.currency)} · cliente final
                </p>
              </>
            ) : (
              <p className={priceClass}>{priceLabel(product)}</p>
            )}
            <p className={`mt-1.5 flex items-center gap-1.5 text-[11px] sm:text-xs ${unavailable ? "text-destructive" : "text-muted-foreground"}`}>
              <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${unavailable ? "bg-destructive" : product.stock == null ? "bg-amber-500" : "bg-emerald-500"}`} />
              {availabilityLabel(product)}
            </p>
          </div>
        </div>
      </Link>
      <button type="button" onClick={() => { if (!userId) { toast.info("Entre na sua conta para salvar seus favoritos."); window.location.assign("/entrar"); return; } favoriteMutation.mutate(); }} disabled={favoriteMutation.isPending} aria-label={favorite ? "Remover dos favoritos" : "Adicionar aos favoritos"} title={favorite ? "Remover dos favoritos" : "Salvar nos favoritos"} className="absolute right-2.5 top-2.5 z-20 grid size-8 place-items-center rounded-full bg-white/95 text-slate-600 shadow-sm ring-1 ring-black/5 transition hover:scale-105 hover:text-brand disabled:opacity-50 sm:right-3 sm:top-3 sm:size-9">
        <Heart className={favorite ? "size-4 fill-brand text-brand" : "size-4"} />
      </button>
      <div className="px-3 pb-3 sm:px-4 sm:pb-4">
        <button type="button" disabled={!canSell(product)} onClick={addToCart}
          className="mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#171a1f] text-xs font-semibold text-white transition-colors duration-200 hover:bg-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 sm:h-11 sm:text-sm">
          {unavailable ? "Indisponível" : <><ShoppingBag className="size-4" aria-hidden /><span className="sm:hidden">Adicionar</span><span className="hidden sm:inline">Adicionar ao carrinho</span></>}
        </button>
      </div>
    </article>
  );
}
