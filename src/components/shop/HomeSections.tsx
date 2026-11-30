import { Link } from "@tanstack/react-router";
import { ArrowRight, BadgePercent, Headphones, ReceiptText, ShieldCheck, Truck } from "lucide-react";
import { Marquee } from "@/components/shop/Marquee";
import { PURCHASE_ASSURANCES } from "@/components/shop/PurchaseAssurances";
import { ProductImage, priceLabel } from "@/components/shop/ProductCard";
import { canSell } from "@/lib/cart";
import { slugifyProductName, type CatalogProduct } from "@/services/catalog";

/*
 * Seções da home. Todas as frases precisam ser verdadeiras para todos os produtos:
 * nada de nota média, parcelamento ou "mais vendido" sem dado real por trás.
 */

const Eyebrow = ({ children, light = false }: { children: string; light?: boolean }) => (
  <p className={`text-[11px] font-bold uppercase tracking-[0.2em] ${light ? "text-orange-300" : "text-brand"}`}>{children}</p>
);

/** Faixa escura no topo da home com os avisos da loja, rolando. */
export function AnnouncementBar() {
  const items = [
    { icon: ShieldCheck, text: "Compra segura e atendimento especializado" },
    { icon: Truck, text: "Enviamos para todo o Brasil" },
    { icon: ReceiptText, text: "Nota fiscal em todas as compras" },
    { icon: BadgePercent, text: "Condições especiais para revendedores aprovados" },
  ];
  return (
    <Marquee
      label="Avisos da loja"
      className="border-b border-white/5 bg-[#171a1f] py-2 text-[11px] font-medium tracking-wide text-white/80 sm:text-xs"
      itemClassName="gap-2 px-6"
      separator={<span aria-hidden className="ml-6 size-1 rounded-full bg-white/25" />}
      items={items.map(({ icon: Icon, text }) => <><Icon className="size-3.5 text-brand" aria-hidden />{text}</>)}
    />
  );
}

/** Quatro garantias logo abaixo do banner principal. */
export function TrustStrip() {
  return (
    <section aria-label="Por que comprar na Store House" className="border-y border-black/5 bg-white">
      <ul className="mx-auto grid max-w-7xl grid-cols-2 gap-x-4 gap-y-5 px-4 py-5 sm:py-7 lg:grid-cols-4">
        {PURCHASE_ASSURANCES.slice(0, 4).map(({ icon: Icon, title, detail }) => (
          <li key={title} className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand/10 text-brand"><Icon className="size-5" aria-hidden /></span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold leading-5 text-[#171a1f]">{title}</span>
              <span className="mt-0.5 hidden text-xs leading-5 text-muted-foreground sm:block">{detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Faixa laranja com a oferta de revenda, levando à página do programa. */
export function OfferBand() {
  const items = ["Compre mais, pague menos por unidade", "Desconto progressivo para revendedores", "Preço exclusivo de revenda", "Cadastre sua empresa"];
  return (
    <Link to="/revendedor" className="block bg-brand text-white transition hover:brightness-105" aria-label="Conheça o programa de revenda">
      <Marquee
        label="Oferta para revendedores"
        duration={30}
        className="py-4 font-display text-lg font-bold uppercase tracking-wide sm:py-5 sm:text-2xl"
        itemClassName="px-6"
        separator={<span aria-hidden className="ml-12 text-white/60">✦</span>}
        items={items}
      />
    </Link>
  );
}

/** Por que comprar aqui: todas as garantias, com o detalhe de cada uma. */
export function BenefitsSection() {
  return (
    <section className="bg-white py-12 sm:py-20">
      <div className="mx-auto max-w-7xl px-4">
        <div className="max-w-2xl">
          <Eyebrow>Comprar na Store House</Eyebrow>
          <h2 className="mt-2 text-2xl font-semibold leading-tight tracking-tight text-[#171a1f] sm:text-4xl">Equipamento profissional sem a dor de cabeça da importação.</h2>
          <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">Preço fechado, envio nacional e atendimento de quem conhece o equipamento.</p>
        </div>
        <ul className="mt-8 grid gap-3 sm:mt-10 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
          {[...PURCHASE_ASSURANCES, { icon: Headphones, title: "Atendimento especializado", detail: "Tire dúvidas sobre o equipamento antes e depois da compra." }].map(({ icon: Icon, title, detail }) => (
            <li key={title} className="flex items-start gap-4 rounded-2xl bg-[#f5f5f3] p-5 sm:p-6">
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-white text-brand shadow-sm"><Icon className="size-5" aria-hidden /></span>
              <span className="min-w-0">
                <span className="block font-semibold text-[#171a1f]">{title}</span>
                <span className="mt-1 block text-sm leading-6 text-muted-foreground">{detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Primeiras frases da descrição, sem cortar no meio. */
const summary = (text: string | null, sentences = 2) =>
  (text ?? "").replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).slice(0, sentences).join(" ");

/** Escolhe o produto com mais fotos entre os que estão à venda e têm descrição. */
export function pickSpotlight(products: CatalogProduct[]) {
  const eligible = products.filter((p) => canSell(p) && p.images.length > 0 && summary(p.description).length > 40);
  return [...eligible].sort((a, b) => b.images.length - a.images.length)[0] ?? null;
}

/** Um produto em destaque: foto grande de um lado, argumentos e preço do outro. */
export function SpotlightProduct({ products }: { products: CatalogProduct[] }) {
  const product = pickSpotlight(products);
  if (!product) return null;
  const slug = slugifyProductName(product.name);
  const specs = product.specs.filter((s) => s.value.length <= 60).slice(0, 4);
  return (
    <section className="bg-[#f1f2f4] py-12 sm:py-20" aria-labelledby="spotlight-title">
      <div className="mx-auto grid max-w-7xl items-center gap-8 px-4 lg:grid-cols-2 lg:gap-16">
        <Link to="/produto/$slug" params={{ slug }} className="group relative block overflow-hidden rounded-3xl bg-white">
          <ProductImage src={product.images[0]} alt={product.name} className="aspect-square w-full p-8 transition-transform duration-700 group-hover:scale-[1.03] sm:p-14" />
          {product.images.length > 1 && <span className="absolute bottom-4 left-4 rounded-full bg-[#171a1f]/85 px-3 py-1.5 text-xs font-semibold text-white">{product.images.length} fotos</span>}
        </Link>
        <div>
          <Eyebrow>{["Em destaque", product.brand].filter(Boolean).join(" · ")}</Eyebrow>
          <h2 id="spotlight-title" className="mt-2 text-3xl font-semibold leading-tight tracking-tight text-[#171a1f] sm:text-5xl">{product.name}</h2>
          <p className="mt-4 max-w-xl text-sm leading-7 text-slate-600 sm:text-base">{summary(product.description)}</p>
          {specs.length > 0 && (
            <dl className="mt-6 grid max-w-xl grid-cols-2 gap-3">
              {specs.map((spec) => (
                <div key={spec.label} className="rounded-xl bg-white p-3.5">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{spec.label}</dt>
                  <dd className="mt-1 text-sm font-semibold text-[#171a1f]">{spec.value}</dd>
                </div>
              ))}
            </dl>
          )}
          <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-4">
            <p className="font-display text-3xl font-bold tracking-tight text-[#171a1f]">{priceLabel(product)}</p>
            <Link to="/produto/$slug" params={{ slug }} className="inline-flex h-12 items-center gap-2 rounded-xl bg-[#171a1f] px-6 text-sm font-semibold text-white transition hover:bg-brand">
              Ver detalhes <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
