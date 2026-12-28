
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { verifyLineBearerToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import {
  StripeRequestError,
  assertStripeEventMode,
  getAppBaseUrl,
  isStripeConfigurationReady,
  stripeGet,
  stripeRequest,
} from "@/lib/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SESSION_RECOVERY_AGE_MS = 20 * 60 * 60 * 1000;
const TERMS_VERSION = "coin-purchase-2026-11-23-v1";
const noStore = { "Cache-Control": "no-store, no-cache, must-revalidate" };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeDiagnostic(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/[\r\n\t]+/g, " ").replace(/\b(?:pi|ch|evt|re|cs|cus|acct)_[A-Za-z0-9]+\b/g, "[redacted]").replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "[redacted]").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]").replace(/\+?\d[\d\s().-]{7,}\d/g, "[redacted-phone]").slice(0,240) || undefined;
}
function purchaseErrorMetadata(error: unknown): Record<string, string | number> {
  const current = typeof error === "object" && error !== null ? error as Record<string, unknown> : {};
  const cause = typeof current.cause === "object" && current.cause !== null ? current.cause as Record<string, unknown> : {};
  const result: Record<string, string | number> = { name: error instanceof Error ? error.name.replace(/[^A-Za-z0-9_.-]/g, "").slice(0,80) || "Error" : "UnknownError" };
  for (const key of ["status","type","code","param","requestId"] as const) { const value=current[key]??cause[key]; if(typeof value==="number"&&key==="status") result[key]=value; else if(typeof value==="string"){const safe=safeDiagnostic(value);if(safe)result[key]=safe;} }
  const message=safeDiagnostic(current.message)??safeDiagnostic(cause.message), details=safeDiagnostic(current.details)??safeDiagnostic(cause.details), hint=safeDiagnostic(current.hint)??safeDiagnostic(cause.hint);
  if(message)result.message=message;if(details)result.details=details;if(hint)result.hint=hint;return result;
}
function diagnosticFingerprint(value: string | null): string | null { return value ? createHash("sha256").update(value,"utf8").digest("hex").slice(0,16) : null; }

type CheckoutSession = Record<string, unknown> & {
  id?: string;
  url?: string | null;
  livemode?: boolean;
  status?: string;
};

type PurchaseOrder = {
  id: string;
  status: string;
  coin_amount: number;
  coin_rate_yen: number;
  amount_jpy: number;
  coin_purchase_generation: number;
  stripe_checkout_session_id: string | null;
  stripe_checkout_url: string | null;
  stripe_checkout_attempt_state?: string | null;
  created_at: string;
};

function stripeReady() {
  return isStripeConfigurationReady();
}

function supabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error("Supabaseの設定がありません。");
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

async function getUser(request: NextRequest) {
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer\s+(.+)$/i)?.[1];

  if (!token) return null;

  const verified = await verifyLineBearerToken(token);
  if (!verified) return null;

  const { data, error } = await supabaseAdmin()
    .from("users")
    .select("id,user_type,account_status")
    .eq("line_user_id", verified.userId)
    .maybeSingle();

  if (error || !data || data.account_status !== "active") {
    return null;
  }

  return {
    ...data,
    lineUserId: verified.userId,
  };
}

async function expireCheckoutSession(
  sessionId: string,
): Promise<boolean> {
  try {
    const result = await stripeRequest<CheckoutSession>(
      `checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
      new URLSearchParams(),
    );

    return result.status === "expired";
  } catch (error) {
    if (error instanceof StripeRequestError) {
      console.error("Stripe Checkout Session expiration failed:", {
        status: error.status,
        type: error.type ?? null,
        code: error.code ?? null,
        param: error.param ?? null,
        requestId: error.requestId ?? null,
      });
    } else {
      console.error("Stripe Checkout Session expiration failed:", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }

    return false;
  }
}

async function isPurchaseGenerationActive(
  db: ReturnType<typeof supabaseAdmin>,
  generation: number,
): Promise<boolean> {
  const { data, error } = await db.rpc(
    "coin_purchase_generation_is_active",
    { p_generation: generation },
  );

  if (error) {
    throw new Error("購入機能の有効状態を再確認できませんでした。", { cause: error });
  }

  return data === true;
}

async function getPurchaseSettings() {
  const db = supabaseAdmin();

  const [
    { data: flags, error: flagsError },
    { data: rate, error: rateError },
  ] = await Promise.all([
    db.from("payment_feature_settings")
      .select(
        "coin_purchase_enabled,coin_purchase_generation,monthly_coin_purchase_limit_jpy",
      )
      .eq("id", 1)
      .maybeSingle(),

    db.from("coin_rate_settings")
      .select("coin_purchase_yen_per_coin")
      .eq("id", 1)
      .maybeSingle(),
  ]);

  if (flagsError || rateError || !flags || !rate) {
    throw new Error("購入設定を取得できません。", { cause: flagsError ?? rateError });
  }

  const yenPerCoin = Number(rate.coin_purchase_yen_per_coin);

  if (
    !Number.isSafeInteger(yenPerCoin) ||
    yenPerCoin < 1 ||
    yenPerCoin > 100000
  ) {
    throw new Error("購入レートの設定が正しくありません。");
  }

  const monthlyLimitYen = Number(
    flags.monthly_coin_purchase_limit_jpy,
  );

  if (
    !Number.isSafeInteger(monthlyLimitYen) ||
    monthlyLimitYen < 1 ||
    monthlyLimitYen > 10000000
  ) {
    throw new Error("月間購入上限の設定が正しくありません。");
  }

  return {
    enabled: flags.coin_purchase_enabled === true,
    yenPerCoin,
    generation: Number(flags.coin_purchase_generation ?? 0),
    monthlyLimitYen,
  };
}

export async function GET(request: NextRequest) {
  try {
    const user = await getUser(request);

    if (!user) {
      return NextResponse.json(
        { error: "認証が必要です。" },
        { status: 401, headers: noStore },
      );
    }

    const settings = await getPurchaseSettings();
    const db = supabaseAdmin();

    const { data: hold, error: holdError } = await db
      .from("stripe_account_financial_holds")
      .select("user_id")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .maybeSingle();

    if (holdError) {
      throw new Error("アカウントの決済確認状態を取得できません。");
    }

    const now = new Date();

    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
    }).formatToParts(now);

    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;

    if (!year || !month) {
      throw new Error("月間購入期間を判定できません。");
    }

    const monthStart = new Date(
      `${year}-${month}-01T00:00:00+09:00`,
    ).toISOString();

    const nextYear =
      Number(month) === 12 ? Number(year) + 1 : Number(year);

    const nextMonth =
      Number(month) === 12
        ? "01"
        : String(Number(month) + 1).padStart(2, "0");

    const monthEnd = new Date(
      `${nextYear}-${nextMonth}-01T00:00:00+09:00`,
    ).toISOString();

    const [
      { data: monthlyOrders, error: monthlyError },
      { data: pendingOrder, error: pendingError },
    ] = await Promise.all([
      db.from("payment_orders")
        .select("amount_jpy")
        .eq("payer_user_id", user.id)
        .eq("payment_type", "coin_purchase")
        .in("status", [
          "pending",
          "paid",
          "paid_review",
          "partially_refunded",
          "refunded",
        ])
        .gte("created_at", monthStart)
        .lt("created_at", monthEnd),

      db.from("payment_orders")
        .select("id")
        .eq("payer_user_id", user.id)
        .eq("payment_type", "coin_purchase")
        .eq("status", "pending")
        .or("stripe_checkout_attempt_state.is.null,stripe_checkout_attempt_state.neq.legacy_unknown")
        .limit(1)
        .maybeSingle(),
    ]);

    if (monthlyError || pendingError) {
      throw new Error("今月の購入額を確認できません。");
    }

    const monthlyPurchasedYen = (monthlyOrders ?? []).reduce(
      (sum, row) => sum + Number(row.amount_jpy || 0),
      0,
    );

    return NextResponse.json(
      {
        enabled: settings.enabled && stripeReady() && !hold,
        disabledReason: hold
          ? "financial_hold"
          : !settings.enabled
            ? "feature_disabled"
            : !stripeReady()
              ? "stripe_not_configured"
              : null,
        yenPerCoin: settings.yenPerCoin,
        monthlyPurchaseLimitYen: settings.monthlyLimitYen,
        monthlyPurchasedYen,
        monthlyRemainingYen: Math.max(
          0,
          settings.monthlyLimitYen - monthlyPurchasedYen,
        ),
        hasPendingOrder: Boolean(pendingOrder),
        termsVersion: TERMS_VERSION,
      },
      { headers: noStore },
    );
  } catch (error) {
    console.error(
      "Stripe purchase config error:",
      error instanceof Error ? error.name : "UnknownError",
    );

    return NextResponse.json(
      { error: "購入設定を取得できませんでした。" },
      { status: 500, headers: noStore },
    );
  }
}

export async function POST(request: NextRequest) {
  let processingStage = "authenticate";
  let diagnosticOrderRef: string | null = null;
  try {
    const user = await getUser(request);

    if (!user) {
      return NextResponse.json(
        { error: "認証が必要です。" },
        { status: 401, headers: noStore },
      );
    }

    const restriction = await enforceUserRestriction(user.id, "full");
    if (restriction) return restriction;

    processingStage = "load_purchase_settings";
    const settings = await getPurchaseSettings();

    if (!settings.enabled || !stripeReady()) {
      return NextResponse.json(
        { error: "コイン購入は現在利用できません。" },
        { status: 403, headers: noStore },
      );
    }

    processingStage = "check_financial_hold";
    const db = supabaseAdmin();

    const {
      data: financialHold,
      error: financialHoldError,
    } = await db.from("stripe_account_financial_holds")
      .select("user_id")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .maybeSingle();

    if (financialHoldError) {
      throw new Error("アカウントの決済確認状態を取得できません。", { cause: financialHoldError });
    }

    if (financialHold) {
      return NextResponse.json(
        {
          error: "決済内容の確認中のため、コイン購入と利用を一時停止しています。運営へお問い合わせください。",
        },
        { status: 403, headers: noStore },
      );
    }

    processingStage = "validate_purchase_request";
    const body = await request.json().catch(() => null) as
      | Record<string, unknown>
      | null;

    if (!body || Array.isArray(body)) {
      return NextResponse.json(
        { error: "購入内容が正しくありません。" },
        { status: 400, headers: noStore },
      );
    }

    const coins = body.coins;
    const requestKey = body.requestKey;
    const expectedYenPerCoin = body.expectedYenPerCoin;

    if (
      !Number.isSafeInteger(expectedYenPerCoin) ||
      (expectedYenPerCoin as number) < 1
    ) {
      return NextResponse.json(
        {
          error: "購入レートを確認できません。画面を再読み込みしてください。",
        },
        { status: 400, headers: noStore },
      );
    }

    if (
      !Number.isSafeInteger(coins) ||
      (coins as number) < 5 ||
      !Number.isSafeInteger((coins as number) * settings.yenPerCoin)
    ) {
      return NextResponse.json(
        { error: "最低購入数は5コインです。購入コイン数を正しく入力してください。" },
        { status: 400, headers: noStore },
      );
    }

    const requestedAmountJpy =
      (coins as number) * settings.yenPerCoin;

    if (
      requestedAmountJpy < 50
    ) {
      return NextResponse.json(
        {
          error: "Stripe決済の最低購入金額は50円です。",
        },
        { status: 400, headers: noStore },
      );
    }

    if (
      typeof requestKey !== "string" ||
      !UUID_PATTERN.test(requestKey)
    ) {
      return NextResponse.json(
        {
          error: "購入リクエストIDが正しくありません。画面を再読み込みしてください。",
        },
        { status: 400, headers: noStore },
      );
    }

    if (
      body.termsAccepted !== true ||
      body.termsVersion !== TERMS_VERSION
    ) {
      return NextResponse.json(
        {
          error: "最新のコイン購入条件を確認して同意してください。",
        },
        { status: 400, headers: noStore },
      );
    }

    processingStage = "load_or_create_order";
    const orderColumns =
      "id,status,coin_amount,coin_rate_yen,amount_jpy,coin_purchase_generation,stripe_checkout_session_id,stripe_checkout_url,stripe_checkout_attempt_state,created_at";

    let order: PurchaseOrder | null = null;
    let reusedPendingOrder = false;

    const {
      data: pending,
      error: pendingError,
    } = await db.from("payment_orders")
      .select(orderColumns)
      .eq("payer_user_id", user.id)
      .eq("payment_type", "coin_purchase")
      .eq("status", "pending")
      .or("stripe_checkout_attempt_state.is.null,stripe_checkout_attempt_state.neq.legacy_unknown")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (pendingError) {
      throw new Error("未完了の購入注文を確認できませんでした。", { cause: pendingError });
    }

    if (pending) {
      order = pending as PurchaseOrder;
      diagnosticOrderRef = order.id;
      reusedPendingOrder = true;

      if (order.coin_purchase_generation !== settings.generation) {
        if (!order.stripe_checkout_session_id) {
          return NextResponse.json(
            {
              error: "購入設定が切り替わった前の注文が残っています。二重決済防止のため運営によるSession照合が必要です。",
            },
            { status: 409, headers: noStore },
          );
        }

        const oldSession = await stripeGet<CheckoutSession>(
          `checkout/sessions/${encodeURIComponent(order.stripe_checkout_session_id)}`,
        );

        assertStripeEventMode(oldSession.livemode);

        if (oldSession.status === "complete") {
          return NextResponse.json(
            {
              error: "切替前の決済が完了しています。決済結果の確認をお待ちください。",
            },
            { status: 409, headers: noStore },
          );
        }

        if (oldSession.status === "open") {
          const expiredOld = await expireCheckoutSession(
            order.stripe_checkout_session_id,
          );

          if (!expiredOld) {
            return NextResponse.json(
              {
                error: "切替前のCheckout Sessionを失効できませんでした。運営へお問い合わせください。",
              },
              { status: 409, headers: noStore },
            );
          }
        } else if (oldSession.status !== "expired") {
          return NextResponse.json(
            {
              error: "切替前の決済状態を確認できませんでした。運営へお問い合わせください。",
            },
            { status: 409, headers: noStore },
          );
        }

        const {
          data: cancelledOld,
          error: cancelOldError,
        } = await db.from("payment_orders")
          .update({
            status: "cancelled",
            updated_at: new Date().toISOString(),
          })
          .eq("id", order.id)
          .eq("status", "pending")
          .eq(
            "stripe_checkout_session_id",
            order.stripe_checkout_session_id,
          )
          .select("id")
          .maybeSingle();

        if (cancelOldError || !cancelledOld) {
          return NextResponse.json(
            {
              error: "切替前の注文状態が変化しました。画面を再読み込みしてください。",
            },
            { status: 409, headers: noStore },
          );
        }

        order = null;
        reusedPendingOrder = false;
      }

      if (order?.stripe_checkout_session_id) {
        const session = await stripeGet<CheckoutSession>(
          `checkout/sessions/${encodeURIComponent(order.stripe_checkout_session_id)}`,
        );

        if (
          session.status === "open" &&
          typeof session.url === "string" &&
          session.url.startsWith("https://checkout.stripe.com/")
        ) {
          assertStripeEventMode(session.livemode);

          if (
            !await isPurchaseGenerationActive(
              supabaseAdmin(),
              settings.generation,
            )
          ) {
            const expired = await expireCheckoutSession(
              order.stripe_checkout_session_id,
            );

            if (expired) {
              await supabaseAdmin()
                .from("payment_orders")
                .update({
                  status: "cancelled",
                  updated_at: new Date().toISOString(),
                })
                .eq("id", order.id)
                .eq("status", "pending")
                .eq(
                  "stripe_checkout_session_id",
                  order.stripe_checkout_session_id,
                );
            }

            return NextResponse.json(
              { error: "コイン購入は現在利用できません。" },
              { status: 403, headers: noStore },
            );
          }

          return NextResponse.json(
            {
              url: session.url,
              orderId: order.id,
              resumed: true,
              coins: order.coin_amount,
              amountJpy: order.amount_jpy,
              coinRateYen: order.coin_rate_yen,
            },
            { headers: noStore },
          );
        }

        if (session.status === "complete") {
          return NextResponse.json(
            {
              error: "この決済は完了または確認処理中です。残高への反映をお待ちください。",
            },
            { status: 409, headers: noStore },
          );
        }

        if (session.status !== "expired") {
          return NextResponse.json(
            {
              error: "既存の決済状態を確認できませんでした。時間をおいて再試行してください。",
            },
            { status: 409, headers: noStore },
          );
        }

        const {
          data: expired,
          error: expireError,
        } = await db.from("payment_orders")
          .update({
            status: "cancelled",
            updated_at: new Date().toISOString(),
          })
          .eq("id", order.id)
          .eq("status", "pending")
          .select("id")
          .maybeSingle();

        if (expireError) {
          throw new Error("期限切れ注文を更新できませんでした。");
        }

        if (!expired) {
          return NextResponse.json(
            {
              error: "決済状態が更新されました。画面を再読み込みしてください。",
            },
            { status: 409, headers: noStore },
          );
        }

        order = null;
      }
    }

    if (!order) {
      const {
        data: sameRequest,
        error: requestError,
      } = await db.from("payment_orders")
        .select(orderColumns)
        .eq("payer_user_id", user.id)
        .eq("request_key", requestKey)
        .eq("payment_type", "coin_purchase")
        .maybeSingle();

      if (requestError) {
        throw new Error("購入リクエストを確認できませんでした。");
      }

      if (sameRequest && sameRequest.status !== "pending") {
        return NextResponse.json(
          {
            error: "この購入リクエストは既に終了しています。もう一度画面を開いてください。",
          },
          { status: 409, headers: noStore },
        );
      }

      if (sameRequest?.stripe_checkout_attempt_state === "legacy_unknown") {
        return NextResponse.json(
          {
            error: "以前の購入注文がStripe照合待ちです。安全確認が完了するまで、この注文から決済を再開できません。",
          },
          { status: 409, headers: noStore },
        );
      }

      if (sameRequest) {
        order = sameRequest as PurchaseOrder;
      } else {
        if (expectedYenPerCoin !== settings.yenPerCoin) {
          return NextResponse.json(
            {
              error: "購入レートが更新されました。画面を再読み込みして金額を確認してください。",
            },
            { status: 409, headers: noStore },
          );
        }

        const {
          data: createdResult,
          error: createError,
        } = await db.rpc(
          "create_coin_purchase_order_with_monthly_cap",
          {
            p_user_id: user.id,
            p_amount_jpy: requestedAmountJpy,
            p_coin_amount: coins as number,
            p_coin_rate_yen: settings.yenPerCoin,
            p_generation: settings.generation,
            p_request_key: requestKey,
            p_description: `MMatchコイン ${coins}コイン購入`,
            p_metadata: {
              terms_version: TERMS_VERSION,
              terms_accepted: true,
              terms_accepted_at: new Date().toISOString(),
              payer_line_user_id: user.lineUserId,
            },
          },
        );

        if (createError || !createdResult) {
          throw new Error(
            "月間購入上限を含む注文作成に失敗しました。",
            { cause: createError },
          );
        }

        const result = createdResult as {
          success?: boolean;
          errorCode?: string;
          order?: PurchaseOrder;
          reused?: boolean;
          monthlyLimitYen?: number;
          monthlyPurchasedYen?: number;
          monthlyRemainingYen?: number;
        };

        if (result.errorCode === "monthly_limit_exceeded") {
          return NextResponse.json(
            {
              error: `今月の購入上限（${Number(result.monthlyLimitYen ?? settings.monthlyLimitYen).toLocaleString("ja-JP")}円）を超えています。今月の購入額：${Number(result.monthlyPurchasedYen ?? 0).toLocaleString("ja-JP")}円、残額：${Number(result.monthlyRemainingYen ?? 0).toLocaleString("ja-JP")}円。`,
            },
            { status: 400, headers: noStore },
          );
        }

        if (!result.success || !result.order) {
          const messages: Record<string, string> = {
            inactive_user: "有効なアカウントでのみ購入できます。",
            purchase_disabled: "コイン購入は現在利用できません。",
            generation_changed: "購入設定が更新されました。画面を再読み込みしてください。",
            rate_changed: "購入レートが更新されました。画面を再読み込みしてください。",
            request_key_conflict: "この購入リクエストは既に終了しています。画面を再読み込みしてください。",
          };

          return NextResponse.json(
            {
              error:
                messages[String(result.errorCode)] ||
                "購入注文を作成できませんでした。",
            },
            { status: 409, headers: noStore },
          );
        }

        order = result.order;
        diagnosticOrderRef = order.id;
        reusedPendingOrder = result.reused === true;
      }
    }

    if (!order) {
      throw new Error("購入注文を確定できませんでした。");
    }

    if (order.coin_purchase_generation !== settings.generation) {
      return NextResponse.json(
        {
          error: "購入設定が切り替わった前の注文が残っています。運営によるSession照合が必要です。",
        },
        { status: 409, headers: noStore },
      );
    }

    if (order.status !== "pending") {
      return NextResponse.json(
        {
          error: "この購入注文は決済可能な状態ではありません。画面を再読み込みしてください。",
        },
        { status: 409, headers: noStore },
      );
    }

    processingStage = "reserve_checkout_attempt";
    diagnosticOrderRef = order.id;
    const baseUrl = getAppBaseUrl();
    const params = new URLSearchParams();

    params.set("mode", "payment");
    params.set("line_items[0][price_data][currency]", "jpy");
    params.set(
      "line_items[0][price_data][unit_amount]",
      String(order.amount_jpy),
    );
    params.set(
      "line_items[0][price_data][product_data][name]",
      "MMatch コイン購入",
    );
    params.set(
      "line_items[0][price_data][product_data][description]",
      `${order.coin_amount}コイン`,
    );
    params.set("line_items[0][quantity]", "1");
    params.set("client_reference_id", order.id);
    params.set(
      "success_url",
      `${baseUrl}/coins/purchase/complete?session_id={CHECKOUT_SESSION_ID}`,
    );
    params.set(
      "cancel_url",
      `${baseUrl}/coins/purchase?cancelled=1`,
    );

    params.set("metadata[payment_type]", "coin_purchase");
    params.set("metadata[payment_order_id]", order.id);
    params.set("metadata[payer_user_id]", user.id);
    params.set(
      "metadata[coin_amount]",
      String(order.coin_amount),
    );
    params.set("metadata[terms_version]", TERMS_VERSION);
    params.set(
      "metadata[coin_purchase_generation]",
      String(order.coin_purchase_generation),
    );

    params.set(
      "payment_intent_data[metadata][payment_type]",
      "coin_purchase",
    );
    params.set(
      "payment_intent_data[metadata][payment_order_id]",
      order.id,
    );
    params.set(
      "payment_intent_data[metadata][payer_user_id]",
      user.id,
    );
    params.set(
      "payment_intent_data[metadata][coin_amount]",
      String(order.coin_amount),
    );
    params.set(
      "payment_intent_data[metadata][coin_purchase_generation]",
      String(order.coin_purchase_generation),
    );

    // 購入機能が停止していた場合は403で停止する。
    // Session ID未保存の注文はキャンセルしない。
    if (
      !await isPurchaseGenerationActive(
        db,
        settings.generation,
      )
    ) {
      return NextResponse.json(
        { error: "コイン購入は現在利用できません。" },
        { status: 403, headers: noStore },
      );
    }

    // Stripeへ送る内容を固定し、SHA-256 fingerprintを作成する。
    const requestFingerprint = createHash("sha256")
      .update(params.toString(), "utf8")
      .digest("hex");

    // Stripe送信前にDBで試行キーと初回試行時刻を確保する。
    const {
      data: attempt,
      error: attemptError,
    } = await db.rpc(
      "reserve_coin_purchase_checkout_attempt",
      {
        p_order_id: order.id,
        p_generation: settings.generation,
        p_request_fingerprint: requestFingerprint,
      },
    );

    if (
      attemptError ||
      !attempt?.success ||
      typeof attempt.idempotencyKey !== "string"
    ) {
      if (attemptError) {
        console.error("Stripe checkout attempt reservation failed:", {
          stage: processingStage,
          orderRef: diagnosticFingerprint(order.id),
          ...purchaseErrorMetadata(attemptError),
        });
      }
      const errorCode = attempt?.errorCode;

      const message =
        errorCode === "legacy_reconciliation_required"
          ? "以前の購入注文が残っています。二重決済防止のため、運営によるStripe Session照合が必要です。"
          : errorCode === "request_fingerprint_mismatch"
            ? "前回と異なる決済要求が検出されました。二重決済防止のため、運営によるSession照合が必要です。"
            : errorCode === "purchase_disabled"
              ? "コイン購入は現在利用できません。"
              : "決済試行の安全な確保に失敗しました。時間をおいて再試行してください。";

      return NextResponse.json(
        { error: message },
        {
          status: errorCode === "purchase_disabled" ? 403 : 409,
          headers: noStore,
        },
      );
    }

    // 初回試行時刻が取得できない場合はStripeへ送信しない。
    const attemptCreatedAt =
      typeof attempt.attemptCreatedAt === "string"
        ? Date.parse(attempt.attemptCreatedAt)
        : Number.NaN;

    const attemptAgeMs = Date.now() - attemptCreatedAt;

    if (
      !Number.isFinite(attemptCreatedAt) ||
      attemptAgeMs < 0 ||
      attemptAgeMs >= MAX_SESSION_RECOVERY_AGE_MS
    ) {
      return NextResponse.json(
        {
          error: "決済試行から20時間以上経過した、または試行時刻を確認できない注文があります。二重決済防止のため自動再開を停止しました。管理者へお問い合わせください。",
        },
        { status: 409, headers: noStore },
      );
    }

    // 同じ注文・同じ内容の再試行は、DBに保存した同じキーを使用する。
    processingStage = "create_stripe_checkout_session";
    const session = await stripeRequest<CheckoutSession>(
      "checkout/sessions",
      params,
      attempt.idempotencyKey,
    );

    if (
      typeof session.id !== "string" ||
      typeof session.url !== "string" ||
      !session.url.startsWith("https://checkout.stripe.com/")
    ) {
      throw new Error(
        "Stripeから有効なCheckout Sessionが返されませんでした。",
      );
    }

    assertStripeEventMode(session.livemode);

    processingStage = "attach_checkout_session";
    const {
      data: attached,
      error: attachError,
    } = await db.rpc(
      "attach_coin_purchase_checkout_session",
      {
        p_order_id: order.id,
        p_session_id: session.id,
        p_session_url: session.url,
        p_generation: settings.generation,
      },
    );

    if (attachError || !attached?.success) {
      // Sessionの保存に失敗しても、注文を安易にキャンセルしない。
      // Stripe側のSessionを照合できるまで注文を保護する。
      console.error("Checkout Session attachment failed:", {
        stage: processingStage, orderRef: diagnosticFingerprint(order.id),
        ...purchaseErrorMetadata(attachError ?? new Error("Session attachment RPC returned unsuccessful result")),
      });

      return NextResponse.json(
        {
          error: "Checkout Sessionを注文に保存できませんでした。二重決済防止のため購入を停止しました。運営へお問い合わせください。",
        },
        { status: 409, headers: noStore },
      );
    }

    if (attached.active !== true) {
      const expired = await expireCheckoutSession(session.id);

      if (expired) {
        await db.from("payment_orders")
          .update({
            status: "cancelled",
            updated_at: new Date().toISOString(),
          })
          .eq("id", order.id)
          .eq("status", "pending")
          .eq("stripe_checkout_session_id", session.id);
      }

      return NextResponse.json(
        { error: "コイン購入は現在利用できません。" },
        { status: 403, headers: noStore },
      );
    }

    return NextResponse.json(
      {
        url: session.url,
        orderId: order.id,
        resumed: reusedPendingOrder,
        ...(reusedPendingOrder
          ? {
              coins: order.coin_amount,
              amountJpy: order.amount_jpy,
              coinRateYen: order.coin_rate_yen,
            }
          : {}),
      },
      { headers: noStore },
    );
  } catch (error) {
    console.error("Stripe coin purchase error:", { stage: processingStage, orderRef: diagnosticFingerprint(diagnosticOrderRef), ...purchaseErrorMetadata(error) });

    return NextResponse.json(
      {
        error: "コイン購入を開始できませんでした。時間をおいて再試行してください。",
      },
      { status: 500, headers: noStore },
    );
  }
}
