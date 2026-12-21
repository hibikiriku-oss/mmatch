import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient({
  auth: { persistSession: false, autoRefreshToken: false },
});

async function authorizePerformer(request: NextRequest): Promise<NextResponse | null> {
  const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
  const proxyContext = hasProxyCookie ? await getProxyOperationContext(request) : null;

  if (hasProxyCookie && !proxyContext) return proxyUnauthorizedResponse();

  if (proxyContext) {
    if (proxyContext.targetRole !== "performer") {
      return NextResponse.json({ success: false, error: "演奏者アカウントでのみ利用できます。" }, { status: 403 });
    }
    const { data, error } = await supabase.from("performers").select("id")
      .eq("user_id", proxyContext.targetUserId).maybeSingle();
    if (error) throw error;
    return data ? null : NextResponse.json({ success: false, error: "演奏者プロフィールが見つかりません。" }, { status: 404 });
  }

  const authorization = request.headers.get("authorization");
  const idToken = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!idToken) return NextResponse.json({ success: false, error: "LINEの本人確認情報がありません。再ログインしてください。" }, { status: 401 });

  const verified = await verifyLineIdToken(idToken);
  if (!verified) return NextResponse.json({ success: false, error: "LINEの本人確認に失敗しました。再ログインしてください。" }, { status: 401 });

  const { data: user, error: userError } = await supabase.from("users").select("id")
    .eq("line_user_id", verified.userId).eq("account_status", "active").maybeSingle();
  if (userError) throw userError;
  if (!user) return NextResponse.json({ success: false, error: "有効なアカウントが見つかりません。" }, { status: 403 });

  const { data: performer, error: performerError } = await supabase.from("performers").select("id")
    .eq("user_id", user.id).maybeSingle();
  if (performerError) throw performerError;
  return performer ? null : NextResponse.json({ success: false, error: "演奏者プロフィールが見つかりません。" }, { status: 404 });
}

export async function POST(request: NextRequest) {
  try {
    const authorizationError = await authorizePerformer(request);
    if (authorizationError) return authorizationError;

    const { data, error } = await supabase.rpc("consume_map_weekly_view");
    if (error) throw error;
    const result = Array.isArray(data) ? data[0] : data;
    if (!result) throw new Error("Map usage result is empty");

    return NextResponse.json({
      success: true,
      allowed: Boolean(result.allowed),
      maintenance: !result.allowed,
      viewCount: Number(result.view_count ?? 0),
      weeklyLimit: Number(result.weekly_limit ?? 500),
      weekStart: result.week_start,
      enabled: Boolean(result.is_enabled),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Map usage check failed:", error instanceof Error ? error.name : "UnknownError");
    return NextResponse.json({
      success: false,
      maintenance: true,
      error: "地図の利用状況を確認できないため、一時的に地図を停止しています。時間をおいて再度お試しください。",
    }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
