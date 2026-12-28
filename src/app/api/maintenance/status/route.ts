import { NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient();

export async function GET() {
  try {
    const { data, error } = await supabase
      .from("app_maintenance_settings")
      .select("is_enabled, message, updated_at")
      .eq("id", 1)
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: "メンテナンス状態を確認できません。" },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      { isEnabled: data.is_enabled, message: data.message, updatedAt: data.updated_at },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { error: "メンテナンス状態を確認できません。" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
