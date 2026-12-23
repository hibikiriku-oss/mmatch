import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret) return NextResponse.json({ error: "CRON_SECRETが設定されていません。" }, { status: 500 });
    if (request.headers.get("authorization") !== `Bearer ${secret}`) {
      return NextResponse.json({ error: "認証に失敗しました。" }, { status: 401 });
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return NextResponse.json({ error: "Supabaseの設定がありません。" }, { status: 500 });

    const supabase = createClient(url, key);
    const { data, error } = await supabase.rpc("auto_complete_lessons");
    if (error) {
      console.error("レッスン自動完了RPCエラー:", error.code ?? error.name);
      return NextResponse.json({ error: "レッスン自動完了に失敗しました。" }, { status: 500 });
    }
    const { data: rows, error: claimError } = await supabase.rpc("claim_line_notification_outbox", { p_limit: 5 });
    let sent = 0;
    let retried = 0;
    if (!claimError) {
      // The shared outbox cron performs actual LINE delivery; this endpoint only enqueues
      // completion notices transactionally and leaves delivery to that existing worker.
      const claimed = Array.isArray(rows) ? rows.length : 0;
      return NextResponse.json({ success: true, completedCount: data ?? 0, outboxClaimed: claimed, deliveryDeferred: true });
    }
    return NextResponse.json({ success: true, completedCount: data ?? 0, deliveryDeferred: true });
  } catch (error) {
    console.error("レッスン自動完了APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "レッスン自動完了に失敗しました。" }, { status: 500 });
  }
}
