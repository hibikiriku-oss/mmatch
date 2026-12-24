import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { assertStripeEventMode, getExpectedStripeMode } from "@/lib/stripe";
import { notifyAdminActionRequired } from "@/lib/admin-action-notification";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StripeObject = Record<string, unknown>;
type StripeEvent = { id: string; type: string; created: number; livemode?: boolean; api_version?: string | null; data?: { object?: StripeObject } };
const noStore = { "Cache-Control": "no-store, no-cache, must-revalidate" };
function safeStripeErrorMetadata(error: unknown): Record<string, string | number> {
  const metadata =
    typeof error === "object" && error !== null
      ? (error as {
          status?: unknown;
          type?: unknown;
          code?: unknown;
          param?: unknown;
          requestId?: unknown;
          message?: unknown;
          details?: unknown;
          hint?: unknown;
        })
      : null;
  const safeText = (value: unknown): string | undefined =>
    typeof value === "string"
      ? value.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 100) || undefined
      : undefined;
  const safeDiagnostic = (value: unknown): string | undefined =>
    typeof value === "string"
      ? value
          .replace(/[\r\n\t]+/g, " ")
          .replace(/\b(?:pi|ch|evt|re|cs|cus|acct)_[A-Za-z0-9]+\b/g, "[redacted]")
          .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "[redacted]")
          .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
          .replace(/\+?\d[\d\s().-]{7,}\d/g, "[redacted-phone]")
          .slice(0, 240) || undefined
      : undefined;
  return {
    name:
      error instanceof Error
        ? error.name.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80) || "Error"
        : "UnknownError",
    ...(typeof metadata?.status === "number" ? { status: metadata.status } : {}),
    ...(safeText(metadata?.type) ? { type: safeText(metadata?.type)! } : {}),
    ...(safeText(metadata?.code) ? { code: safeText(metadata?.code)! } : {}),
    ...(safeText(metadata?.param) ? { param: safeText(metadata?.param)! } : {}),
    ...(safeText(metadata?.requestId) ? { requestId: safeText(metadata?.requestId)! } : {}),
    ...(safeDiagnostic(metadata?.message ?? (error instanceof Error ? error.message : undefined))
      ? { message: safeDiagnostic(metadata?.message ?? (error instanceof Error ? error.message : undefined))! }
      : {}),
    ...(safeDiagnostic(metadata?.details) ? { details: safeDiagnostic(metadata?.details)! } : {}),
    ...(safeDiagnostic(metadata?.hint) ? { hint: safeDiagnostic(metadata?.hint)! } : {}),
  };
}

function safeStripeErrorSummary(error: unknown): string {
  return Object.entries(safeStripeErrorMetadata(error))
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
}


function verifySignature(rawBody: string, header: string, secret: string): boolean {
  const parts = header.split(",").map((part) => part.trim());
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2);
  const signatures = parts.filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  if (!timestamp || signatures.length === 0) return false;
  const timestampNumber = Number(timestamp);
  if (!Number.isFinite(timestampNumber) || Math.abs(Date.now() / 1000 - timestampNumber) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest();
  return signatures.some((signature) => {
    try {
      if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
      const actual = Buffer.from(signature, "hex");
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    } catch { return false; }
  });
}

function dbAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function saveWebhookState(
  db: SupabaseClient,
  eventId: string,
  processingToken: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const { data, error } = await db.from("stripe_webhook_events")
    .update(patch)
    .eq("stripe_event_id", eventId)
    .eq("processing_token", processingToken)
    .select("id")
    .maybeSingle();
  if (error) {
    throw new Error(`Webhook event state update failed (code=${error.code ?? "unknown"}): ${error.message}`);
  }
  if (!data?.id) {
    throw new Error("Webhook event state update returned no row; processing lease may have been lost");
  }
}

function asObject(value: unknown): StripeObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as StripeObject : null;
}
function stripeId(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  const object = asObject(value);
  return typeof object?.id === "string" && object.id.length > 0 ? object.id : null;
}
function metadataString(object: StripeObject, key: string): string | null {
  const metadata = asObject(object.metadata);
  return typeof metadata?.[key] === "string" ? metadata[key] as string : null;
}
function positiveInteger(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

async function stripeGet<T extends StripeObject>(path: string): Promise<T> {
  const secret = process.env.STRIPE_SECRET_KEY;
  if (!secret) throw new Error("STRIPE_SECRET_KEY is not configured");
  getExpectedStripeMode();
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${secret}` },
    cache: "no-store",
  });
  const payload = await response.json() as T & {
    error?: { type?: string; code?: string; param?: string };
  };
  if (!response.ok) {
    console.error("Stripe webhook upstream lookup failed:", {
      status: response.status,
      type: typeof payload.error?.type === "string" ? payload.error.type.slice(0, 100) : null,
      code: typeof payload.error?.code === "string" ? payload.error.code.slice(0, 100) : null,
      param: typeof payload.error?.param === "string" ? payload.error.param.slice(0, 100) : null,
      requestId: response.headers.get("request-id")?.slice(0, 100) ?? null,
    });
    throw new Error(`Stripe API error (${response.status})`);
  }
  return payload;
}

async function resolvePaymentIntentId(object: StripeObject): Promise<string | null> {
  const direct = stripeId(object.payment_intent);
  if (direct) return direct;
  const chargeId = stripeId(object.charge) || (typeof object.object === "string" && object.object === "charge" ? stripeId(object.id) : null);
  if (!chargeId) return null;
  const charge = await stripeGet<StripeObject>(`charges/${encodeURIComponent(chargeId)}`);
  return stripeId(charge.payment_intent);
}

async function resolvePaymentOrderId(object: StripeObject, paymentIntentId: string | null): Promise<string | null> {
  const directOrderId = metadataString(object, "payment_order_id");
  if (directOrderId) return directOrderId;
  if (!paymentIntentId) return null;
  const paymentIntent = await stripeGet<StripeObject>(`payment_intents/${encodeURIComponent(paymentIntentId)}`);
  return metadataString(paymentIntent, "payment_order_id");
}

async function recordPaymentIncident(
  db: SupabaseClient,
  event: StripeEvent,
  processingToken: string,
  incidentObject: StripeObject,
  incidentType: string,
  paymentIntentId: string | null,
  resolvedOrderId: string | null,
): Promise<boolean> {
  if (!Number.isSafeInteger(event.created) || event.created < 0) {
    throw new Error("Stripe event creation timestamp is missing or invalid");
  }

  const actualAmount = positiveInteger(incidentObject.amount_refunded)
    ?? positiveInteger(incidentObject.amount)
    ?? positiveInteger(incidentObject.amount_disputed);
  const currency = typeof incidentObject.currency === "string"
    ? incidentObject.currency.toLowerCase()
    : null;
  const { data, error } = await db.rpc("record_stripe_payment_incident_ordered", {
    p_order_id: resolvedOrderId,
    p_payment_intent_id: paymentIntentId,
    p_processing_event_id: event.id,
    p_processing_token: processingToken,
    p_event_created: event.created,
    p_event_type: event.type,
    p_incident_type: incidentType,
    p_actual_amount: actualAmount,
    p_actual_currency: currency,
    p_object_id: typeof incidentObject.id === "string" ? incidentObject.id : null,
    p_object_status: typeof incidentObject.status === "string" ? incidentObject.status : null,
    p_reason: typeof incidentObject.reason === "string" ? incidentObject.reason : null,
  });
  if (error) {
    throw new Error(`決済事故の原子的な記録に失敗しました (code=${error.code ?? "unknown"}): ${error.message}`);
  }
  if (data?.legacyOrderingUnknown) {
    throw new Error("既存の決済事故にStripeイベント順序情報がありません。管理者による照合が必要です。");
  }
  if (data?.staleLease) throw new Error("Webhookの処理リースが失効しました。");
  if (data?.ambiguousOrdering) throw new Error("同一秒に異なるStripeイベントが存在するため、順序を確定できません。管理者による照合が必要です。");
  if (!data?.success) {
    if (data?.notFound) return false;
    throw new Error(data?.errorMessage || "決済事故を記録できませんでした。");
  }
  // A stale/already-recorded incident is still a successfully linked event.
  // Downstream order-state RPCs have their own event-order guards and must
  // still run on retries, otherwise a prior partial failure can never heal.
  return data.recorded === true || data.staleEvent === true || data.alreadyProcessed === true;
}


type StripeRefund = StripeObject & { id?: string };
type StripeRefundList = StripeObject & { data?: StripeRefund[]; has_more?: boolean };

async function listAllChargeRefunds(chargeId: string): Promise<StripeRefund[]> {
  const refunds: StripeRefund[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const params = new URLSearchParams({ charge: chargeId, limit: "100" });
    if (startingAfter) params.set("starting_after", startingAfter);
    const result = await stripeGet<StripeRefundList>(`refunds?${params.toString()}`);
    const batch = Array.isArray(result.data) ? result.data.filter((item) => typeof item?.id === "string") : [];
    refunds.push(...batch);
    if (result.has_more !== true) return refunds;
    const lastId = batch.length > 0 ? batch[batch.length - 1].id : null;
    if (!lastId || lastId === startingAfter) {
      throw new Error("Stripe Refund pagination did not advance safely");
    }
    startingAfter = lastId;
  }
  throw new Error("Stripe Refund pagination exceeded the safety limit");
}

async function updateRefundedCoinOrderStatus(
  db: SupabaseClient,
  orderId: string | null,
  paymentIntentId: string | null,
  charge: StripeObject,
  event: StripeEvent,
): Promise<void> {
  if (!orderId || !paymentIntentId) return;
  const refundedAmount = positiveInteger(charge.amount_refunded);
  const chargeAmount = positiveInteger(charge.amount);
  if (!refundedAmount || !chargeAmount || refundedAmount > chargeAmount) return;
  const { data, error } = await db.rpc("apply_stripe_coin_order_refund_event", {
    p_order_id: orderId,
    p_payment_intent_id: paymentIntentId,
    p_refunded_amount_jpy: refundedAmount,
    p_charge_amount_jpy: chargeAmount,
    p_event_created: event.created,
    p_event_id: event.id,
  });
  if (error) {
    throw new Error(`Could not reconcile coin order refund status (code=${error.code ?? "unknown"}): ${error.message}`);
  }
  if (!data?.success) {
    throw new Error(data?.errorMessage || "Could not reconcile coin order refund status");
  }
  if (data.ambiguousOrdering) {
    throw new Error("Same-second Stripe refund events require manual reconciliation");
  }
}

async function activateWebhookReconciliationHold(
  db: SupabaseClient,
  event: StripeEvent,
  object: StripeObject,
  errorMessage: string,
): Promise<string | null> {
  let paymentIntentId: string | null = stripeId(object.payment_intent);
  try { paymentIntentId = paymentIntentId ?? await resolvePaymentIntentId(object); } catch { /* use the direct PaymentIntent ID when Stripe lookup is temporarily unavailable */ }
  let orderId = metadataString(object, "payment_order_id");
  if (!orderId && paymentIntentId) {
    try {
      orderId = await resolvePaymentOrderId(object, paymentIntentId);
    } catch {
      // A temporary Stripe lookup failure must not prevent a DB identity fallback.
    }
    if (!orderId) {
      const { data: matchedOrder } = await db.from("payment_orders")
        .select("id").eq("stripe_payment_intent_id", paymentIntentId)
        .eq("payment_type", "coin_purchase").maybeSingle();
      orderId = matchedOrder?.id ?? null;
    }
  }
  if (!orderId) return null;
  const isRefund = event.type === "charge.refunded" || event.type.startsWith("refund.");
  const isDispute = event.type.startsWith("charge.dispute.");
  const isPaidCheckout = (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded")
    && object.payment_status === "paid";
  if (!isRefund && !isDispute && !isPaidCheckout) return null;
  const incidentPrefix = isRefund ? "refund_reconciliation" : isDispute ? "dispute_reconciliation" : "checkout_reconciliation";
  const { data, error } = await db.rpc("activate_stripe_webhook_reconciliation_hold", {
    p_order_id: orderId,
    p_payment_intent_id: paymentIntentId,
    p_event_id: event.id,
    p_event_created: event.created,
    p_event_type: event.type,
    p_incident_prefix: incidentPrefix,
    p_actual_session_id: isPaidCheckout && typeof object.id === "string" ? object.id : null,
    p_details: {
      payment_status: isPaidCheckout ? object.payment_status : null,
      coin_purchase_generation: metadataString(object, "coin_purchase_generation"),
      stripe_object_id: typeof object.id === "string" ? object.id : null,
      object_status: typeof object.status === "string" ? object.status : null,
      actual_amount: positiveInteger(object.amount_refunded) ?? positiveInteger(object.amount) ?? positiveInteger(object.amount_disputed),
      actual_currency: typeof object.currency === "string" ? object.currency.toLowerCase() : null,
      processing_error: errorMessage.slice(0, 500),
    },
  });
  if (error || !data?.success) throw new Error(data?.errorMessage || "Could not activate Stripe financial hold");
  return orderId;
}

async function processRefundOrDispute(db: SupabaseClient, event: StripeEvent, processingToken: string, object: StripeObject): Promise<boolean> {
  const paymentIntentId = await resolvePaymentIntentId(object);
  const orderId = await resolvePaymentOrderId(object, paymentIntentId);
  if (event.type === "charge.refunded") {
    const chargeId = typeof object.id === "string" ? object.id : "unknown_charge";
    const refundData = await listAllChargeRefunds(chargeId);
    let recorded = await recordPaymentIncident(db, event, processingToken, object, `charge_refunded:${chargeId}`, paymentIntentId, orderId);
    if (refundData.length === 0) {
      if (recorded) await updateRefundedCoinOrderStatus(db, orderId, paymentIntentId, object, event);
      return recorded;
    }
    for (const refund of refundData) {
      const refundId = typeof refund.id === "string" ? refund.id : `unknown_${chargeId}`;
      recorded = await recordPaymentIncident(db, event, processingToken, { ...refund, currency: refund.currency ?? object.currency }, `refund:${refundId}`, paymentIntentId, orderId) || recorded;
    }
    if (recorded) await updateRefundedCoinOrderStatus(db, orderId, paymentIntentId, object, event);
    return recorded;
  }

  if (event.type.startsWith("refund.")) {
    const refundId = typeof object.id === "string" ? object.id : event.id;
    return recordPaymentIncident(db, event, processingToken, object, `refund:${refundId}`, paymentIntentId, orderId);
  }

  const disputeId = typeof object.id === "string" ? object.id : event.id;
  const recorded = await recordPaymentIncident(db, event, processingToken, object, `dispute:${disputeId}`, paymentIntentId, orderId);
  if (recorded && orderId && paymentIntentId) {
    const amount = Number(object.amount);
    const status = typeof object.status === "string" ? object.status : "";
    const fundsState = event.type === "charge.dispute.funds_withdrawn" ? "funds_withdrawn"
      : event.type === "charge.dispute.funds_reinstated" ? "funds_reinstated" : null;
    const { data, error } = await db.rpc("update_stripe_coin_order_dispute_state", {
      p_order_id: orderId, p_payment_intent_id: paymentIntentId, p_dispute_id: disputeId,
      p_dispute_status: status, p_disputed_amount: Number.isSafeInteger(amount) && amount >= 0 ? amount : 0,
      p_event_created: event.created, p_event_id: event.id, p_funds_state: fundsState,
    });
    if (error || !data?.success) throw new Error(data?.errorMessage || "Dispute状態の注文反映に失敗しました");
  }
  return recorded;
}

export async function POST(request: NextRequest) {
  let infrastructureStage = "verify_request";
  try {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    const signature = request.headers.get("stripe-signature");
    if (!secret || !signature) return NextResponse.json({ error: "Webhook configuration missing" }, { status: 400, headers: noStore });
    const rawBody = await request.text();
    if (!verifySignature(rawBody, signature, secret)) return NextResponse.json({ error: "Invalid signature" }, { status: 400, headers: noStore });
    let event: StripeEvent;
    try { event = JSON.parse(rawBody) as StripeEvent; }
    catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: noStore }); }
    if (!event?.id || typeof event.id !== "string" || typeof event.type !== "string" || !Number.isSafeInteger(event.created) || event.created < 0) {
      return NextResponse.json({ error: "Invalid event" }, { status: 400, headers: noStore });
    }

    assertStripeEventMode(event.livemode);

    infrastructureStage = "initialize_database";
    const db = dbAdmin();
    infrastructureStage = "claim_event";
    const { data: claim, error: claimError } = await db.rpc("claim_stripe_webhook_event", {
      p_stripe_event_id: event.id,
      p_event_type: event.type,
    });
    if (claimError) {
      console.error("Stripe webhook claim error:", safeStripeErrorMetadata(claimError));
      return NextResponse.json({ error: "Webhook event could not be claimed" }, { status: 500, headers: noStore });
    }
    if (!claim?.claimed) {
      if (claim?.duplicate) {
        return NextResponse.json({ received: true, duplicate: true }, { headers: noStore });
      }
      if (claim?.inProgress) {
        return NextResponse.json({ error: "Webhook event is already being processed" }, { status: 409, headers: noStore });
      }
      return NextResponse.json({ error: claim?.errorMessage || "Webhook event could not be claimed" }, { status: 500, headers: noStore });
    }
    const processingToken = typeof claim.processingToken === "string" ? claim.processingToken : null;
    if (!processingToken) {
      return NextResponse.json({ error: "Webhook processing token is missing" }, { status: 500, headers: noStore });
    }
    const eventObject = event.data?.object ?? {};
    infrastructureStage = "save_initial_event_state";
    await saveWebhookState(db, event.id, processingToken, {
      livemode: event.livemode,
      api_version: event.api_version ?? null,
      payment_type: metadataString(eventObject, "payment_type"),
      payment_order_id: metadataString(eventObject, "payment_order_id"),
    });

    infrastructureStage = "dispatch_event";
    let processingStage = "dispatch";
    try {
      const object = event.data?.object ?? {};
      const checkoutTypes = [
        "checkout.session.completed", "checkout.session.async_payment_succeeded",
        "checkout.session.expired", "checkout.session.async_payment_failed",
      ];
      const incidentTypes = [
        "charge.refunded", "refund.created", "refund.updated", "refund.failed",
        "charge.dispute.created", "charge.dispute.updated", "charge.dispute.closed",
        "charge.dispute.funds_withdrawn", "charge.dispute.funds_reinstated",
      ];

      if (checkoutTypes.includes(event.type)) {
        const paymentType = metadataString(object, "payment_type");
        if (paymentType !== "coin_purchase") {
          await saveWebhookState(db, event.id, processingToken, {
            processing_status: "ignored", processed_at: new Date().toISOString(), error_message: null, ignored_reason_code: "non_coin_checkout", payment_type: paymentType, payment_order_id: metadataString(object, "payment_order_id"),
          });
          return NextResponse.json({ received: true, ignored: true }, { headers: noStore });
        }

        const paymentOrderId = metadataString(object, "payment_order_id");
        if (!paymentOrderId) throw new Error("Coin purchase order ID is missing");
        if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
          const sessionId = typeof object.id === "string" ? object.id : "";
          const sessionGeneration = metadataString(object, "coin_purchase_generation");
          if (sessionGeneration === null) throw new Error("Checkout Session purchase generation is missing");
          const parsedGeneration = Number(sessionGeneration);
          const { data: generationOrder, error: generationOrderError } = await db.from("payment_orders")
            .select("coin_purchase_generation,payer_user_id,coin_amount").eq("id", paymentOrderId).eq("payment_type", "coin_purchase").maybeSingle();
          if (generationOrderError || !generationOrder || !Number.isSafeInteger(parsedGeneration)
            || generationOrder.coin_purchase_generation !== parsedGeneration
            || metadataString(object, "payer_user_id") !== generationOrder.payer_user_id
            || metadataString(object, "coin_amount") !== String(generationOrder.coin_amount)) {
            throw new Error("Checkout Session purchase generation does not match the order");
          }
          const paymentIntent = stripeId(object.payment_intent);
          const paymentStatus = object.payment_status;
          if (!sessionId) throw new Error("Checkout Session ID is missing");
          if (paymentStatus !== "paid") {
            if (event.type === "checkout.session.completed" && paymentStatus === "unpaid") {
              await saveWebhookState(db, event.id, processingToken, {
                processing_status: "processed", processed_at: new Date().toISOString(), error_message: null,
              });
              return NextResponse.json({ received: true, pending: true }, { headers: noStore });
            }
            throw new Error("Checkout Session is not marked paid");
          }
          if (!paymentIntent) throw new Error("Payment Intent ID is missing for a paid Checkout Session");
          const { error: sessionError } = await db.from("payment_orders")
            .update({ stripe_checkout_session_id: sessionId, updated_at: new Date().toISOString() })
            .eq("id", paymentOrderId).eq("payment_type", "coin_purchase").eq("status", "pending")
            .is("stripe_checkout_session_id", null);
          if (sessionError) throw new Error("Checkout Session ID recovery failed");
          const amountTotal = positiveInteger(object.amount_total);
          const currency = typeof object.currency === "string" ? object.currency : "";
          if (!amountTotal || currency.toLowerCase() !== "jpy") throw new Error("Invalid paid amount or currency");
          const { data, error } = await db.rpc("complete_stripe_coin_purchase", {
            p_order_id: paymentOrderId, p_checkout_session_id: sessionId,
            p_payment_intent_id: paymentIntent, p_paid_amount: amountTotal, p_currency: currency,
          });
          if (error || !data?.success) throw new Error(data?.errorMessage || error?.message || "Coin purchase fulfillment failed");
        } else {
          const sessionId = typeof object.id === "string" ? object.id : "";
          if (!sessionId) throw new Error("Unpaid Checkout Session ID is missing");
          const { data: orderIdentity, error: identityError } = await db.from("payment_orders")
            .select("id,stripe_checkout_session_id")
            .eq("id", paymentOrderId).eq("payment_type", "coin_purchase").maybeSingle();
          if (identityError) throw new Error("Could not verify unpaid Checkout Session identity");
          if (!orderIdentity || (orderIdentity.stripe_checkout_session_id && orderIdentity.stripe_checkout_session_id !== sessionId)) {
            throw new Error("Unpaid Checkout Session does not match the stored order Session");
          }
          if (!orderIdentity.stripe_checkout_session_id) {
            const { data: attached, error: attachError } = await db.from("payment_orders")
              .update({ stripe_checkout_session_id: sessionId, updated_at: new Date().toISOString() })
              .eq("id", paymentOrderId).eq("payment_type", "coin_purchase").eq("status", "pending")
              .is("stripe_checkout_session_id", null).select("id").maybeSingle();
            if (attachError) throw new Error("Could not attach unpaid Checkout Session identity");
            if (!attached) throw new Error("Unpaid Checkout Session identity changed concurrently");
          }
          const nextStatus = event.type === "checkout.session.expired" ? "cancelled" : "failed";
          const { data: updated, error } = await db.from("payment_orders").update({ status: nextStatus, updated_at: new Date().toISOString() })
            .eq("id", paymentOrderId).eq("payment_type", "coin_purchase").eq("status", "pending")
            .eq("stripe_checkout_session_id", sessionId).select("id").maybeSingle();
          if (error) throw new Error("Failed to update unpaid coin order");
          if (!updated) throw new Error("Unpaid Checkout Session order state changed concurrently");
        }
      } else if (incidentTypes.includes(event.type)) {
        processingStage = "process_refund_or_dispute";
        const recorded = await processRefundOrDispute(db, event, processingToken, object);
        if (!recorded) {
          await saveWebhookState(db, event.id, processingToken, {
            processing_status: "failed",
            error_message: "Refund/dispute event could not be linked to a coin purchase order; manual reconciliation required.",
            ignored_reason_code: "coin_order_not_found_or_unlinked",
          });
          return NextResponse.json({ error: "Refund/dispute event requires manual reconciliation" }, { status: 500, headers: noStore });
        }
        processingStage = "save_processed_state";
        await saveWebhookState(db, event.id, processingToken, {
          processing_status: "processed",
          processed_at: new Date().toISOString(), error_message: null,
          ignored_reason_code: null,
        });
        await notifyAdminActionRequired(
          db,
          `admin:stripe-incident:${event.id}`,
          `【MMatch 決済要確認】Stripeで返金・異議申立て関連イベントを受信しました (${event.type})。管理画面の決済事故一覧で確認してください。`,
        );
        return NextResponse.json({ received: true, incidentRecorded: true }, { headers: noStore });
      } else {
        await saveWebhookState(db, event.id, processingToken, {
          processing_status: "ignored", processed_at: new Date().toISOString(), error_message: null, ignored_reason_code: "unsupported_event_type",
        });
        return NextResponse.json({ received: true, ignored: true }, { headers: noStore });
      }

      await saveWebhookState(db, event.id, processingToken, {
        processing_status: "processed", processed_at: new Date().toISOString(), error_message: null,
      });
      return NextResponse.json({ received: true }, { headers: noStore });
    } catch (error) {
      const message = `stage=${processingStage} ${safeStripeErrorSummary(error)}`;
      let fallbackOrderId: string | null = null;
      if (event.type === "charge.refunded" || event.type.startsWith("refund.") || event.type.startsWith("charge.dispute.")
        || ((event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded")
          && event.data?.object?.payment_status === "paid")) {
        try {
          fallbackOrderId = await activateWebhookReconciliationHold(db, event, event.data?.object ?? {}, message);
        } catch (holdError) {
          console.error("Stripe financial hold fallback failed:", safeStripeErrorMetadata(holdError));
        }
      }
      try {
        await saveWebhookState(db, event.id, processingToken, {
          processing_status: "failed", error_message: message.slice(0, 500),
        });
      } catch (stateError) {
        console.error("Stripe webhook failure state could not be saved:", safeStripeErrorMetadata(stateError));
      }
      console.error("Stripe webhook processing failed:", safeStripeErrorMetadata(error));
      await notifyAdminActionRequired(
        db,
        `admin:stripe-webhook-failed:${event.id}`,
        `【MMatch 決済処理エラー】Stripe Webhookの処理に失敗しました (${event.type}, stage=${processingStage})。決済事故・Webhook管理画面で確認してください。`,
      );
      return NextResponse.json({ error: "Webhook processing failed" }, { status: 500, headers: noStore });
    }
  } catch (error) {
    console.error("Stripe webhook infrastructure error:", { stage: infrastructureStage, ...safeStripeErrorMetadata(error) });
    return NextResponse.json({ error: "Webhook infrastructure failure" }, { status: 500, headers: noStore });
  }
}
