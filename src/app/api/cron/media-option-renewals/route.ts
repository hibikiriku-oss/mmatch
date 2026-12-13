import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "認証に失敗しました" }, { status: 401 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    return NextResponse.json({ error: "データベース設定がありません" }, { status: 500 });
  }

  try {
    const supabase = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await supabase.rpc("process_due_media_option_renewals", {
      p_limit: 100,
    });
    if (error || !data?.success) {
      console.error("メディアオプション更新処理エラー:", error?.code ?? "UNKNOWN");
      return NextResponse.json({ error: "更新処理に失敗しました" }, { status: 500 });
    }
    return NextResponse.json(data);
  } catch (error) {
    console.error("メディアオプション更新処理例外:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "サーバーエラーが発生しました" }, { status: 500 });
  }
}
