import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { createAdminRoleCookieValue, ADMIN_ACTIVE_ROLE_COOKIE, type BusinessRole } from "@/lib/admin-role-context";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache", Vary: "Authorization, Cookie" };
function json(body: Record<string, unknown>, status = 200) { return NextResponse.json(body, { status, headers: HEADERS }); }
function sameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}
function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } }) : null;
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return json({ error: "不正なリクエストです" }, 403);
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "入力内容を確認してください" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "入力内容を確認してください" }, 400);
  const role = (body as Record<string, unknown>).role;
  if (role !== "performer" && role !== "facility") return json({ error: "role は performer または facility を指定してください" }, 400);
  const supabase = client();
  if (!supabase) return json({ error: "サーバー設定を確認してください" }, 500);

  const { data: user, error: userError } = await supabase.from("users").select("id,user_type,account_status").eq("line_user_id", auth.userId).maybeSingle();
  if (userError || !user || user.account_status !== "active") return json({ error: "管理者アカウントを確認できません" }, 403);
  const [{ data: access, error: accessError }, { data: profile, error: profileError }] = await Promise.all([
    supabase.from("admin_role_access").select("performer_enabled,facility_enabled").eq("user_id", user.id).maybeSingle(),
    supabase.from(role === "performer" ? "performers" : "facilities").select("id").eq("user_id", user.id).maybeSingle(),
  ]);
  if (accessError || profileError) return json({ error: "ロール状態を確認できません。DB設定を確認してください" }, 500);
  const enabled = access ? (role === "performer" ? access.performer_enabled : access.facility_enabled) : user.user_type === role;
  if (!enabled) return json({ error: "このロールは有効化されていません" }, 403);
  const { error: auditError } = await supabase.from("admin_role_selection_audit").insert({ user_id: user.id, role_name: role, action: "role_selected" });
  if (auditError) return json({ error: "ロール選択の操作記録を保存できませんでした" }, 500);

  let cookieValue: string;
  try { cookieValue = createAdminRoleCookieValue(role as BusinessRole); }
  catch { return json({ error: "ロール選択用の署名設定がありません" }, 500); }
  const response = json({ success: true, activeRole: role, redirectTo: !profile ? (role === "performer" ? "/performer" : "/facility") : (role === "performer" ? "/performer/home" : "/facility/home"), profileRequired: !profile });
  response.cookies.set(ADMIN_ACTIVE_ROLE_COOKIE, cookieValue, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 12 });
  response.cookies.set("hakotohito_proxy_session", "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}

export async function DELETE(request: NextRequest) {
  if (!sameOrigin(request)) return json({ error: "不正なリクエストです" }, 403);
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;
  const supabase = client();
  if (!supabase) return json({ error: "サーバー設定を確認してください" }, 500);
  const { data: user, error: userError } = await supabase.from("users").select("id").eq("line_user_id", auth.userId).maybeSingle();
  if (userError || !user) return json({ error: "管理者アカウントを確認できません" }, 404);
  const { error: auditError } = await supabase.from("admin_role_selection_audit").insert({ user_id: user.id, role_name: null, action: "admin_returned" });
  if (auditError) return json({ error: "管理者画面へ戻る操作を記録できませんでした" }, 500);
  const response = json({ success: true, redirectTo: "/admin/approvals" });
  response.cookies.set(ADMIN_ACTIVE_ROLE_COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
