
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

function dbAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error("Supabase configuration missing");
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function GET(request: NextRequest) {
  try {
    const accessToken = request.headers
      .get("authorization")
      ?.match(/^Bearer\s+(.+)$/i)?.[1];

    if (!accessToken || accessToken.length > 4096) {
      return NextResponse.json(
        { error: "LINE認証が必要です。LINEアプリから開き直してください。" },
        { status: 401, headers: noStore }
      );
    }

    const channelId = process.env.LINE_LOGIN_CHANNEL_ID;

    if (!channelId) {
      throw new Error("LINE_LOGIN_CHANNEL_ID is missing");
    }

    // LINE側でアクセストークンの有効性を検証
    const verifyUrl = new URL(
      "https://api.line.me/oauth2/v2.1/verify"
    );
    verifyUrl.searchParams.set("access_token", accessToken);

    const verifyResponse = await fetch(verifyUrl.toString(), {
      method: "GET",
      cache: "no-store",
    });

    if (!verifyResponse.ok) {
      return NextResponse.json(
        { error: "LINE認証の有効期限が切れています。LINEアプリから購入完了画面を開き直してください。" },
        { status: 401, headers: noStore }
      );
    }

    const verifyData = (await verifyResponse.json()) as {
      client_id?: string;
      expires_in?: number;
    };

    if (
      verifyData.client_id !== channelId ||
      typeof verifyData.expires_in !== "number" ||
      verifyData.expires_in <= 0
    ) {
      return NextResponse.json(
        { error: "LINE認証情報を確認できませんでした。" },
        { status: 401, headers: noStore }
      );
    }

    // 検証済みアクセストークンでLINEユーザーIDを取得
    const profileResponse = await fetch(
      "https://api.line.me/v2/profile",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        cache: "no-store",
      }
    );

    if (!profileResponse.ok) {
      return NextResponse.json(
        { error: "LINEプロフィールを取得できません。LINEアプリから開き直してください。" },
        { status: 401, headers: noStore }
      );
    }

    const profileData = (await profileResponse.json()) as {
      userId?: string;
    };

    if (!profileData.userId) {
      return NextResponse.json(
        { error: "LINEユーザーを確認できませんでした。" },
        { status: 401, headers: noStore }
      );
    }

    const sessionId = new URL(request.url).searchParams.get("session_id");

    if (!sessionId || sessionId.length > 255) {
      return NextResponse.json(
        { error: "Session IDが不正です。" },
        { status: 400, headers: noStore }
      );
    }

    const db = dbAdmin();

    const { data: user, error: userError } = await db
      .from("users")
      .select("id,user_type")
      .eq("line_user_id", profileData.userId)
      .eq("account_status", "active")
      .maybeSingle();

    if (userError) throw userError;

    if (!user) {
      return NextResponse.json(
        { error: "ユーザーが見つかりません。" },
        { status: 404, headers: noStore }
      );
    }

    // 注文者本人の購入注文だけを返す
    const { data: order, error } = await db
      .from("payment_orders")
      .select("status,coin_amount,amount_jpy,currency,paid_at")
      .eq("stripe_checkout_session_id", sessionId)
      .eq("payer_user_id", user.id)
      .eq("payment_type", "coin_purchase")
      .maybeSingle();

    if (error) throw error;

    if (!order) {
      return NextResponse.json(
        { error: "購入注文が見つかりません。" },
        { status: 404, headers: noStore }
      );
    }

    return NextResponse.json(
      {
        status: order.status,
        coins: order.coin_amount,
        amountJpy: order.amount_jpy,
        paidAt: order.paid_at,
        userType: user.user_type,
      },
      { headers: noStore }
    );
  } catch (error) {
    console.error(
      "Coin purchase status error:",
      error instanceof Error ? error.name : "UnknownError"
    );

    return NextResponse.json(
      { error: "購入状態を確認できませんでした。" },
      { status: 500, headers: noStore }
    );
  }
}
