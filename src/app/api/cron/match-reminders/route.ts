import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "認証に失敗しました" }, { status: 401 });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: "データベースの設定がありません" }, { status: 500 });

  try {
    const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.rpc("enqueue_due_match_reminders", { p_now: new Date().toISOString(), p_limit: 500 });
    if (error) throw error;
    const summary = Array.isArray(data) ? data[0] : data;
    const delivery = await drainLineNotificationOutbox(supabase, 5, {
      batchLimit: 5, maxBatches: 8, maxDurationMs: 45_000,
    });
    const success = !delivery.claimError && delivery.failedToRecord === 0;
    return NextResponse.json({
      success,
      queuedCount: Number(summary?.queued_count ?? 0),
      skippedCount: Number(summary?.skipped_count ?? 0),
      delivery,
      checkedAt: new Date().toISOString(),
    }, { status: success ? 200 : 500, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("マッチング当日リマインド処理エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "リマインド処理に失敗しました。" }, { status: 500 });
  }
}
