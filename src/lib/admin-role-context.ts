import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";
import { verifyLineBearerToken } from "@/lib/line-auth";

export type BusinessRole = "performer" | "facility";
export const ADMIN_ACTIVE_ROLE_COOKIE = "hakotohito_admin_active_role";
const COOKIE_TTL_SECONDS = 60 * 60 * 12;

function getSecret() {
  const secret = process.env.ADMIN_ROLE_COOKIE_SECRET?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

function sign(value: string, secret: string) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

export function createAdminRoleCookieValue(role: BusinessRole) {
  const secret = getSecret();
  if (!secret) throw new Error("Admin role cookie secret is not configured");
  const payload = `${role}.${Math.floor(Date.now() / 1000) + COOKIE_TTL_SECONDS}`;
  return `${payload}.${sign(payload, secret)}`;
}

export function readAdminRoleCookie(request: NextRequest): BusinessRole | null {
  const raw = request.cookies.get(ADMIN_ACTIVE_ROLE_COOKIE)?.value;
  const secret = getSecret();
  if (!raw || !secret) return null;
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  const [role, expiryText, signature] = parts;
  if (role !== "performer" && role !== "facility") return null;
  const expiry = Number(expiryText);
  if (!Number.isInteger(expiry) || expiry <= Math.floor(Date.now() / 1000)) return null;
  const payload = `${role}.${expiryText}`;
  const expected = Buffer.from(sign(payload, secret));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return role;
}

export async function getAdminActiveRoleContextForIdentity(request: NextRequest, lineUserId: string, requireProfile = true) {
  const adminLineUserId = process.env.ADMIN_LINE_USER_ID?.trim();
  if (!adminLineUserId || lineUserId !== adminLineUserId) {
    return { ok: false as const, response: NextResponse.json({ error: "管理者権限が必要です" }, { status: 403, headers: { "Cache-Control": "no-store" } }) };
  }
  const role = readAdminRoleCookie(request);
  if (!role) {
    return { ok: false as const, response: NextResponse.json({ error: "利用するロールを選択してください", code: "ADMIN_ROLE_REQUIRED" }, { status: 409, headers: { "Cache-Control": "no-store" } }) };
  }
  const supabase = serviceClient();
  if (!supabase) return { ok: false as const, response: NextResponse.json({ error: "サーバー設定を確認してください" }, { status: 500, headers: { "Cache-Control": "no-store" } }) };

  const { data: user, error: userError } = await supabase.from("users").select("id,account_status,user_type").eq("line_user_id", lineUserId).maybeSingle();
  if (userError || !user) return { ok: false as const, response: NextResponse.json({ error: "管理者アカウントを確認できません" }, { status: 404, headers: { "Cache-Control": "no-store" } }) };
  if (user.account_status !== "active") return { ok: false as const, response: NextResponse.json({ error: "管理者アカウントの状態を確認できません" }, { status: 403, headers: { "Cache-Control": "no-store" } }) };

  const { data: access, error: accessError } = await supabase.from("admin_role_access").select("performer_enabled,facility_enabled").eq("user_id", user.id).maybeSingle();
  if (accessError) return { ok: false as const, response: NextResponse.json({ error: "管理者ロール状態を確認できません" }, { status: 500, headers: { "Cache-Control": "no-store" } }) };
  const enabled = access ? (role === "performer" ? access.performer_enabled : access.facility_enabled) : user.user_type === role;
  if (!enabled) return { ok: false as const, response: NextResponse.json({ error: "このロールは現在無効です" }, { status: 403, headers: { "Cache-Control": "no-store" } }) };

  const { data: profile, error: profileError } = await supabase.from(role === "performer" ? "performers" : "facilities").select("id").eq("user_id", user.id).maybeSingle();
  if (profileError) return { ok: false as const, response: NextResponse.json({ error: "プロフィール状態を確認できません" }, { status: 500, headers: { "Cache-Control": "no-store" } }) };
  if (requireProfile && !profile) return { ok: false as const, response: NextResponse.json({ error: "選択したロールのプロフィール登録が必要です", code: "ADMIN_ROLE_PROFILE_REQUIRED" }, { status: 409, headers: { "Cache-Control": "no-store" } }) };
  return { ok: true as const, userId: user.id, lineUserId, role, profileAvailable: Boolean(profile), supabase };
}

export async function getAdminActiveRoleContext(request: NextRequest, requireProfile = true) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return { ok: false as const, response: auth.response };
  return getAdminActiveRoleContextForIdentity(request, auth.userId, requireProfile);
}

/**
 * Enforce the selected business role only for the configured admin identity.
 * Ordinary users retain their existing authentication path; retired proxy cookies never bypass role enforcement.
 */
export async function enforceAdminRoleForRequest(request: NextRequest, expectedRole: BusinessRole): Promise<NextResponse | null> {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim() || "";
  if (!token) return null;
  const adminLineUserId = process.env.ADMIN_LINE_USER_ID?.trim();
  if (!adminLineUserId) return null;

  // Most LIFF requests use ID tokens (JWT). Skip the extra LINE round-trip for
  // ordinary users; if the untrusted subject claims to be the admin, verify it
  // cryptographically with LINE before enforcing the admin role.
  const parts = token.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      if (payload?.sub !== adminLineUserId) return null;
    } catch { return null; }
  }
  const verified = await verifyLineBearerToken(token);
  if (!verified?.userId || verified.userId !== adminLineUserId) return null;
  const context = await getAdminActiveRoleContextForIdentity(request, verified.userId, true);
  if (!context.ok) return context.response;
  if (context.role !== expectedRole) {
    return NextResponse.json({ error: expectedRole === "performer" ? "演奏者ロールを選択してください" : "施設ロールを選択してください", code: "ADMIN_ROLE_MISMATCH" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  return null;
}
