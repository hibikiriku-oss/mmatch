import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient(undefined);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
    if (!token) return NextResponse.json({ error: "LINEの本人確認情報がありません。" }, { status: 401 });
    const verified = await verifyLineIdToken(token);
    if (!verified?.userId) return NextResponse.json({ error: "LINEの本人確認に失敗しました。" }, { status: 401 });

    const { id } = await context.params;
    if (!UUID.test(id)) return NextResponse.json({ error: "レッスン応募IDが不正です。" }, { status: 400 });
    const body = await request.json().catch(() => null);
    const reason = body && typeof body === "object" && !Array.isArray(body) && typeof body.reason === "string"
      ? body.reason.trim() : "";
    if (!reason || reason.length > 2000) {
      return NextResponse.json({ error: "異議申し立て理由は1〜2000文字で入力してください。" }, { status: 400 });
    }

    const { data: user, error: userError } = await supabase
      .from("users").select("id").eq("line_user_id", verified.userId).eq("account_status", "active").maybeSingle();
    if (userError) throw userError;
    if (!user) return NextResponse.json({ error: "有効なユーザーが見つかりません。" }, { status: 403 });

    const restriction = await enforceUserRestriction(user.id, "full");
    if (restriction) return restriction;

    const { data: performer, error: performerError } = await supabase
      .from("performers").select("id").eq("user_id", user.id).maybeSingle();
    if (performerError) throw performerError;
    if (!performer) return NextResponse.json({ error: "演奏者プロフィールが見つかりません。" }, { status: 403 });

    const { data, error } = await supabase.rpc("report_lesson_completion_dispute", {
      p_lesson_application_id: id,
      p_actor_performer_id: performer.id,
      p_reason: reason,
    });
    if (error) {
      console.error("レッスン異議申し立てRPCエラー:", error.code ?? error.name);
      return NextResponse.json({ error: "異議申し立てを登録できませんでした。" }, { status: 409 });
    }
    if (!data?.success) return NextResponse.json({ error: data?.errorMessage ?? "異議申し立てできませんでした。" }, { status: 409 });
    try { await drainLineNotificationOutbox(supabase, 5); }
    catch (notificationError) {
      console.error("異議申し立て通知Outbox処理エラー:", notificationError instanceof Error ? notificationError.name : "UNKNOWN");
    }
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
  } catch (error) {
    console.error("レッスン異議申し立てAPIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "異議申し立てを登録できませんでした。" }, { status: 500 });
  }
}
