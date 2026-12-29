import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueLineMessagesNotification } from "@/lib/line-notification-outbox";

async function getLiveEventUrl(supabase: SupabaseClient, eventId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("line_mini_app_settings")
    .select("liff_id")
    .eq("id", 1)
    .maybeSingle();

  if (error) {
    console.error("ライブ通知のLIFF設定取得エラー:", error.code ?? "UNKNOWN");
    return null;
  }

  const liffId = typeof data?.liff_id === "string" ? data.liff_id.trim() : "";
  if (!/^\\d+-[A-Za-z0-9_-]+$/.test(liffId)) return null;
  return `https://miniapp.line.me/${liffId}/performer/live-events/${eventId}`;
}

function buildThresholdMessage(heading: string, title: string, url: string | null) {
  if (!url) {
    return [{
      type: "text",
      text: `${heading}\nライブ「${title}」について、MMatchのライブ募集画面から詳細をご確認ください。`,
    }];
  }

  return [{
    type: "flex",
    altText: `${heading} ${title}`,
    contents: {
      type: "bubble",
      size: "mega",
      header: {
        type: "box",
        layout: "vertical",
        backgroundColor: "#51416F",
        paddingAll: "15px",
        contents: [{ type: "text", text: "MMatch お知らせ", color: "#FFFFFF", weight: "bold", size: "sm" }],
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        contents: [
          { type: "text", text: heading, weight: "bold", size: "md", wrap: true, color: "#29243A" },
          { type: "separator", margin: "md", color: "#E8E5EF" },
          { type: "text", text: title, weight: "bold", size: "lg", wrap: true, color: "#29243A", margin: "md" },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [{
          type: "button",
          style: "primary",
          color: "#51416F",
          height: "md",
          action: { type: "uri", label: "詳細を確認する", uri: url },
        }],
      },
    },
  }];
}
/**
 * Queue one-time host notifications after a confirmed audience application.
 * The Outbox event keys make retries and concurrent joins idempotent.
 */
export async function notifyLiveEventParticipantThresholds(
  supabase: SupabaseClient,
  eventId: string,
) {
  try {
    const { data: event, error: eventError } = await supabase
      .from("live_events")
      .select("id,title,min_participants,capacity,host_performer_id")
      .eq("id", eventId)
      .maybeSingle();
    if (eventError || !event) {
      if (eventError) console.error("ライブ参加人数通知の案件取得エラー:", eventError.code ?? "UNKNOWN");
      return { queued: 0 };
    }

    const [{ count, error: countError }, { data: performer, error: performerError }] = await Promise.all([
      supabase
        .from("live_event_participants")
        .select("id", { count: "exact", head: true })
        .eq("live_event_id", eventId)
        .eq("status", "confirmed"),
      supabase
        .from("performers")
        .select("user_id")
        .eq("id", event.host_performer_id)
        .maybeSingle(),
    ]);
    if (countError || performerError || !performer?.user_id) {
      console.error("ライブ参加人数通知の集計エラー:", countError?.code ?? performerError?.code ?? "UNKNOWN");
      return { queued: 0 };
    }

    const participantCount = count ?? 0;
    const thresholds: { key: string; heading: string }[] = [];
    if (participantCount >= Number(event.min_participants)) {
      thresholds.push({
        key: "minimum_met",
        heading: "観客の申し込みが最低参加人数に達しました。",
      });
    }
    if (participantCount >= Number(event.capacity)) {
      thresholds.push({
        key: "capacity_reached",
        heading: "観客の申し込みが定員に達しました。",
      });
    }
    if (!thresholds.length) return { queued: 0 };

    const { data: host, error: hostError } = await supabase
      .from("users")
      .select("id,line_user_id")
      .eq("id", performer.user_id)
      .eq("account_status", "active")
      .maybeSingle();
    if (hostError || !host?.line_user_id) return { queued: 0 };

    const url = await getLiveEventUrl(supabase, eventId);
    let queued = 0;
    for (const threshold of thresholds) {
      const result = await enqueueLineMessagesNotification(
        supabase,
        `live_event_participant_threshold:${eventId}:${threshold.key}`,
        host.line_user_id,
        buildThresholdMessage(threshold.heading, event.title || "ライブ募集", url),
      );
      if (result.queued) queued += 1;
    }
    return { queued };
  } catch (error) {
    console.error("ライブ参加人数通知処理エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return { queued: 0 };
  }
}
