import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import { enforceAdminRoleForRequest, getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  logProxyOperation,
  proxyUnauthorizedResponse,
  isSameOriginRequest,
} from "@/lib/proxy-operation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const supabase = createLazySupabaseClient(undefined);
type CaseType = "performance_request" | "live_event" | "lesson_offer";
const allowedTypes = new Set<CaseType>(["performance_request", "live_event", "lesson_offer"]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
}

async function authenticateOwner(request: NextRequest, caseType: CaseType) {
  let userId: string | null = null;
  let proxyContext: Awaited<ReturnType<typeof getProxyOperationContext>> = null;

  if (caseType === "performance_request") {
    const roleResponse = await enforceAdminRoleForRequest(request, "facility");
    if (roleResponse) return { response: roleResponse } as const;
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    proxyContext = await getProxyOperationContext(request);
    if (hasProxyCookie && !proxyContext) return { response: proxyUnauthorizedResponse() } as const;
    if (proxyContext && !isSameOriginRequest(request)) return { response: json({ error: "不正なリクエストです。" }, 403) } as const;
    if (proxyContext) {
      if (proxyContext.targetRole !== "facility") return { response: json({ error: "施設アカウントで操作してください。" }, 403) } as const;
      userId = proxyContext.targetUserId;
    }
  }

  if (!userId) {
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
    if (!token) return { response: json({ error: "LINEの本人確認情報がありません。" }, 401) } as const;
    const verified = await verifyLineIdToken(token);
    if (!verified) return { response: json({ error: "LINEの本人確認に失敗しました。" }, 401) } as const;
    const { data: user, error } = await supabase.from("users")
      .select("id,user_type,account_status").eq("line_user_id", verified.userId).maybeSingle();
    if (error) throw error;
    if (!user || user.account_status !== "active") return { response: json({ error: "有効なアカウントが必要です。" }, 403) } as const;
    userId = user.id;

    if (caseType !== "performance_request") {
      if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
        const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
        if (!role.ok || role.role !== "performer" || role.userId !== user.id) {
          return { response: role.ok ? json({ error: "演奏者ロールを選択してください。" }, 403) : role.response } as const;
        }
      } else if (user.user_type !== "performer") {
        return { response: json({ error: "有効な演奏者アカウントが必要です。" }, 403) } as const;
      }
    }
  }
  if (!userId) return { response: json({ error: "ログインが必要です。" }, 401) } as const;
  return { userId, proxyContext } as const;
}

async function auditProxy(auth: { proxyContext: Awaited<ReturnType<typeof getProxyOperationContext>> }, request: NextRequest, action: string, caseType: string, caseId: string) {
  if (!auth.proxyContext) return true;
  const result = await logProxyOperation(auth.proxyContext, request, action, { caseType, caseId });
  return result.success;
}

export async function POST(request: NextRequest, context: { params: Promise<{ caseType: string; caseId: string }> }) {
  try {
    const { caseType: rawType, caseId } = await context.params;
    if (!allowedTypes.has(rawType as CaseType) || !uuidPattern.test(caseId)) return json({ error: "対象案件の指定が正しくありません。" }, 400);
    const caseType = rawType as CaseType;
    const auth = await authenticateOwner(request, caseType);
    if ("response" in auth) return auth.response;
    const restriction = await enforceUserRestriction(auth.userId, "full");
    if (restriction) return restriction;
    if (!(await auditProxy(auth, request, "same_day_qr_issue", caseType, caseId))) return json({ error: "操作履歴を記録できませんでした。" }, 500);

    const { data: settings, error: settingsError } = await supabase.from("line_mini_app_settings")
      .select("liff_id").eq("id", 1).maybeSingle();
    if (settingsError) throw settingsError;
    const liffId = settings?.liff_id || process.env.NEXT_PUBLIC_LIFF_ID;
    if (!liffId) return json({ error: "LINEミニアプリの設定が見つかりません。" }, 503);

    const token = randomBytes(24).toString("hex");
    const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
    const { data: tokenId, error } = await supabase.rpc("issue_same_day_qr_token", {
      p_case_type: caseType,
      p_case_id: caseId,
      p_token_hash: tokenHash,
      p_actor_user_id: auth.userId,
    });
    if (error) {
      console.error("同日QR発行RPCエラー:", error.code ?? "UNKNOWN");
      return json({ error: "この案件ではQRを発行できません。募集状態と管理権限を確認してください。" }, 400);
    }
    const joinUrl = new URL(`https://miniapp.line.me/${liffId}`);
    joinUrl.searchParams.set("qr", token);
    return json({ success: true, tokenId, joinUrl: joinUrl.toString() });
  } catch (error) {
    console.error("同日QR発行エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "同日参加QRを発行できませんでした。" }, 500);
  }
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ caseType: string; caseId: string }> }) {
  try {
    const { caseType: rawType, caseId } = await context.params;
    if (!allowedTypes.has(rawType as CaseType) || !uuidPattern.test(caseId)) return json({ error: "対象案件の指定が正しくありません。" }, 400);
    const caseType = rawType as CaseType;
    const auth = await authenticateOwner(request, caseType);
    if ("response" in auth) return auth.response;
    const restriction = await enforceUserRestriction(auth.userId, "full");
    if (restriction) return restriction;
    if (!(await auditProxy(auth, request, "same_day_qr_revoke", caseType, caseId))) return json({ error: "操作履歴を記録できませんでした。" }, 500);

    const { data, error } = await supabase.rpc("revoke_same_day_qr_token", {
      p_case_type: caseType,
      p_case_id: caseId,
      p_actor_user_id: auth.userId,
    });
    if (error) throw error;
    return json({ success: true, revoked: Boolean(data) });
  } catch (error) {
    console.error("同日QR失効エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "同日参加QRを失効できませんでした。" }, 500);
  }
}
