import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";
import { stripeGet } from "@/lib/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, no-cache, must-revalidate" };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type StripePage<T> = { data?: T[]; has_more?: boolean };
type StripeRefund = { id?: string; amount?: number; status?: string; currency?: string; payment_intent?: string | { id?: string } | null; charge?: string | { id?: string } | null };
type StripeBalanceTransaction = {
  id?: string;
  amount?: number;
  currency?: string;
  type?: string;
  source?: string | { id?: string } | null;
};
type StripeCharge = {
  id?: string;
  amount?: number;
  currency?: string;
  livemode?: boolean;
  disputed?: boolean;
  payment_intent?: string | { id?: string } | null;
};
type StripeDispute = {
  id?: string;
  amount?: number;
  currency?: string;
  livemode?: boolean;
  status?: string;
  created?: number;
  payment_intent?: string | { id?: string } | null;
  charge?: string | { id?: string } | null;
  balance_transactions?: Array<StripeBalanceTransaction | string>;
};
type StripePaymentIntent = { id?: string; livemode?: boolean; status?: string; amount?: number; amount_received?: number; currency?: string };
type Order = {
  id: string; payer_user_id: string; amount_jpy: number; coin_amount: number;
  stripe_payment_intent_id: string | null; stripe_checkout_session_id: string | null;
  stripe_dispute_id: string | null; stripe_dispute_status: string | null;
  stripe_disputed_amount_jpy: number | null;
  stripe_dispute_funds_state: string | null;
};

function dbAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function listAll<T extends { id?: string }>(path: string): Promise<T[]> {
  const all: T[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const [basePath, rawQuery = ""] = path.split("?", 2);
    const query = new URLSearchParams(rawQuery);
    query.set("limit", "100");
    if (startingAfter) query.set("starting_after", startingAfter);
    const result = await stripeGet<StripePage<T>>(`${basePath}?${query.toString()}`);
    if (!Array.isArray(result.data)) throw new Error("Stripe list response has no data array");
    if (typeof result.has_more !== "boolean") throw new Error("Stripe list response has no pagination state");
    const batch = result.data;
    if (batch.some((item) => !item || typeof item.id !== "string" || !item.id.trim())) {
      throw new Error("Stripe list contains an object without a stable ID");
    }
    const seen = new Set(all.map((item) => item.id));
    if (batch.some((item) => seen.has(item.id!))) throw new Error("Stripe list contains duplicate object IDs");
    all.push(...batch);
    if (result.has_more !== true) return all;
    const lastId = batch.at(-1)?.id;
    if (!lastId || lastId === startingAfter) throw new Error("Stripe pagination did not advance safely");
    startingAfter = lastId;
  }
  throw new Error("Stripe pagination exceeded the safety limit");
}

async function listPaymentIntentDisputes(paymentIntentId: string, chargeIds: string[]): Promise<StripeDispute[]> {
  const byPaymentIntent = await listAll<StripeDispute>(`disputes?payment_intent=${encodeURIComponent(paymentIntentId)}`);
  const byCharge: StripeDispute[] = [];
  // Dispute.payment_intent is nullable in Stripe's API. Query every Charge
  // associated with this PaymentIntent as well, so a charge-linked Dispute
  // cannot disappear from the reconciliation merely because that field is null.
  for (const chargeId of chargeIds) {
    byCharge.push(...await listAll<StripeDispute>(`disputes?charge=${encodeURIComponent(chargeId)}`));
  }
  const byId = new Map<string, StripeDispute>();
  for (const dispute of [...byPaymentIntent, ...byCharge]) {
    if (!dispute.id) throw new Error("Stripe Dispute has no stable ID");
    const existing = byId.get(dispute.id);
    if (existing && (existing.status !== dispute.status || existing.amount !== dispute.amount
      || stripeObjectId(existing.charge) !== stripeObjectId(dispute.charge)
      || stripeObjectId(existing.payment_intent) !== stripeObjectId(dispute.payment_intent))) {
      throw new Error("Stripe returned inconsistent snapshots for the same Dispute");
    }
    byId.set(dispute.id, dispute);
  }
  return [...byId.values()];
}

type RouteContext = { params: Promise<{ id: string }> };

function stripeObjectId(value: string | { id?: string } | null | undefined): string | null {
  if (typeof value === "string") return value || null;
  return value && typeof value.id === "string" && value.id ? value.id : null;
}

/**
 * Derive the funds movement from the live Dispute object instead of trusting
 * only the webhook snapshot. Stripe documents zero, one, or two associated
 * balance transactions; ambiguous/incomplete shapes deliberately fail closed.
 */
function deriveDisputeFundsState(dispute: StripeDispute): "funds_withdrawn" | "funds_reinstated" | "no_funds" | null {
  const entries = dispute.balance_transactions;
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry === "string" || !entry || typeof entry !== "object")) return null;
  if (["warning_closed", "prevented"].includes(String(dispute.status)) && entries.length === 0) return "no_funds";
  const transactions = entries as StripeBalanceTransaction[];
  if (transactions.length < 1 || transactions.length > 2) return null;
  const ids = transactions.map((item) => item.id);
  if (ids.some((id) => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) return null;
  if (transactions.some((item) => item.currency?.toLowerCase() !== "jpy"
    || !Number.isSafeInteger(item.amount) || Number(item.amount) === 0)) return null;

  const negatives = transactions.filter((item) => Number(item.amount) < 0);
  const positives = transactions.filter((item) => Number(item.amount) > 0);
  const amount = Number(dispute.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;

  if (dispute.status === "lost" && transactions.length === 1
    && negatives.length === 1 && positives.length === 0
    && Math.abs(Number(negatives[0].amount)) === amount) return "funds_withdrawn";

  if (dispute.status === "won" && transactions.length === 2
    && negatives.length === 1 && positives.length === 1
    && Math.abs(Number(negatives[0].amount)) === amount
    && Number(positives[0].amount) === amount) return "funds_reinstated";

  return null;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;
  try {
    const { id } = await context.params;
    if (!UUID_PATTERN.test(id)) return NextResponse.json({ error: "注文IDが不正です。" }, { status: 400, headers: noStore });
    const { data, error } = await dbAdmin().from("stripe_coin_order_reversals")
      .select("payment_order_id,payer_user_id,target_coin_amount,reversed_coin_amount,debt_remaining,unfulfilled_paid_amount_jpy,last_action,last_stripe_status,last_funds_state,updated_at")
      .eq("payment_order_id", id).maybeSingle();
    if (error) throw error;
    return NextResponse.json({ success: true, wallet: data ?? null }, { headers: noStore });
  } catch (error) {
    console.error("Stripe wallet state read error:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "返還・債務状況を取得できませんでした。" }, { status: 500, headers: noStore });
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;
  try {
    const { id } = await context.params;
    if (!UUID_PATTERN.test(id)) return NextResponse.json({ error: "注文IDが不正です。" }, { status: 400, headers: noStore });
    const body = await request.json().catch(() => null) as { action?: unknown; note?: unknown } | null;
    if (!body || !["refund", "dispute_lost", "dispute_won", "dispute_no_funds"].includes(String(body.action))
      || typeof body.note !== "string" || body.note.trim().length < 1 || body.note.trim().length > 2000) {
      return NextResponse.json({ error: "照合区分または管理者メモが不正です。" }, { status: 400, headers: noStore });
    }
    const db = dbAdmin();
    const { data: order, error: orderError } = await db.from("payment_orders")
      .select("id,payer_user_id,amount_jpy,coin_amount,stripe_payment_intent_id,stripe_checkout_session_id,stripe_dispute_id,stripe_dispute_status,stripe_disputed_amount_jpy,stripe_dispute_funds_state")
      .eq("id", id).eq("payment_type", "coin_purchase").maybeSingle<Order>();
    if (orderError || !order || !order.stripe_payment_intent_id) {
      return NextResponse.json({ error: "Stripe注文を特定できません。" }, { status: 404, headers: noStore });
    }

    const pi = await stripeGet<StripePaymentIntent>(`payment_intents/${encodeURIComponent(order.stripe_payment_intent_id)}`);
    if (pi.id !== order.stripe_payment_intent_id || pi.livemode !== (process.env.STRIPE_EXPECTED_MODE === "live")
      || pi.status !== "succeeded" || pi.amount !== order.amount_jpy
      || pi.amount_received !== order.amount_jpy || pi.currency?.toLowerCase() !== "jpy") {
      return NextResponse.json({ error: "Stripe PaymentIntentと注文金額・モードが一致しません。holdを維持します。" }, { status: 409, headers: noStore });
    }
    const expectedLiveMode = process.env.STRIPE_EXPECTED_MODE === "live";
    const charges = await listAll<StripeCharge>(`charges?payment_intent=${encodeURIComponent(order.stripe_payment_intent_id)}`);
    if (charges.length === 0 || charges.length > 25 || charges.some((charge) => stripeObjectId(charge.payment_intent) !== order.stripe_payment_intent_id
      || charge.livemode !== expectedLiveMode || charge.currency?.toLowerCase() !== "jpy"
      || !Number.isSafeInteger(charge.amount) || Number(charge.amount) !== order.amount_jpy
      || typeof charge.disputed !== "boolean")) {
      return NextResponse.json({ error: "PaymentIntentに紐づくCharge一覧を完全に検証できません。holdを維持します。" }, { status: 409, headers: noStore });
    }
    const chargeIds = charges.map((charge) => charge.id).filter((value): value is string => typeof value === "string");
    const disputes = await listPaymentIntentDisputes(order.stripe_payment_intent_id, chargeIds);
    if (charges.some((charge) => charge.disputed === true) && disputes.length === 0) {
      return NextResponse.json({ error: "ChargeにDispute履歴がありますがDispute詳細を取得できません。holdを維持します。" }, { status: 409, headers: noStore });
    }
    // PaymentIntent filter includes every associated Charge's refunds, not only
    // the latest Charge. Stripe's Refund list supports payment_intent filtering.
    const refunds = await listAll<StripeRefund>(`refunds?payment_intent=${encodeURIComponent(order.stripe_payment_intent_id)}`);
    if (refunds.some((refund) => {
      const refundPaymentIntent = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
      // Refund objects do not expose livemode. The associated Charge has
      // already been validated for livemode, PaymentIntent, amount, and currency.
      // Verify each Refund's own linkage and financial fields instead.
      const refundChargeId = stripeObjectId(refund.charge);
      return refundPaymentIntent !== order.stripe_payment_intent_id
        || !refundChargeId || !chargeIds.includes(refundChargeId)
        || !Number.isSafeInteger(refund.amount) || Number(refund.amount) <= 0
        || refund.currency?.toLowerCase() !== "jpy";
    })) {
      return NextResponse.json({ error: "RefundのPaymentIntentを個別に確認できない、または注文と一致しません。holdを維持します。" }, { status: 409, headers: noStore });
    }
    if (refunds.some((refund) => !["succeeded", "failed", "canceled"].includes(String(refund.status)))) {
      return NextResponse.json({ error: "Stripe Refundに処理中または未確定のものがあります。状態確定までholdを維持します。" }, { status: 409, headers: noStore });
    }
    // Always inspect Disputes, even for a refund-only action. Otherwise a missed
    // dispute webhook could let a refund reconciliation clear the last known hold.
    if (disputes.some((dispute) => {
      const disputePaymentIntentId = stripeObjectId(dispute.payment_intent);
      const disputeChargeId = stripeObjectId(dispute.charge);
      return (disputePaymentIntentId !== null && disputePaymentIntentId !== order.stripe_payment_intent_id)
      || !disputeChargeId || !chargeIds.includes(disputeChargeId)
      || dispute.livemode !== expectedLiveMode
      || dispute.currency?.toLowerCase() !== "jpy"
      || !Number.isSafeInteger(dispute.amount) || Number(dispute.amount) <= 0
      || Number(dispute.amount) > order.amount_jpy;
    })) {
      return NextResponse.json({ error: "DisputeのPaymentIntent／Charge・mode・金額・通貨を個別確認できません。holdを維持します。" }, { status: 409, headers: noStore });
    }
    if (body.action === "refund" && (disputes.length > 0 || order.stripe_dispute_id)) {
      return NextResponse.json({ error: "この注文にはDispute履歴があります。返金単独では照合せず、Disputeの確定状態を含めて照合してください。" }, { status: 409, headers: noStore });
    }
    const refundIds = refunds.map((refund) => refund.id).filter((value): value is string => typeof value === "string");
    const refundChargeIds = Array.from(new Set(refunds.map((refund) => typeof refund.charge === "string" ? refund.charge : refund.charge?.id)
      .filter((value): value is string => typeof value === "string")));
    const succeededRefunds = refunds.filter((refund) => refund.status === "succeeded");
    if (succeededRefunds.some((refund) => refund.currency?.toLowerCase() !== "jpy"
      || !Number.isSafeInteger(refund.amount) || Number(refund.amount) <= 0)) {
      return NextResponse.json({ error: "成功済みRefundの通貨または金額を検証できません。holdを維持します。" }, { status: 409, headers: noStore });
    }
    const refundedAmount = succeededRefunds.reduce((sum, refund) => sum + Number(refund.amount), 0);
    if (!Number.isSafeInteger(refundedAmount) || refundedAmount > order.amount_jpy) {
      return NextResponse.json({ error: "Stripe返金累計が注文金額と整合しません。" }, { status: 409, headers: noStore });
    }

    let disputeStatus: string | null = null;
    let fundsState: string | null = null;
    let disputedAmount = 0;
    if (body.action === "dispute_lost" || body.action === "dispute_won" || body.action === "dispute_no_funds") {
      // The wallet RPC models one dispute amount per order. If Stripe returns
      // multiple disputes for the same PaymentIntent, applying only the newest
      // one could under-reverse coins or clear only part of the incident set.
      // Do not guess an aggregate: require manual review until multi-dispute
      // accounting is explicitly supported end-to-end.
      if (disputes.length !== 1) {
        return NextResponse.json({ error: disputes.length === 0
          ? "Stripe Disputeを確認できません。holdを維持します。"
          : "同一PaymentIntentに複数のDispute履歴があります。過少回収を防ぐため自動照合を停止し、個別照合してください。" }, { status: 409, headers: noStore });
      }
      const current = disputes[0];
      const currentPaymentIntentId = current ? stripeObjectId(current.payment_intent) : null;
      const currentChargeId = current ? stripeObjectId(current.charge) : null;
      if (!current || current.id !== order.stripe_dispute_id
        || (currentPaymentIntentId !== null && currentPaymentIntentId !== order.stripe_payment_intent_id)
        || !currentChargeId || !chargeIds.includes(currentChargeId)
        || (order.stripe_disputed_amount_jpy !== null && Number(order.stripe_disputed_amount_jpy) !== Number(current.amount))) {
        return NextResponse.json({ error: "最新のDisputeを注文と照合できません。" }, { status: 409, headers: noStore });
      }
      if (order.stripe_dispute_status !== current.status) {
        return NextResponse.json({ error: "Stripeの最新Dispute状態と注文側のWebhook記録が一致しません。状態の取り違えを防ぐためholdを維持します。" }, { status: 409, headers: noStore });
      }
      if (current.livemode !== expectedLiveMode
        || current.currency?.toLowerCase() !== "jpy"
        || !Number.isSafeInteger(current.amount) || Number(current.amount) <= 0
        || Number(current.amount) > order.amount_jpy) {
        return NextResponse.json({ error: "Disputeのモード・通貨・金額を注文と照合できません。holdを維持します。" }, { status: 409, headers: noStore });
      }
      disputeStatus = current.status || null;
      const liveFundsState = deriveDisputeFundsState(current);
      if (!liveFundsState) {
        return NextResponse.json({ error: "StripeのDispute資金移動履歴を一意に確認できません。Webhook記録だけで補完せず、holdを維持して個別確認してください。" }, { status: 409, headers: noStore });
      }
      if (order.stripe_dispute_funds_state && order.stripe_dispute_funds_state !== liveFundsState) {
        return NextResponse.json({ error: "Stripeの最新資金移動履歴とWebhook保存状態が矛盾しています。自動精算せず個別確認してください。" }, { status: 409, headers: noStore });
      }
      // A missing funds_withdrawn / funds_reinstated webhook can be recovered
      // from the live Dispute balance transactions, but a contradictory saved
      // state is never overwritten automatically.
      fundsState = liveFundsState;
      disputedAmount = Number(current.amount);
      if (body.action === "dispute_lost" && (disputeStatus !== "lost" || fundsState !== "funds_withdrawn")) {
        return NextResponse.json({ error: "敗訴とStripe上の資金引落しの両方が確認できません。holdを維持します。" }, { status: 409, headers: noStore });
      }
      if (body.action === "dispute_won" && (disputeStatus !== "won" || fundsState !== "funds_reinstated")) {
        return NextResponse.json({ error: "勝訴とStripe上の資金再入金の両方が確認できません。holdを維持します。" }, { status: 409, headers: noStore });
      }
      if (body.action === "dispute_no_funds" && (!(["warning_closed", "prevented"].includes(String(disputeStatus))) || fundsState !== "no_funds")) {
        return NextResponse.json({ error: "資金移動なしで終了したDisputeとして確認できません。holdを維持します。" }, { status: 409, headers: noStore });
      }
      if (body.action === "dispute_no_funds") {
        disputedAmount = 0;
        fundsState = null; // SQL stores no movement as NULL, not a synthetic funds state.
      }
      if (body.action === "dispute_lost" && refundedAmount + disputedAmount > order.amount_jpy) {
        return NextResponse.json({ error: "累計返金額とDispute金額の合計が購入金額を超えています。自動回収せず個別照合してください。" }, { status: 409, headers: noStore });
      }
    }
    if (body.action === "refund" && refunds.length === 0) {
      return NextResponse.json({ error: "StripeでRefundオブジェクトを確認できません。" }, { status: 409, headers: noStore });
    }
    const { data, error } = await db.rpc("reconcile_stripe_coin_order_wallet", {
      p_order_id: order.id, p_admin_line_user_id: auth.userId, p_action: body.action,
      p_refunded_amount_jpy: refundedAmount, p_disputed_amount_jpy: disputedAmount,
      p_dispute_id: body.action === "refund" ? null : order.stripe_dispute_id,
      p_refund_ids: refundIds, p_charge_ids: chargeIds,
      p_dispute_status: disputeStatus, p_funds_state: fundsState,
      p_confirmed_in_stripe: true, p_note: body.note.trim(),
    });
    if (error || !data?.success) return NextResponse.json({ error: data?.errorMessage || "ウォレット照合に失敗しました。" }, { status: 409, headers: noStore });
    return NextResponse.json({ success: true, result: data }, { headers: noStore });
  } catch (error) {
    console.error("Stripe wallet reconciliation error:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "Stripeウォレット照合に失敗しました。金融holdは維持されています。" }, { status: 500, headers: noStore });
  }
}
