import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient();
const noStore = { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache" };

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;

  const [{ data: settings, error: settingsError }, { data: logs, error: logsError }] = await Promise.all([
    supabase.from("app_maintenance_settings").select("is_enabled, message, updated_by_line_user_id, updated_at").eq("id", 1).single(),
    supabase.from("app_maintenance_audit_logs").select("admin_line_user_id, previous_is_enabled, new_is_enabled, previous_message, new_message, created_at").order("created_at", { ascending: false }).limit(30),
  ]);

  if (settingsError || !settings) {
    return NextResponse.json({ error: "メンテナンス設定を取得できません。Preview DBにマイグレーションが適用されているか確認してください。" }, { status: 503, headers: noStore });
  }
  if (logsError) return NextResponse.json({ error: "操作履歴を取得できません。" }, { status: 500, headers: noStore });

  return NextResponse.json({ settings, logs: logs ?? [] }, { headers: noStore });
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;

  const body = await request.json().catch(() => null) as { isEnabled?: unknown; message?: unknown } | null;
  if (!body || typeof body.isEnabled !== "boolean" || typeof body.message !== "string") {
    return NextResponse.json({ error: "設定内容が正しくありません。" }, { status: 400, headers: noStore });
  }
  const message = body.message.trim();
  if (!message || message.length > 1000) {
    return NextResponse.json({ error: "案内文は1〜1000文字で入力してください。" }, { status: 400, headers: noStore });
  }

  const { data, error } = await supabase.rpc("set_app_maintenance_settings", {
    p_is_enabled: body.isEnabled,
    p_message: message,
    p_admin_line_user_id: auth.userId,
  });
  if (error || !data) {
    console.error("メンテナンス設定保存エラー:", error?.code ?? "UNKNOWN");
    return NextResponse.json({ error: "設定を保存できません。Preview DBのマイグレーション適用状況を確認してください。" }, { status: 500, headers: noStore });
  }
  return NextResponse.json({ success: true, settings: data }, { headers: noStore });
}
