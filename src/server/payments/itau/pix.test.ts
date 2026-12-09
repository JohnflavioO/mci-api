import { describe, expect, it, vi } from "vitest";
import { buildPixOrder, createPixCharge, toBrasiliaIso } from "./pix";
import { pixStatus, summarizeItauOrder } from "./status";
import { reconcileItauOrder, type ReconcileDeps } from "./reconcile";
import { runItauRefunds, type RefundWorkerDeps } from "./refunds";
import { availableMethods } from "../checkout-settings";
import type { ItauConfig } from "./client";

const CONFIG: ItauConfig = { gatewayUrl: "https://gw.test", gatewaySecret: "g".repeat(40), supabaseUrl: "https://sb.test", serviceRoleKey: "k" };
const ORDER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-09T15:00:00Z");

describe("cobrança Pix", () => {
  it("formata a expiração no fuso de Brasília", () => {
    expect(toBrasiliaIso(new Date("2026-12-09T15:30:00Z"))).toBe("2026-12-09T12:30:00-03:00");
  });
  it("monta o pedido Pix em centavos com o id da loja", () => {
    const body = buildPixOrder(ORDER, 1490.1, new Date("2026-12-09T15:30:00Z"));
    expect(body.order).toMatchObject({ companyOrderId: ORDER, orderAmount: 149010, currency: "BRL" });
    expect(body.order.payments.pix[0]).toEqual({ type: "DYNAMIC_QR_CODE", companyPaymentId: ORDER, paymentAmount: 149010, expirationDate: "2026-12-09T12:30:00-03:00" });
    expect(() => buildPixOrder(ORDER, 0, new Date())).toThrow();
  });
  it("devolve QR Code, Copia e Cola e expiração; recusa resposta sem EMV", async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ orderId: "itau-1", payments: { pix: [{ paymentId: "p1", txId: "TX", emv: "000201...", base64: "iVBORw0KGgo=", expirationDateTime: "2026-12-09T12:30:00-03:00", paymentStatus: "PENDING" }] } }), { status: 202 }));
    const pix = await createPixCharge(CONFIG, { orderId: ORDER, total: 100, customerIp: "1.2.3.4", expirationMinutes: 30, now: new Date(NOW) }, ok as unknown as typeof fetch);
    expect(pix).toEqual({ itauOrderId: "itau-1", paymentId: "p1", txId: "TX", emv: "000201...", qrBase64: "iVBORw0KGgo=", expiresAt: "2026-12-09T15:30:00.000Z" });
    const sent = JSON.parse(String((ok.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent.order.payments.pix[0].expirationDate).toBe("2026-12-09T12:30:00-03:00");
    const bad = vi.fn(async () => new Response(JSON.stringify({ orderId: "itau-1", payments: { pix: [{}] } }), { status: 202 }));
    await expect(createPixCharge(CONFIG, { orderId: ORDER, total: 100, customerIp: "1.2.3.4", expirationMinutes: 30 }, bad as unknown as typeof fetch)).rejects.toThrow("QR Code");
  });
});

describe("status do Pix (seção 5.2.3)", () => {
  it("PENDING vencido vira cancelado; CANCELED é devolução", () => {
    expect(pixStatus("PENDING", "2026-12-09T12:30:00-03:00", NOW)).toBe("pending");
    expect(pixStatus("PENDING", "2026-12-09T11:00:00-03:00", NOW)).toBe("canceled");
    expect(pixStatus("PENDING", "2026-12-09T11:59:00-03:00", NOW)).toBe("pending"); // dentro da margem de 2 min
    expect(pixStatus("APPROVED", null, NOW)).toBe("paid");
    expect(pixStatus("CANCELED", null, NOW)).toBe("refunded");
  });
  it("o resumo usa a regra do Pix", () => {
    const s = summarizeItauOrder({ orderId: "itau-1", companyOrderId: ORDER, payments: { pix: [{ paymentId: "p1", paymentStatus: "PENDING", paymentAmount: 100, expirationDateTime: "2026-12-09T11:00:00-03:00" }] } }, NOW);
    expect(s?.status).toBe("canceled");
  });
});

describe("conciliação de estorno", () => {
  const deps = (orderStatus: string, itauStatus: string): ReconcileDeps => ({
    getItauOrder: vi.fn(async () => ({ orderId: "itau-1", companyOrderId: ORDER, payments: { cards: [{ paymentId: "p1", paymentStatus: itauStatus, paymentAmount: 10000 }] } })),
    loadOrder: vi.fn(async () => ({ id: ORDER, provider: "itau", itau_order_id: "itau-1", status: orderStatus })),
    saveDetails: vi.fn(async () => undefined),
    applyStatus: vi.fn(async (a) => a.status),
  });
  it("cancelado em pedido pago é estorno; em pedido pendente é cancelamento", async () => {
    expect((await reconcileItauOrder("itau-1", deps("paid", "CANCELED"))).outcome).toBe("refunded");
    expect((await reconcileItauOrder("itau-1", deps("refund_required", "CANCELED"))).outcome).toBe("refunded");
    expect((await reconcileItauOrder("itau-1", deps("pending_payment", "CANCELED"))).outcome).toBe("canceled");
  });
});

describe("processador de estornos", () => {
  const deps = (jobs: { orderId: string; chargeId: string; idempotencyKey: string }[], fail = false): RefundWorkerDeps & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      claim: vi.fn(async () => jobs.shift() ?? null),
      requestRefund: vi.fn(async (c) => { calls.push(`refund:${c}`); if (fail) throw new Error("itau 500"); }),
      markRequested: vi.fn(async (o) => { calls.push(`marked:${o}`); }),
      recordFailure: vi.fn(async (o) => { calls.push(`failed:${o}`); }),
      listAwaiting: vi.fn(async () => ["itau-9"]),
      reconcile: vi.fn(async () => ({ http: 200, outcome: "refunded" })),
    };
  };
  it("pede cada estorno uma vez, marca como pedido e confere os já pedidos", async () => {
    const d = deps([{ orderId: ORDER, chargeId: "itau-1", idempotencyKey: "k1" }]);
    const result = await runItauRefunds(d);
    expect(d.calls).toEqual(["refund:itau-1", `marked:${ORDER}`]);
    expect(result.requested).toEqual([{ orderId: ORDER, ok: true }]);
    expect(result.confirmed).toEqual([{ itauOrderId: "itau-9", outcome: "refunded" }]);
  });
  it("falha no Itaú registra o erro e não marca como pedido", async () => {
    const d = deps([{ orderId: ORDER, chargeId: "itau-1", idempotencyKey: "k1" }], true);
    await runItauRefunds(d);
    expect(d.calls).toEqual(["refund:itau-1", `failed:${ORDER}`]);
  });
});

describe("formas de pagamento", () => {
  it("Itaú pronto oferece Pix; Itaú sem configuração não oferece nada (sem troca silenciosa)", () => {
    const base = { maxInstallments: 1, minInstallmentAmount: 100, pixExpirationMinutes: 30 };
    expect(availableMethods({ ...base, activeProvider: "itau" }, true)).toEqual(["pix"]);
    expect(availableMethods({ ...base, activeProvider: "itau" }, false)).toEqual([]);
    expect(availableMethods({ ...base, activeProvider: "infinitepay" }, false)).toEqual(["redirect"]);
  });
});
