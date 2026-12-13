import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";
import { assertStripeEventMode, stripeGet, stripeRequest } from "@/lib/stripe";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, no-cache, must-revalidate" };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type StripeObject = Record<string, unknown>;
type SessionList = StripeObject & { data?: StripeObject[]; has_more?: boolean };
function dbAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
function sessionOrderId(session: StripeObject): string | null {
  const metadata = session.metadata && typeof session.metadata === "object" ? session.metadata as StripeObject : {};
  return typeof metadata.payment_order_id === "string" ? metadata.payment_order_id : null;
}
function objectId(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as StripeObject).id === "string") return (value as StripeObject).id as string;
  return null;
}
async function findSessionsForOrder(orderId: string, createdAt: string): Promise<StripeObject[]> {
  const createdSeconds = Math.max(0, Math.floor(Date.parse(createdAt) / 1000) - 300);
  if (!Number.isSafeInteger(createdSeconds)) throw new Error("注文作成日時が不正です");
  const matches: StripeObject[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const params = new URLSearchParams({ "created[gte]": String(createdSeconds), limit: "100" });
    if (startingAfter) params.set("starting_after", startingAfter);
    const result = await stripeGet<SessionList>(`checkout/sessions?${params.toString()}`);
    const batch = Array.isArray(result.data) ? result.data : [];
    for (const session of batch) {
      if (sessionOrderId(session) === orderId || session.client_reference_id === orderId) matches.push(session);
    }
    if (result.has_more !== true) return matches;
    const last = batch.length ? batch[batch.length - 1].id : null;
    if (typeof last !== "string" || last === startingAfter) throw new Error("Stripe Checkout Session一覧のページングを継続できません");
    startingAfter = last;
  }
  throw new Error("Stripe Checkout Session一覧が多すぎるため完全照合できません");
}
type RouteContext = { params: Promise<{ id: string }> };
export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;
  try {
    const { id } = await context.params;
    if (!UUID_PATTERN.test(id)) return NextResponse.json({ error: "注文IDが不正です。" }, { status: 400, headers: noStore });
    const body = await request.json().catch(() => null) as { note?: unknown } | null;
    if (typeof body?.note !== "string" || body.note.trim().length < 1 || body.note.trim().length > 2000) {
      return NextResponse.json({ error: "照合記録を入力してください。" }, { status: 400, headers: noStore });
    }
    const db = dbAdmin();
    const { data: order, error } = await db.from("payment_orders")
      .select("id,status,amount_jpy,currency,coin_amount,created_at,coin_purchase_generation,stripe_checkout_session_id,stripe_payment_intent_id,metadata")
      .eq("id", id).eq("payment_type", "coin_purchase").maybeSingle();
    if (error || !order) return NextResponse.json({ error: "購入注文が見つかりません。" }, { status: 404, headers: noStore });
    if (order.status !== "pending" || order.stripe_checkout_session_id) {
      return NextResponse.json({ error: "Session未保存のpending注文ではありません。" }, { status: 409, headers: noStore });
    }
    if (Date.now() - Date.parse(order.created_at) < 20 * 60 * 60 * 1000) {
      return NextResponse.json({ error: "注文作成から20時間経過していないため、照合対象外です。" }, { status: 409, headers: noStore });
    }

    const matches = await findSessionsForOrder(order.id, order.created_at);
    if (matches.length > 1) {
      return NextResponse.json({ error: `Stripe上に注文IDと一致するSessionが${matches.length}件あります。二重決済防止のため自動処理を停止しました。` }, { status: 409, headers: noStore });
    }
    if (matches.length === 0) {
      const { data: cancelled, error: cancelError } = await db.from("payment_orders")
        .update({ status: "cancelled", updated_at: new Date().toISOString(), metadata: { ...(order.metadata && typeof order.metadata === "object" ? order.metadata : {}), session_reconciliation: "no_session_found_after_complete_stripe_list", session_reconciliation_note: body.note.trim() } })
        .eq("id", order.id).eq("status", "pending").is("stripe_checkout_session_id", null)
        .select("id").maybeSingle();
      if (cancelError || !cancelled) return NextResponse.json({ error: "注文状態が変化したため終了できませんでした。" }, { status: 409, headers: noStore });
      return NextResponse.json({ success: true, result: "cancelled_no_session_found" }, { headers: noStore });
    }

    const sessionId = String(matches[0].id ?? "");
    const session = await stripeGet<StripeObject>(`checkout/sessions/${encodeURIComponent(sessionId)}`);
    assertStripeEventMode(session.livemode);
    if (session.id !== sessionId || (sessionOrderId(session) !== order.id && session.client_reference_id !== order.id)
      || session.mode !== "payment" || Number(session.amount_total) !== order.amount_jpy
      || String(session.currency).toLowerCase() !== "jpy") {
      return NextResponse.json({ error: "Stripe Sessionの注文ID・金額・通貨が一致しません。手動確認が必要です。" }, { status: 409, headers: noStore });
    }
    const metadata = session.metadata && typeof session.metadata === "object" ? session.metadata as StripeObject : {};
    if (metadata.payment_type !== "coin_purchase") {
      return NextResponse.json({ error: "Sessionの決済種別がコイン購入ではありません。" }, { status: 409, headers: noStore });
    }
    const paymentIntentId = objectId(session.payment_intent);
    const { data: purchaseFlag, error: flagError } = await db.from("payment_feature_settings")
      .select("coin_purchase_enabled,coin_purchase_generation").eq("id", 1).maybeSingle();
    if (flagError || !purchaseFlag) throw new Error("購入機能の状態を取得できませんでした");
    let resolvedSessionStatus = session.status;
    if (session.status === "open" && (purchaseFlag.coin_purchase_enabled !== true || order.coin_purchase_generation !== purchaseFlag.coin_purchase_generation)) {
      const expired = await stripeRequest<StripeObject>(
        `checkout/sessions/${encodeURIComponent(sessionId)}/expire`, new URLSearchParams(),
      );
      if (expired.status !== "expired") throw new Error("購入OFF後のCheckout Session失効を確認できませんでした");
      resolvedSessionStatus = "expired";
    }
    const patch: Record<string, unknown> = {
      stripe_checkout_session_id: sessionId,
      stripe_checkout_url: typeof session.url === "string" ? session.url : null,
      updated_at: new Date().toISOString(),
    };
    if (paymentIntentId) patch.stripe_payment_intent_id = paymentIntentId;
    if (resolvedSessionStatus === "expired") patch.status = "cancelled";
    const { data: attached, error: attachError } = await db.from("payment_orders")
      .update(patch).eq("id", order.id).eq("status", "pending").is("stripe_checkout_session_id", null)
      .select("id").maybeSingle();
    if (attachError || !attached) return NextResponse.json({ error: "Sessionを注文に安全に紐付けできませんでした。" }, { status: 409, headers: noStore });

    if (session.status === "complete" && session.payment_status === "paid" && paymentIntentId) {
      const { data: fulfillment, error: fulfillmentError } = await db.rpc("complete_stripe_coin_purchase", {
        p_order_id: order.id, p_checkout_session_id: sessionId,
        p_payment_intent_id: paymentIntentId, p_paid_amount: order.amount_jpy, p_currency: "jpy",
      });
      if (fulfillmentError || !fulfillment?.success) {
        return NextResponse.json({ error: fulfillment?.errorMessage || "Sessionは紐付きましたが、コイン付与は保留されています。Webhook再試行または管理者確認が必要です。" }, { status: 409, headers: noStore });
      }
      return NextResponse.json({ success: true, result: fulfillment.status ?? "processed" }, { headers: noStore });
    }
    if (session.status === "open" && resolvedSessionStatus === "open") {
      return NextResponse.json({ success: true, result: "open_session_attached" }, { headers: noStore });
    }
    if (session.status === "complete") {
      return NextResponse.json({ success: true, result: "completed_payment_pending", checkoutUrl: null }, { headers: noStore });
    }
    if (resolvedSessionStatus !== "expired") {
      return NextResponse.json({ error: "Stripe Sessionの状態が確定できません。手動確認が必要です。" }, { status: 409, headers: noStore });
    }
    return NextResponse.json({ success: true, result: "expired_session_attached_and_order_cancelled" }, { headers: noStore });
  } catch (error) {
    console.error("Stale Stripe Checkout Session reconciliation error:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "Stripe Sessionの照合に失敗しました。注文状態は自動変更していません。" }, { status: 500, headers: noStore });
  }
}

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;

  try {
    const { id } = await context.params;

    if (!UUID_PATTERN.test(id)) {
      return NextResponse.json(
        { error: "注文IDが不正です。" },
        { status: 400, headers: noStore }
      );
    }

    const db = dbAdmin();
    const { data: order, error } = await db
      .from("payment_orders")
      .select(
        "id,status,amount_jpy,currency,coin_amount,created_at,coin_purchase_generation,stripe_checkout_session_id"
      )
      .eq("id", id)
      .eq("payment_type", "coin_purchase")
      .maybeSingle();

    if (error || !order) {
      return NextResponse.json(
        { error: "購入注文が見つかりません。" },
        { status: 404, headers: noStore }
      );
    }

    if (order.stripe_checkout_session_id) {
      return NextResponse.json(
        { error: "Session IDが既に保存されています。通常の注文詳細で確認してください。" },
        { status: 409, headers: noStore }
      );
    }

    const matches = await findSessionsForOrder(order.id, order.created_at);

    const sessions = [];

    for (const item of matches) {
      const sessionId = typeof item.id === "string" ? item.id : null;
      if (!sessionId) continue;

      const session = await stripeGet<StripeObject>(
        `checkout/sessions/${encodeURIComponent(sessionId)}`
      );

      assertStripeEventMode(session.livemode);

      sessions.push({
        id: session.id,
        status: session.status ?? null,
        payment_status: session.payment_status ?? null,
        mode: session.mode ?? null,
        amount_total: session.amount_total ?? null,
        currency: session.currency ?? null,
        created: session.created ?? null,
        expires_at: session.expires_at ?? null,
        payment_order_id: sessionOrderId(session),
        client_reference_id: session.client_reference_id ?? null,
        payment_type:
          session.metadata && typeof session.metadata === "object"
            ? (session.metadata as StripeObject).payment_type ?? null
            : null,
      });
    }

    return NextResponse.json(
      {
        success: true,
        readOnly: true,
        order: {
          id: order.id,
          status: order.status,
          amount_jpy: order.amount_jpy,
          coin_amount: order.coin_amount,
          generation: order.coin_purchase_generation,
          created_at: order.created_at,
        },
        completeSearch: true,
        matchCount: sessions.length,
        sessions,
        message:
          sessions.length === 0
            ? "一致するCheckout Sessionは見つかりませんでした。注文状態は変更していません。"
            : `${sessions.length}件のSessionが見つかりました。注文状態は変更していません。`,
      },
      { headers: noStore }
    );
  } catch (error) {
    console.error(
      "Read-only Stripe Checkout Session lookup error:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "読み取り専用Stripe照合に失敗しました。注文状態は変更していません。" },
      { status: 500, headers: noStore }
    );
  }
}
