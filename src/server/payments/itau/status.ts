import type { NormalizedStatus } from "../types";

/**
 * O Itaú Checkout devolve paymentStatus em formatos variados: inglês ou português, maiúsculas ou minúsculas
 * ("APPROVED", "APROVADO", "approved", "paid", "NEGADO", "PENDENTE"...), e avisa que vai migrar para inglês.
 * Normalizamos tudo aqui; status desconhecido vira null (não aprova nada por engano).
 */
const MAP: Record<string, NormalizedStatus> = {
  APPROVED: "paid", APROVADO: "paid", APROVED: "paid", PAID: "paid", PAGO: "paid", CAPTURED: "paid", CAPTURADO: "paid",
  DECLINED: "failed", NEGADO: "failed", DENIED: "failed", REJECTED: "failed", RECUSADO: "failed",
  PENDING: "pending", PENDENTE: "pending", PROCESSING: "pending", PROCESSANDO: "pending", CREATED: "pending",
  CANCELED: "canceled", CANCELLED: "canceled", CANCELADO: "canceled", EXPIRED: "canceled", EXPIRADO: "canceled",
  REFUNDED: "refunded", ESTORNADO: "refunded", DEVOLVIDO: "refunded",
};

export function normalizeItauStatus(raw: unknown): NormalizedStatus | null {
  if (typeof raw !== "string") return null;
  return MAP[raw.trim().toUpperCase()] ?? null;
}

type RawPayment = {
  paymentId?: string; companyPaymentId?: string; paymentStatus?: string; paymentAmount?: number; amount?: number | string;
  last4?: string; cardBin?: string; installments?: number; type?: string; txId?: string; emv?: string; expirationDateTime?: string;
  brand?: { name?: string; authorizationCode?: string };
  transactionData?: { tid?: string; nsu?: string };
};
export type ItauOrder = {
  orderId?: string; companyOrderId?: string; orderStatus?: string;
  payments?: { cards?: RawPayment[]; pix?: RawPayment[] };
};

export type ItauPaymentSummary = {
  itauOrderId: string;
  companyOrderId: string | null;
  paymentId: string | null;
  method: "card" | "pix" | null;
  status: NormalizedStatus | null;
  amountCents: number | null;
  cardBrand: string | null;
  cardLast4: string | null;
  installments: number | null;
  authorizationCode: string | null;
  tid: string | null;
  nsu: string | null;
  pixTxId: string | null;
};

/** Margem depois da expiração do QR Code antes de considerar o Pix expirado (diferença de relógio). */
const PIX_EXPIRY_GRACE_MS = 2 * 60_000;

/**
 * Status do Pix na consulta (seção 5.2.3, "Gestão de status"):
 *   PENDING  = aguardando pagamento OU já expirado (é preciso olhar expirationDateTime);
 *   APPROVED = pago (ou com devolução parcial);
 *   CANCELED = valor total devolvido (não é "cancelado antes de pagar").
 */
export function pixStatus(raw: unknown, expirationDateTime: unknown, now: number): NormalizedStatus | null {
  const status = normalizeItauStatus(raw);
  if (status === "canceled") return "refunded";
  if (status === "pending" && typeof expirationDateTime === "string") {
    const expires = Date.parse(expirationDateTime);
    if (Number.isFinite(expires) && now > expires + PIX_EXPIRY_GRACE_MS) return "canceled";
  }
  return status;
}

/** Resume o pedido do Itaú no que a loja precisa guardar. Nunca lê nem devolve número de cartão. */
export function summarizeItauOrder(order: ItauOrder, now = Date.now()): ItauPaymentSummary | null {
  if (!order || typeof order.orderId !== "string") return null;
  const card = order.payments?.cards?.[0];
  const pix = order.payments?.pix?.[0];
  const p = card ?? pix;
  const cents = typeof p?.paymentAmount === "number" ? p.paymentAmount : null;
  return {
    itauOrderId: order.orderId,
    companyOrderId: typeof order.companyOrderId === "string" ? order.companyOrderId : null,
    paymentId: p?.paymentId ?? null,
    method: card ? "card" : pix ? "pix" : null,
    status: card ? normalizeItauStatus(card.paymentStatus) : pixStatus(pix?.paymentStatus, pix?.expirationDateTime, now),
    amountCents: cents,
    cardBrand: card?.brand?.name ?? null,
    cardLast4: card && typeof card.last4 === "string" && /^\d{4}$/.test(card.last4) ? card.last4 : null,
    installments: card && Number.isInteger(card.installments) ? card.installments! : null,
    authorizationCode: card?.brand?.authorizationCode ?? null,
    tid: card?.transactionData?.tid ?? null,
    nsu: card?.transactionData?.nsu ?? null,
    pixTxId: pix?.txId ?? null,
  };
}

/** Converte reais para centavos sem erro de arredondamento de ponto flutuante. */
export const toCents = (reais: number) => Math.round(Number(reais) * 100);
