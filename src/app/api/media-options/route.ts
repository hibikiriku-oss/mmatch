import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowedOptions = new Set(["profile_video", "listing_extra_images"]);

function getServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("データベース設定がありません");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function POST(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization");
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    if (!token) {
      return NextResponse.json({ error: "LINEの本人確認情報がありません" }, { status: 401 });
    }
    const verified = await verifyLineIdToken(token);
    if (!verified?.userId) {
      return NextResponse.json({ error: "LINEの本人確認に失敗しました" }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    const optionKey = body?.optionKey;
    const action = body?.action;
    if (!allowedOptions.has(optionKey) || !["subscribe", "cancel"].includes(action)) {
      return NextResponse.json({ error: "オプション指定が正しくありません" }, { status: 400 });
    }

    const supabase = getServiceClient();
    const { data: user, error: userError } = await supabase
      .from("users")
      .select("id")
      .eq("line_user_id", verified.userId)
      .eq("account_status", "active")
      .maybeSingle();
    if (userError || !user) {
      return NextResponse.json({ error: "有効なユーザーが見つかりません" }, { status: 404 });
    }

    const restriction = await enforceUserRestriction(user.id, "full");
    if (restriction) return restriction;

    const { data, error } = await supabase.rpc(
      action === "subscribe"
        ? "start_media_option_subscription"
        : "cancel_media_option_subscription",
      { p_user_id: user.id, p_option_key: optionKey },
    );
    if (error) {
      console.error("メディアオプション処理エラー:", error.code ?? "UNKNOWN");
      return NextResponse.json({ error: "オプション処理に失敗しました" }, { status: 500 });
    }
    if (!data?.success) {
      return NextResponse.json(
        { error: data?.errorMessage ?? "オプション処理に失敗しました", code: data?.errorCode ?? null },
        { status: data?.errorCode === "INSUFFICIENT_COINS" ? 409 : 400 },
      );
    }
    return NextResponse.json({ success: true, ...data }, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch (error) {
    console.error("メディアオプションAPIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "サーバーエラーが発生しました" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization");
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    if (!token) return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
    const verified = await verifyLineIdToken(token);
    if (!verified?.userId) return NextResponse.json({ error: "本人確認に失敗しました" }, { status: 401 });

    const supabase = getServiceClient();
    const { data: user, error: userError } = await supabase
      .from("users").select("id").eq("line_user_id", verified.userId)
      .eq("account_status", "active").maybeSingle();
    if (userError || !user) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });

    const { data, error } = await supabase
      .from("media_option_subscriptions")
      .select("option_key,status,current_period_end,next_charge_at")
      .eq("user_id", user.id)
      .in("status", ["active", "cancel_at_period_end", "suspended_insufficient_balance"]);
    if (error) return NextResponse.json({ error: "契約状況を取得できませんでした" }, { status: 500 });
    return NextResponse.json({ success: true, subscriptions: data ?? [] }, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch (error) {
    console.error("メディアオプション取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "サーバーエラーが発生しました" }, { status: 500 });
  }
}
