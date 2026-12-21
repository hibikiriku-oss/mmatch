import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type DueEvent = {
  id: string;
  host_performer_id: string;
  min_participants: number;
  live_event_participants: { status: string }[] | null;
};

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error("ライブ募集の自動終了処理: CRON_SECRET is missing");
    return NextResponse.json({ error: "自動終了処理の設定がありません" }, { status: 500 });
  }
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "認証に失敗しました" }, { status: 401 });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("ライブ募集の自動終了処理: Supabase environment is missing");
    return NextResponse.json({ error: "データベースの設定がありません" }, { status: 500 });
  }

  try {
    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("live_events")
      .select("id,host_performer_id,min_participants,live_event_participants(status)")
      .eq("status", "open")
      .lte("application_deadline", now)
      .order("application_deadline", { ascending: true })
      .limit(500);

    if (error) throw error;

    let checkedCount = 0;
    let cancelledCount = 0;
    let closedCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    for (const event of (data || []) as unknown as DueEvent[]) {
      checkedCount++;
      const confirmedCount = (event.live_event_participants || [])
        .filter((participant) => participant.status === "confirmed").length;

      // Minimum met: close the application window in the listing state so this
      // expired event is removed from future cron batches. The closed event remains
      // visible in the public list, but join_live_event can no longer accept entries.
      if (confirmedCount >= event.min_participants) {
        const { data: closedEvent, error: closeError } = await supabase
          .from("live_events")
          .update({ status: "closed" })
          .eq("id", event.id)
          .eq("status", "open")
          .lte("application_deadline", now)
          .select("id")
          .maybeSingle();

        if (closeError) {
          errorCount++;
          console.error("ライブ募集の締切処理エラー:", closeError.message);
        } else if (closedEvent) {
          closedCount++;
        } else {
          // Another request may have changed the event after the candidate query.
          skippedCount++;
        }
        continue;
      }

      const { data: rpcData, error: rpcError } = await supabase.rpc("cancel_live_event", {
        p_event_id: event.id,
        p_host_performer_id: event.host_performer_id,
      });

      if (rpcError) {
        errorCount++;
        console.error("ライブ募集の自動中止RPCエラー:", rpcError.message);
        continue;
      }

      const result = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (!result?.success) {
        // Another request may have cancelled the event after the candidate query.
        if (result?.result_code === "not_cancellable" || result?.result_code === "not_found") {
          skippedCount++;
        } else {
          errorCount++;
          console.error("ライブ募集の自動中止に失敗しました:", result?.result_code || "unknown");
        }
        continue;
      }
      cancelledCount++;
    }

    const { data: settlementData, error: settlementError } = await supabase.rpc("finalize_due_live_events", { p_limit: 100 });
    if (settlementError) throw settlementError;
    const settlement = (settlementData || {}) as {
      processed_count?: number;
      settled_count?: number;
      cancelled_count?: number;
      error_count?: number;
    };

    return NextResponse.json({
      success: errorCount === 0 && Number(settlement.error_count ?? 0) === 0,
      checkedCount,
      cancelledCount,
      closedCount,
      skippedCount,
      errorCount,
      settlementProcessedCount: Number(settlement.processed_count ?? 0),
      settlementCount: Number(settlement.settled_count ?? 0),
      settlementCancelledCount: Number(settlement.cancelled_count ?? 0),
      settlementErrorCount: Number(settlement.error_count ?? 0),
      checkedAt: now,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("ライブ募集の自動終了処理エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "ライブ募集の自動終了に失敗しました" }, { status: 500 });
  }
}
