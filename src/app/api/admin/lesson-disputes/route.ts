import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";
import { logSafeServerError } from "@/lib/safe-server-log";

export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient(undefined) as any;

function privateJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (!auth.authorized) return auth.response;
    const requestedStatus = request.nextUrl.searchParams.get("status") ?? "in_progress";
    if (!["all", "in_progress", "resolved"].includes(requestedStatus)) {
      return privateJson({ error: "指定された対応状況が不正です。" }, 400);
    }

    let query = supabase.from("lesson_completion_dispute_cases")
      .select("id, lesson_application_id, status, dispute_reason, disputed_by, disputed_at, resolved_at, resolved_by_line_user_id, resolution_note, resolution_source, created_at, updated_at, lesson_completion_dispute_admin_actions(id, admin_line_user_id, action_type, note, created_at)")
      .order("created_at", { ascending: false })
      .order("created_at", { referencedTable: "lesson_completion_dispute_admin_actions", ascending: true })
      .limit(100);
    if (requestedStatus !== "all") query = query.eq("status", requestedStatus);
    const { data: cases, error } = await query;
    if (error) throw error;

    const appIds = (cases ?? []).map((item: any) => item.lesson_application_id);
    if (!appIds.length) return privateJson({ disputes: [] });

    const { data: applications, error: appError } = await supabase.from("lesson_applications")
      .select("id, lesson_offer_id, applicant_performer_id, status, teacher_completion_reported_at, student_completion_reported_at, completed_at, completion_disputed_at")
      .in("id", appIds);
    if (appError) throw appError;

    const offerIds = [...new Set((applications ?? []).map((item: any) => item.lesson_offer_id))];
    const performerIds = [...new Set((applications ?? []).flatMap((item: any) => [item.applicant_performer_id]))];
    const { data: offers, error: offerError } = offerIds.length
      ? await supabase.from("lesson_offers").select("id, title, lesson_date, performer_id").in("id", offerIds)
      : { data: [], error: null };
    if (offerError) throw offerError;
    const allPerformerIds = [...new Set([...(performerIds as string[]), ...((offers ?? []).map((item: any) => item.performer_id))])];
    const { data: performers, error: performerError } = allPerformerIds.length
      ? await supabase.from("performers").select("id, name").in("id", allPerformerIds)
      : { data: [], error: null };
    if (performerError) throw performerError;

    const appMap = new Map((applications ?? []).map((item: any) => [item.id, item]));
    const offerMap = new Map((offers ?? []).map((item: any) => [item.id, item]));
    const performerMap = new Map((performers ?? []).map((item: any) => [item.id, item]));
    const disputes = (cases ?? []).map((item: any) => {
      const app: any = appMap.get(item.lesson_application_id);
      const offer: any = app ? offerMap.get(app.lesson_offer_id) : null;
      return {
        ...item,
        lesson_application: app ? {
          ...app,
          offer,
          teacher_name: offer ? (performerMap.get(offer.performer_id) as any)?.name ?? null : null,
          student_name: (performerMap.get(app.applicant_performer_id) as any)?.name ?? null,
        } : null,
      };
    });
    return privateJson({ disputes });
  } catch (error) {
    logSafeServerError("レッスン異議申し立て一覧APIエラー:", error);
    return privateJson({ error: "レッスン異議申し立て一覧を取得できませんでした。" }, 500);
  }
}
