import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const defaults = {
  title: "登録申請を受け付けました",
  message: "現在、管理者による確認待ちです。承認されると、演奏マッチングの各機能をご利用いただけます",
  note: "承認されるまでは、募集・応募・メッセージなどの通常機能は利用できません。この画面を閉じても申請状態は保持されます",
};
const headers = { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache" };

function dbAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function GET() {
  try {
    const { data, error } = await dbAdmin()
      .from("lobby_content_settings")
      .select("title,message,note")
      .eq("id", 1)
      .maybeSingle();
    if (error) {
      console.error("Lobby content GET error:", { code: error.code });
      return NextResponse.json({ content: defaults, storageUnavailable: true }, { headers });
    }
    return NextResponse.json({ content: data ?? defaults }, { headers });
  } catch (error) {
    console.error("Lobby content GET error:", { name: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "承認画面の文言を取得できませんでした。" }, { status: 500, headers });
  }
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) {
    auth.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return auth.response;
  }
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "送信データの形式が正しくありません。" }, { status: 400, headers });
    }
    const input = body as Record<string, unknown>;
    const title = typeof input.title === "string" ? input.title.trim() : "";
    const message = typeof input.message === "string" ? input.message.trim() : "";
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (!title || !message || !note || title.length > 100 || message.length > 1000 || note.length > 1000) {
      return NextResponse.json({ error: "見出しは100文字以内、本文と補足は各1000文字以内で入力してください。" }, { status: 400, headers });
    }
    const { data, error } = await dbAdmin()
      .from("lobby_content_settings")
      .upsert({ id: 1, title, message, note, updated_at: new Date().toISOString(), updated_by_line_user_id: auth.userId }, { onConflict: "id" })
      .select("title,message,note,updated_at")
      .single();
    if (error || !data) throw error ?? new Error("No row returned");
    return NextResponse.json({ success: true, content: data }, { headers });
  } catch (error) {
    console.error("Lobby content PUT error:", { name: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "承認画面の文言を保存できませんでした。" }, { status: 500, headers });
  }
}
