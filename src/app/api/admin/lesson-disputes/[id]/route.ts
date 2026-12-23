import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient(undefined) as any;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS = ["started", "note", "hold", "incomplete", "completed"] as const;

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin(request);
    if (!auth.authorized) return auth.response;
    const { id } = await context.params;
    if (!UUID.test(id)) return NextResponse.json({ error: "案件IDが不正です。" }, { status: 400 });
    const body = await request.json().catch(() => null);
    const actionType = body && typeof body === "object" && !Array.isArray(body) ? body.actionType : null;
    const note = body && typeof body === "object" && !Array.isArray(body) && typeof body.note === "string" ? body.note.trim() : "";
    if (!ACTIONS.includes(actionType) || !note || note.length > 2000) {
      return NextResponse.json({ error: "操作内容と記録内容を確認してください。" }, { status: 400 });
    }
    const { data, error } = await supabase.rpc("manage_lesson_completion_dispute_case", {
      p_case_id: id,
      p_admin_line_user_id: auth.userId,
      p_action_type: actionType,
      p_note: note,
    });
    if (error) {
      const message = error.message ?? "";
      if (message.includes("対応中ではありません")) {
        return NextResponse.json({ error: "この案件は既に対応済みです。" }, { status: 409 });
      }
      if (message.includes("見つかりません") || message.includes("不正")) {
        return NextResponse.json({ error: "対象の案件または入力内容を確認してください。" }, { status: 400 });
      }
      console.error("レッスン異議申し立て管理RPCエラー:", error.code ?? error.name);
      return NextResponse.json({ error: "案件を更新できませんでした。" }, { status: 500 });
    }
    if (actionType === "completed") {
      try { await drainLineNotificationOutbox(supabase, 5); }
      catch (notificationError) {
        console.error("管理者完了確定通知Outbox処理エラー:", notificationError instanceof Error ? notificationError.name : "UNKNOWN");
      }
    }
    return NextResponse.json({ success: true, result: data }, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
  } catch (error) {
    console.error("レッスン異議申し立て管理APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "案件を更新できませんでした。" }, { status: 500 });
  }
}
