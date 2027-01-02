import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";
import { enqueueLineMessagesNotification } from "@/lib/line-notification-outbox";
import { buildRegistrationNotice } from "@/lib/registration-line-notification";
import { logSafeServerError } from "@/lib/safe-server-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};
const supabase = createLazySupabaseClient({ auth: { autoRefreshToken: false, persistSession: false } });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;
  const [{ data, error }, { count, error: countError }] = await Promise.all([
    supabase
      .from("users")
      .select("id, display_name, picture_url, user_type, created_at")
      .eq("account_status", "pending_approval")
      .order("created_at", { ascending: true })
      .limit(100),
    supabase
      .from("users")
      .select("id", { count: "exact", head: true })
      .eq("account_status", "pending_approval"),
  ]);
  if (error || countError) {
    console.error("承認待ちユーザー取得エラー:", { code: error?.code ?? countError?.code });
    return NextResponse.json({ error: "承認待ちユーザーを取得できませんでした" }, { status: 500, headers });
  }
  return NextResponse.json({ users: data ?? [], pendingCount: count ?? 0 }, { headers });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;
  const body = await request.json().catch(() => null);
  const userId = body && typeof body.userId === "string" ? body.userId.trim() : "";
  if (!uuidPattern.test(userId)) {
    return NextResponse.json({ error: "承認対象のユーザーIDが正しくありません" }, { status: 400, headers });
  }

  const { data: adminUser, error: adminError } = await supabase
    .from("users").select("id").eq("line_user_id", auth.userId).eq("account_status", "active").maybeSingle();
  if (adminError || !adminUser) {
    return NextResponse.json({ error: "管理者情報を取得できませんでした" }, { status: 403, headers });
  }

  const { data: approvalRows, error } = await supabase.rpc(
    "approve_user_with_referral_rewards",
    { p_user_id: userId, p_admin_user_id: adminUser.id }
  );
  const approval = Array.isArray(approvalRows) ? approvalRows[0] : null;

  if (error) {
    console.error("ユーザー承認エラー:", { code: error.code });
    return NextResponse.json({ error: "ユーザー承認に失敗しました" }, { status: 500, headers });
  }
  if (!approval?.success || !approval.user_id) {
    return NextResponse.json(
      { error: approval?.error_message || "承認待ちユーザーが見つからないか、既に処理されています" },
      { status: 409, headers }
    );
  }

  const approved = {
    id: approval.user_id as string,
    display_name: approval.display_name as string | null,
    user_type: approval.user_type as string,
    line_user_id: approval.line_user_id as string,
    account_status: approval.account_status as string,
    approved_at: approval.approved_at as string,
    referralRewards: {
      referrer: Number(approval.referrer_reward ?? 0),
      newUser: Number(approval.new_user_reward ?? 0),
    },
  };

  const roleLabel = approved.user_type === "performer" ? "演奏者" : "施設";
  const displayName = approved.display_name?.trim() || "ご登録者";
  try {
    await enqueueLineMessagesNotification(
      supabase,
      `registration_approved:${approved.id}:user`,
      approved.line_user_id,
      [buildRegistrationNotice({
        audience: "user",
        title: "登録が承認されました",
        description: `${displayName}さん（${roleLabel}）の登録が承認されました。アプリに戻ってご利用を開始できます。`,
        buttonLabel: "MMatchを開く",
      })],
    );
  } catch (notificationError) {
    logSafeServerError("登録承認ユーザーLINE通知エラー:", notificationError);
  }

  return NextResponse.json({ success: true, user: {
    id: approved.id,
    display_name: approved.display_name,
    user_type: approved.user_type,
    account_status: approved.account_status,
    approved_at: approved.approved_at,
  }, referralRewards: approved.referralRewards }, { headers });
}