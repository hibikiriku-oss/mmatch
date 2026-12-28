import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity, readAdminRoleCookie } from "@/lib/admin-role-context";
export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient();
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache", Expires: "0" };
export async function GET(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
    if (!token) return NextResponse.json({ error: "ログインが必要です" }, { status: 401, headers: NO_STORE });
    const verified = await verifyLineBearerToken(token);
    if (!verified?.userId) return NextResponse.json({ error: "本人確認に失敗しました" }, { status: 401, headers: NO_STORE });
    const { data: user, error } = await supabase.from("users").select("id").eq("line_user_id", verified.userId).eq("account_status", "active").maybeSingle();
    if (error || !user) return NextResponse.json({ error: "ユーザー情報を確認できません" }, { status: error ? 500 : 404, headers: NO_STORE });
    let targetUserId = user.id;
    if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim() && readAdminRoleCookie(request)) {
      const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
      if (!role.ok) return NextResponse.json({ error: "管理者ロールを確認できません" }, { status: role.response.status, headers: NO_STORE });
      targetUserId = role.userId;
    }
    const { data, error: snapshotError } = await supabase.rpc("get_user_restriction_snapshot", { p_user_id: targetUserId });
    if (snapshotError || !data) return NextResponse.json({ error: "利用状態を確認できません" }, { status: 503, headers: NO_STORE });
    return NextResponse.json({ current: data.current ?? null }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "利用状態を確認できません" }, { status: 500, headers: NO_STORE });
  }
}
