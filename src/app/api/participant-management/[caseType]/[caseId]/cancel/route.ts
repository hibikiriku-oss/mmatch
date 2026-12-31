import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceAdminRoleForRequest, getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  logProxyOperation,
  proxyUnauthorizedResponse,
  isSameOriginRequest,
} from "@/lib/proxy-operation";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
import { enforceUserRestriction } from "@/lib/user-restrictions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const supabase = createLazySupabaseClient(undefined);
type CaseType = "performance_request" | "live_event" | "lesson_offer";
const allowedTypes = new Set<CaseType>(["performance_request", "live_event", "lesson_offer"]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ caseType: string; caseId: string }> },
) {
  try {
    const { caseType: rawType, caseId } = await context.params;
    if (!allowedTypes.has(rawType as CaseType) || !uuidPattern.test(caseId)) {
      return json({ error: "対象案件の指定が正しくありません。" }, 400);
    }
    const caseType = rawType as CaseType;
    let userId: string | null = null;
    let proxyContext: Awaited<ReturnType<typeof getProxyOperationContext>> = null;

    if (caseType === "performance_request") {
      const roleResponse = await enforceAdminRoleForRequest(request, "facility");
      if (roleResponse) return roleResponse;
      const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
      proxyContext = await getProxyOperationContext(request);
      if (hasProxyCookie && !proxyContext) return proxyUnauthorizedResponse();
      if (proxyContext && !isSameOriginRequest(request)) return json({ error: "不正なリクエストです。" }, 403);
      if (proxyContext) {
        if (proxyContext.targetRole !== "facility") return json({ error: "施設アカウントで操作してください。" }, 403);
        userId = proxyContext.targetUserId;
      }
    }

    if (!userId) {
      const authorization = request.headers.get("authorization") ?? "";
      const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
      if (!token) return json({ error: "LINEの本人確認情報がありません。" }, 401);
      const verified = await verifyLineIdToken(token);
      if (!verified) return json({ error: "LINEの本人確認に失敗しました。" }, 401);
      const { data: user, error } = await supabase.from("users")
        .select("id,user_type,account_status").eq("line_user_id", verified.userId).maybeSingle();
      if (error) throw error;
      if (!user || user.account_status !== "active") return json({ error: "有効なアカウントが必要です。" }, 403);
      userId = user.id;
      if (caseType !== "performance_request") {
        if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
          const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
          if (!role.ok || role.role !== "performer" || role.userId !== user.id) {
            return role.ok ? json({ error: "演奏者ロールを選択してください。" }, 403) : role.response;
          }
        } else if (user.user_type !== "performer") {
          return json({ error: "有効な演奏者アカウントが必要です。" }, 403);
        }
      }
    }
    if (!userId) return json({ error: "ログインが必要です。" }, 401);
    const restriction = await enforceUserRestriction(userId, "full");
    if (restriction) return restriction;

    const body = await request.json().catch(() => ({}));
    const participantManagementId = typeof body?.participantManagementId === "string" ? body.participantManagementId : "";
    const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    if (!uuidPattern.test(participantManagementId)) return json({ error: "参加者の指定が正しくありません。" }, 400);

    if (proxyContext) {
      const audit = await logProxyOperation(proxyContext, request, "same_day_qr_participant_cancel", {
        caseType, caseId, participantManagementId,
      });
      if (!audit.success) return json({ error: "操作履歴を記録できませんでした。" }, 500);
    }

    const { data, error } = await supabase.rpc("cancel_same_day_qr_participation", {
      p_case_type: caseType,
      p_case_id: caseId,
      p_participant_management_id: participantManagementId,
      p_actor_user_id: userId,
      p_reason: reason || null,
    });
    if (error) {
      console.error("同日QR例外キャンセルRPCエラー:", error.code ?? "UNKNOWN");
      return json({ error: "参加者のキャンセルを完了できませんでした。" }, 500);
    }
    if (!data?.success) return json({ error: data?.errorMessage || "参加者をキャンセルできませんでした。" }, 409);

    try {
      await drainLineNotificationOutbox(supabase, 20);
    } catch (notificationError) {
      console.error("同日QR例外キャンセル後の通知送信エラー:", notificationError instanceof Error ? notificationError.name : "UNKNOWN");
    }
    return json({
      success: true,
      refundAmount: data.refundAmount ?? 0,
      refundPendingAmount: data.refundPendingAmount ?? 0,
      refundPending: data.refundPending ?? false,
      balanceAfter: data.balanceAfter ?? null,
    });
  } catch (error) {
    console.error("同日QR例外キャンセルエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "参加者のキャンセルを完了できませんでした。" }, 500);
  }
}
