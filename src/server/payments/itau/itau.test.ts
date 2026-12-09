import { describe, expect, it, vi } from "vitest";
import { signGatewayRequest, verifyGatewaySignature } from "./signing";
import { normalizeItauStatus, summarizeItauOrder, toCents } from "./status";
import { createItauProvider, itauCall, itauConfig, ItauApiError, type ItauConfig } from "./client";
import { reconcileItauOrder, type ReconcileDeps } from "./reconcile";

const CONFIG: ItauConfig = { gatewayUrl: "https://gw.test", gatewaySecret: "g".repeat(40), supabaseUrl: "https://sb.test", serviceRoleKey: "k" };
const ORDER = "11111111-1111-4111-8111-111111111111";
const ITAU_ORDER = { orderId: "468d6ed2-e6d4-45d6-b51e-0d27d9d0112d", companyOrderId: ORDER, orderStatus: "created",
  payments: { cards: [{ paymentId: "pay-1", paymentStatus: "APROVADO", paymentAmount: 10050, last4: "7871", cardBin: "52582142", installments: 3,
    brand: { name: "MASTERCARD", authorizationCode: "281651" }, transactionData: { tid: "312", nsu: "871" } }] } };

describe("assinatura com o gateway", () => {
  it("bate com o vetor do itau-gateway", () => {
    expect(signGatewayRequest("segredo-de-teste-com-mais-de-32-caracteres", 1765000000, "post", "/itau/v1/orders", '{"a":1}'))
      .toBe("2032ab31e5c90403f0f9dbf2a544bc1340eb980c766cd537ed565d92935faafe");
  });
  it("recusa assinatura velha, errada ou ausente", () => {
    const now = Date.now(), ts = Math.floor(now / 1000);
    const sig = signGatewayRequest(CONFIG.gatewaySecret, ts, "POST", "/api/public/itau-webhook", "{}");
    const base = { secret: CONFIG.gatewaySecret, method: "POST", path: "/api/public/itau-webhook", body: "{}", now };
    expect(verifyGatewaySignature({ ...base, timestamp: String(ts), signature: sig })).toBe(true);
    expect(verifyGatewaySignature({ ...base, timestamp: String(ts - 120), signature: sig })).toBe(false);
    expect(verifyGatewaySignature({ ...base, timestamp: String(ts), signature: "0".repeat(64) })).toBe(false);
    expect(verifyGatewaySignature({ ...base, timestamp: String(ts), signature: null })).toBe(false);
  });
});

describe("status do Itaú", () => {
  it("normaliza português, inglês e minúsculas; desconhecido não aprova", () => {
    for (const s of ["APPROVED", "APROVADO", "approved", "APROVED", "paid"]) expect(normalizeItauStatus(s)).toBe("paid");
    for (const s of ["DECLINED", "NEGADO", "denied"]) expect(normalizeItauStatus(s)).toBe("failed");
    for (const s of ["PENDING", "PENDENTE", "pending", "PROCESSING"]) expect(normalizeItauStatus(s)).toBe("pending");
    expect(normalizeItauStatus("CANCELED")).toBe("canceled");
    expect(normalizeItauStatus("REFUNDED")).toBe("refunded");
    expect(normalizeItauStatus("OVERPAID")).toBeNull();
    expect(normalizeItauStatus(undefined)).toBeNull();
  });
  it("resume o pedido sem dados de cartão além do final e bandeira", () => {
    const s = summarizeItauOrder(ITAU_ORDER)!;
    expect(s).toMatchObject({ itauOrderId: ITAU_ORDER.orderId, companyOrderId: ORDER, paymentId: "pay-1", method: "card", status: "paid", amountCents: 10050, cardBrand: "MASTERCARD", cardLast4: "7871", installments: 3 });
    expect(JSON.stringify(s)).not.toContain("52582142");
    const pix = summarizeItauOrder({ orderId: "o2", companyOrderId: ORDER, payments: { pix: [{ paymentId: "p2", paymentStatus: "PENDING", paymentAmount: 25000, txId: "TX1" }] } })!;
    expect(pix).toMatchObject({ method: "pix", status: "pending", pixTxId: "TX1", cardLast4: null });
  });
  it("converte reais em centavos sem erro de ponto flutuante", () => {
    expect(toCents(100.5)).toBe(10050);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(1499.99)).toBe(149999);
  });
});

describe("configuração", () => {
  it("só liga com tudo preenchido e gateway https", () => {
    const env = { ITAU_ENABLED: "true", ITAU_GATEWAY_URL: "https://gw.test/", ITAU_GATEWAY_SECRET: "g".repeat(40), SUPABASE_URL: "https://sb", SUPABASE_SERVICE_ROLE_KEY: "k" };
    expect(itauConfig(env)?.gatewayUrl).toBe("https://gw.test");
    expect(itauConfig({ ...env, ITAU_ENABLED: "false" })).toBeNull();
    expect(itauConfig({ ...env, ITAU_GATEWAY_URL: "http://gw.test" })).toBeNull();
    expect(itauConfig({ ...env, ITAU_GATEWAY_SECRET: "curto" })).toBeNull();
  });
});

describe("chamada ao gateway", () => {
  it("assina, manda o IP do cliente e traduz erro 422 sem ecoar o corpo", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ errorMessage: "Invalid request.", details: { body: { cardNumber: "invalid" } } }), { status: 422 }));
    const body = { order: { payments: { cards: [{ cardNumber: "5258214214657871", securityCode: "977" }] } } };
    const err = (await itauCall(CONFIG, { method: "POST", path: "/v1/orders", body, customerIp: "200.1.2.3" }, fetchFn as unknown as typeof fetch).catch((e: unknown) => e)) as ItauApiError;
    expect(err).toBeInstanceOf(ItauApiError);
    expect(err.status).toBe(422);
    expect(err.fields).toEqual({ cardNumber: "invalid" });
    expect(err.message).not.toContain("5258214214657871");
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("https://gw.test/itau/v1/orders");
    expect(init.headers["X-Customer-Ip"]).toBe("200.1.2.3");
    expect(init.headers["X-Gateway-Signature"]).toMatch(/^[0-9a-f]{64}$/);
  });
  it("marca timeout (consultar antes de reenviar) e recusa rota fora de /v1/orders", async () => {
    const fetchFn = vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
    const err = (await itauCall(CONFIG, { method: "GET", path: "/v1/orders/x", customerIp: "1.1.1.1" }, fetchFn as unknown as typeof fetch).catch((e: unknown) => e)) as ItauApiError;
    expect(err.timeout).toBe(true);
    await expect(itauCall(CONFIG, { method: "GET", path: "/v1/outra", customerIp: "1.1.1.1" })).rejects.toBeInstanceOf(ItauApiError);
  });
  it("estorno: consulta o pagamento e pede o valor total com id de estorno fixo", async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url} ${init.body ?? ""}`);
      return new Response(JSON.stringify(init.method === "GET" ? ITAU_ORDER : { refundStatus: "accepted" }), { status: init.method === "GET" ? 200 : 202 });
    });
    await createItauProvider(CONFIG, fetchFn as unknown as typeof fetch).requestRefund(ITAU_ORDER.orderId, "11111111-aaaa-4bbb-8ccc-222222222222");
    expect(calls[1]).toContain(`POST https://gw.test/itau/v1/orders/${ITAU_ORDER.orderId}/payments/pay-1/refunds`);
    expect(calls[1]).toContain('"refundAmount":10050');
    expect(calls[1]).toContain('"companyRefundId":"11111111-aaaa-4bbb-8ccc-222222222222"');
  });
});

describe("conciliação", () => {
  const deps = (over: Partial<ReconcileDeps> = {}): ReconcileDeps => ({
    getItauOrder: vi.fn(async () => ITAU_ORDER),
    loadOrder: vi.fn(async () => ({ id: ORDER, provider: "itau", itau_order_id: null, status: "pending_payment" })),
    saveDetails: vi.fn(async () => undefined),
    applyStatus: vi.fn(async () => "paid"),
    ...over,
  });
  it("aplica o status consultado no Itaú, com valor e evento idempotente", async () => {
    const d = deps();
    expect(await reconcileItauOrder(ITAU_ORDER.orderId, d)).toEqual({ http: 200, outcome: "paid" });
    expect(d.applyStatus).toHaveBeenCalledWith({ orderId: ORDER, chargeId: ITAU_ORDER.orderId, status: "paid", eventId: `itau:${ITAU_ORDER.orderId}:pay-1:paid`, amount: 100.5 });
  });
  it("não mexe em pedido de outro provedor ou de outra cobrança", async () => {
    expect((await reconcileItauOrder(ITAU_ORDER.orderId, deps({ loadOrder: vi.fn(async () => ({ id: ORDER, provider: "infinitepay", itau_order_id: null, status: "pending_payment" })) }))).outcome).toBe("charge_mismatch");
    expect((await reconcileItauOrder(ITAU_ORDER.orderId, deps({ loadOrder: vi.fn(async () => ({ id: ORDER, provider: "itau", itau_order_id: "outro", status: "pending_payment" })) }))).outcome).toBe("charge_mismatch");
  });
  it("pede reenvio quando o Itaú ou o banco falham; não reenvia regra de negócio", async () => {
    expect((await reconcileItauOrder(ITAU_ORDER.orderId, deps({ getItauOrder: vi.fn(async () => { throw new Error("x"); }) }))).http).toBe(502);
    expect((await reconcileItauOrder(ITAU_ORDER.orderId, deps({ applyStatus: vi.fn(async () => { throw Object.assign(new Error("db"), { code: "XX000" }); }) }))).http).toBe(503);
    expect(await reconcileItauOrder(ITAU_ORDER.orderId, deps({ applyStatus: vi.fn(async () => { throw Object.assign(new Error("db"), { code: "23514" }); }) }))).toEqual({ http: 200, outcome: "rejected_23514" });
    expect((await reconcileItauOrder("id com espaço", deps())).outcome).toBe("invalid_reference");
  });
});
