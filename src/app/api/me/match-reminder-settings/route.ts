import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const supabase = createLazySupabaseClient(undefined);
const NO_STORE = { "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache" };

async function resolveUserId(request: NextRequest): Promise<string | NextResponse> {
  if (request.cookies.has(PROXY_SESSION_COOKIE)) {
    const proxy = await getProxyOperationContext(request);
    if (!proxy) return proxyUnauthorizedResponse();
    return proxy.targetUserId;
  }

  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  if (!token) return NextResponse.json({ error: "ログインが必要です。再ログインしてください。" }, { status: 401, headers: NO_STORE });

  const verified = await verifyLineBearerToken(token);
  if (!verified?.userId) return NextResponse.json({ error: "LINEの本人確認に失敗しました。再ログインしてください。" }, { status: 401, headers: NO_STORE });

  const { data: user, error } = await supabase.from("users").select("id")
    .eq("line_user_id", verified.userId).eq("account_status", "active").maybeSingle();
  if (error) throw error;
  if (!user) return NextResponse.json({ error: "有効なアカウントが見つかりません。" }, { status: 404, headers: NO_STORE });
  return user.id;
}

function isResponse(value: string | NextResponse): value is NextResponse {
  return typeof value !== "string";
}

export async function GET(request: NextRequest) {
  try {
    const userId = await resolveUserId(request);
    if (isResponse(userId)) return userId;
    const { data, error } = await supabase.from("match_reminder_settings")
      .select("enabled,reminder_time").eq("user_id", userId).maybeSingle();
    if (error) throw error;
    return NextResponse.json({
      enabled: data?.enabled ?? true,
      reminderTime: (data?.reminder_time ?? "09:00:00").slice(0, 5),
    }, { headers: NO_STORE });
  } catch (error) {
    console.error("マイカレンダー通知設定取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "通知設定を取得できませんでした。" }, { status: 500, headers: NO_STORE });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await resolveUserId(request);
    if (isResponse(userId)) return userId;
    const body = await request.json().catch(() => null);
    if (!body || typeof body.enabled !== "boolean" ||
        typeof body.reminderTime !== "string" ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.reminderTime)) {
      return NextResponse.json({ error: "通知の有無または時刻の指定が正しくありません。" }, { status: 400, headers: NO_STORE });
    }
    const { data, error } = await supabase.from("match_reminder_settings").upsert({
      user_id: userId,
      enabled: body.enabled,
      reminder_time: body.reminderTime,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" }).select("enabled,reminder_time").single();
    if (error) throw error;
    return NextResponse.json({
      enabled: data.enabled,
      reminderTime: data.reminder_time.slice(0, 5),
    }, { headers: NO_STORE });
  } catch (error) {
    console.error("マイカレンダー通知設定保存エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "通知設定を保存できませんでした。" }, { status: 500, headers: NO_STORE });
  }
}
