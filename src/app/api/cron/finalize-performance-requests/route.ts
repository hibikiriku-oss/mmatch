import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "認証に失敗しました" }, { status: 401 });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return NextResponse.json({ error: "データベースの設定がありません" }, { status: 500 });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await supabase.rpc("finalize_expired_event_requests", {
    p_limit: 500,
  });
  if (error) {
    console.error("イベント・セッション募集期限処理RPCエラー:", {
      code: error.code ?? null,
      name: error.name ?? null,
    });
    return NextResponse.json({ error: "募集期限の処理に失敗しました" }, { status: 500 });
  }

  const result = Array.isArray(data) ? data[0] : data;
  const notifications = await drainLineNotificationOutbox(supabase, 20, {
    batchLimit: 20,
    maxBatches: 5,
    maxDurationMs: 45_000,
  });
  const success = Number(result?.error_count ?? 0) === 0 &&
    !notifications.claimError && notifications.failedToRecord === 0;

  return NextResponse.json({
    success,
    processedCount: Number(result?.processed_count ?? 0),
    cancelledCount: Number(result?.cancelled_count ?? 0),
    closedCount: Number(result?.closed_count ?? 0),
    errorCount: Number(result?.error_count ?? 0),
    notificationDelivery: notifications,
    checkedAt: new Date().toISOString(),
  }, { status: success ? 200 : 500 });
}
