import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
import { logSafeServerError } from "@/lib/safe-server-log";

export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient(undefined);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer\\s+(\\S+)$/i)?.[1] ?? "";
    if (!token) return NextResponse.json({ error: "LINEの本人確認情報がありません。" }, { status: 401 });
    const verified = await verifyLineIdToken(token);
    if (!verified?.userId) return NextResponse.json({ error: "LINEの本人確認に失敗しました。" }, { status: 401 });

    const { id } = await context.params;
    if (!UUID.test(id)) return NextResponse.json({ error: "レッスン応募IDが正しくありません。" }, { status: 400 });
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "申請内容が正しくありません。" }, { status: 400 });
    }

    const { data: user, error: userError } = await supabase
      .from("users").select("id").eq("line_user_id", verified.userId)
      .eq("account_status", "active").maybeSingle();
    if (userError) throw userError;
    if (!user) return NextResponse.json({ error: "有効なユーザーが見つかりません。" }, { status: 403 });

    const restriction = await enforceUserRestriction(user.id, "full");
    if (restriction) return restriction;

    const { data: performer, error: performerError } = await supabase
      .from("performers").select("id").eq("user_id", user.id).maybeSingle();
    if (performerError) throw performerError;
    if (!performer) return NextResponse.json({ error: "演奏者プロフィールが見つかりません。" }, { status: 403 });

    let result;
    if (body.action === "request") {
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason || reason.length > 2000) {
        return NextResponse.json({ error: "取り下げ理由を1〜2000文字で入力してください。" }, { status: 400 });
      }
      const { data, error } = await supabase.rpc("request_lesson_withdrawal", {
        p_lesson_application_id: id,
        p_actor_performer_id: performer.id,
        p_reason: reason,
      });
      if (error) throw error;
      result = data;
    } else if (body.action === "approve" || body.action === "reject") {
      const requestId = typeof body.requestId === "string" ? body.requestId : "";
      const responseNote = typeof body.responseNote === "string" ? body.responseNote.trim() : "";
      if (!UUID.test(requestId)) return NextResponse.json({ error: "取り下げ申請IDが正しくありません。" }, { status: 400 });
      if (responseNote.length > 1000) return NextResponse.json({ error: "回答は1000文字以内で入力してください。" }, { status: 400 });
      const { data, error } = await supabase.rpc("respond_to_lesson_withdrawal", {
        p_request_id: requestId,
        p_actor_performer_id: performer.id,
        p_approve: body.action === "approve",
        p_response_note: responseNote || null,
      });
      if (error) throw error;
      result = data;
    } else {
      return NextResponse.json({ error: "操作内容が正しくありません。" }, { status: 400 });
    }

    if (!result?.success) {
      return NextResponse.json({ error: result?.errorMessage ?? "取り下げ申請を処理できませんでした。" }, { status: 409 });
    }

    let notificationPending = false;
    try {
      await drainLineNotificationOutbox(supabase, 10);
    } catch (notificationError) {
      notificationPending = true;
      logSafeServerError("レッスン取り下げ申請通知エラー:", notificationError);
    }

    return NextResponse.json({ success: true, ...result, notificationPending }, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch (error) {
    logSafeServerError("レッスン取り下げ申請APIエラー:", error);
    return NextResponse.json({ error: "取り下げ申請を処理できませんでした。" }, { status: 500 });
  }
}
