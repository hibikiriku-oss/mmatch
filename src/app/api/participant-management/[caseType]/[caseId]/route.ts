import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceAdminRoleForRequest } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  logProxyOperation,
  proxyUnauthorizedResponse,
  isSameOriginRequest,
} from "@/lib/proxy-operation";

export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient(undefined);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type CaseType = "performance_request" | "live_event" | "lesson_offer";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache" },
  });
}

async function authenticate(request: NextRequest, caseType: CaseType) {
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
    if (!token) return { response: json({ error: "LINEの本人確認情報がありません。再ログインしてください。" }, 401) } as const;
    const verified = await verifyLineIdToken(token);
    if (!verified) return { response: json({ error: "LINEの本人確認に失敗しました。再ログインしてください。" }, 401) } as const;
    const { data: user, error } = await supabase.from("users")
      .select("id,account_status").eq("line_user_id", verified.userId).maybeSingle();
    if (error) throw error;
    if (!user || user.account_status !== "active") return { response: json({ error: "有効なアカウントが必要です。" }, 403) } as const;
    userId = user.id;
  }
  return { userId, proxyContext } as const;
}

async function authorizeCase(caseType: CaseType, caseId: string, userId: string) {
  if (caseType === "performance_request") {
    const { data: row, error } = await supabase.from("performance_requests")
      .select("id,facility_id,request_type,performance_date,deleted_at").eq("id", caseId).maybeSingle();
    if (error) throw error;
    if (!row || row.deleted_at) return { response: json({ error: "案件が見つかりません。" }, 404) };
    const { data: facility, error: facilityError } = await supabase.from("facilities")
      .select("user_id").eq("id", row.facility_id).maybeSingle();
    if (facilityError) throw facilityError;
    if (facility?.user_id !== userId) return { response: json({ error: "この案件を管理する権限がありません。" }, 403) };
    return { category: row.request_type as string, performanceDate: row.performance_date as string | null };
  }

  if (caseType === "live_event") {
    const { data: row, error } = await supabase.from("live_events")
      .select("id,host_performer_id,status,event_date").eq("id", caseId).maybeSingle();
    if (error) throw error;
    if (!row) return { response: json({ error: "ライブ募集が見つかりません。" }, 404) };
    const { data: host, error: hostError } = await supabase.from("performers")
      .select("user_id").eq("id", row.host_performer_id).maybeSingle();
    if (hostError) throw hostError;
    if (host?.user_id !== userId) return { response: json({ error: "このライブを管理する権限がありません。" }, 403) };
    return { category: "performer_live_event", performanceDate: row.event_date as string | null };
  }

  const { data: row, error } = await supabase.from("lesson_offers")
    .select("id,performer_id,status,lesson_date").eq("id", caseId).maybeSingle();
  if (error) throw error;
  if (!row) return { response: json({ error: "レッスン募集が見つかりません。" }, 404) };
  const { data: teacher, error: teacherError } = await supabase.from("performers")
    .select("user_id").eq("id", row.performer_id).maybeSingle();
  if (teacherError) throw teacherError;
  if (teacher?.user_id !== userId) return { response: json({ error: "このレッスンを管理する権限がありません。" }, 403) };
  return { category: "lesson", performanceDate: row.lesson_date as string | null };
}

async function recordProxyAudit(proxyContext: Awaited<ReturnType<typeof getProxyOperationContext>>, request: NextRequest, action: string, caseId: string, participantId?: string) {
  if (!proxyContext) return true;
  const result = await logProxyOperation(proxyContext, request, action, { caseId, participantId });
  return result.success;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ caseType: string; caseId: string }> },
) {
  try {
    const { caseType: rawType, caseId } = await context.params;
    if (!["performance_request", "live_event", "lesson_offer"].includes(rawType) || !UUID_RE.test(caseId)) {
      return json({ error: "対象案件の指定が正しくありません。" }, 400);
    }
    const caseType = rawType as CaseType;
    const auth = await authenticate(request, caseType);
    if ("response" in auth) return auth.response;
    if (!auth.userId) return json({ error: "ログインが必要です。" }, 401);
    const restriction = await enforceUserRestriction(auth.userId, "full");
    if (restriction) return restriction;
    const owner = await authorizeCase(caseType, caseId, auth.userId);
    if ("response" in owner) return owner.response;
    if (!(await recordProxyAudit(auth.proxyContext, request, "participant_management_view", caseId))) {
      return json({ error: "操作履歴を記録できませんでした。" }, 500);
    }

    const { data: rows, error } = await supabase.from("participant_management")
      .select("id,case_category,source_type,participation_type,performer_id,band_id,participant_performer_ids,participant_snapshot_available,band_name_snapshot,band_leader_performer_id_snapshot,attendance_checked,payment_checked,performance_count,status,created_at")
      .eq("case_type", caseType).eq("case_id", caseId).eq("status", "active")
      .order("created_at", { ascending: true });
    if (error) throw error;

    const performerIds = [...new Set((rows ?? []).flatMap((row: any) =>
      Array.isArray(row.participant_performer_ids) ? row.participant_performer_ids : []
    ))];
    const performerMap = new Map<string, any>();
    if (performerIds.length) {
      const { data: performers, error: performerError } = await supabase.from("performers")
        .select("id,name,users!inner(display_name,member_id,picture_url,avatar_type,avatar_emoji)")
        .in("id", performerIds);
      if (performerError) throw performerError;
      for (const performer of performers ?? []) {
        const user = Array.isArray(performer.users) ? performer.users[0] : performer.users;
        performerMap.set(performer.id, {
          performer_id: performer.id,
          name: performer.name || user?.display_name || "演奏者",
          member_id: user?.member_id ?? null,
          picture_url: user?.picture_url ?? null,
          avatar_type: user?.avatar_type ?? null,
          avatar_emoji: user?.avatar_emoji ?? null,
        });
      }
    }

    return json({
      caseType,
      caseId,
      caseCategory: owner.category,
      performanceDate: "performanceDate" in owner ? owner.performanceDate : null,
      participants: (rows ?? []).map((row: any) => ({
        ...row,
        members: (row.participant_performer_ids ?? [])
          .map((id: string) => performerMap.get(id))
          .filter(Boolean),
      })),
    });
  } catch (error) {
    console.error("参加者管理取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "参加者管理情報を取得できませんでした。" }, 500);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ caseType: string; caseId: string }> },
) {
  try {
    const { caseType: rawType, caseId } = await context.params;
    if (!["performance_request", "live_event", "lesson_offer"].includes(rawType) || !UUID_RE.test(caseId)) {
      return json({ error: "対象案件の指定が正しくありません。" }, 400);
    }
    const caseType = rawType as CaseType;
    const auth = await authenticate(request, caseType);
    if ("response" in auth) return auth.response;
    if (!auth.userId) return json({ error: "ログインが必要です。" }, 401);
    const restriction = await enforceUserRestriction(auth.userId, "full");
    if (restriction) return restriction;
    const owner = await authorizeCase(caseType, caseId, auth.userId);
    if ("response" in owner) return owner.response;

    const body = await request.json().catch(() => null);
    const participantId = typeof body?.participantId === "string" ? body.participantId : "";
    if (!UUID_RE.test(participantId)) return json({ error: "参加者の指定が正しくありません。" }, 400);

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof body?.attendanceChecked === "boolean") {
      updates.attendance_checked = body.attendanceChecked;
      updates.attendance_checked_at = body.attendanceChecked ? new Date().toISOString() : null;
      updates.attendance_checked_by = body.attendanceChecked ? auth.userId : null;
    }
    if (typeof body?.paymentChecked === "boolean") {
      updates.payment_checked = body.paymentChecked;
      updates.payment_checked_at = body.paymentChecked ? new Date().toISOString() : null;
      updates.payment_checked_by = body.paymentChecked ? auth.userId : null;
    }
    if (body?.performanceCount !== undefined) {
      if (caseType !== "performance_request" || owner.category !== "session" ||
          !Number.isInteger(body.performanceCount) || body.performanceCount < 0 || body.performanceCount > 1000000) {
        return json({ error: "演奏回数の指定が正しくありません。" }, 400);
      }
      updates.performance_count = body.performanceCount;
    }
    if (Object.keys(updates).length === 1) return json({ error: "更新内容がありません。" }, 400);

    if (!(await recordProxyAudit(auth.proxyContext, request, "participant_management_update", caseId, participantId))) {
      return json({ error: "操作履歴を記録できませんでした。" }, 500);
    }

    const { data, error } = await supabase.from("participant_management")
      .update(updates).eq("id", participantId).eq("case_type", caseType)
      .eq("case_id", caseId).eq("status", "active")
      .select("id,attendance_checked,payment_checked,performance_count,updated_at").maybeSingle();
    if (error) throw error;
    if (!data) return json({ error: "管理対象の参加者が見つかりません。" }, 404);
    return json({ success: true, participant: data });
  } catch (error) {
    console.error("参加者管理更新エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "参加者管理情報を更新できませんでした。" }, 500);
  }
}
