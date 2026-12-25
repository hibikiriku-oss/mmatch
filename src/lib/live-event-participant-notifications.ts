import type { SupabaseClient } from "@supabase/supabase-js";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

function getLiveEventUrl(eventId: string) {
  const host = process.env.VERCEL_ENV === "production"
    ? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL
    : process.env.VERCEL_BRANCH_URL ?? process.env.VERCEL_URL;
  return host
    ? `https://${host}/performer/live-events/${eventId}`
    : "https://liff.line.me/2011785381-9aiN7yAT";
}

function buildThresholdMessage(heading: string, title: string, eventId: string) {
  const url = getLiveEventUrl(eventId);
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
    if (participantCount > Number(event.min_participants)) {
      thresholds.push({
        key: "minimum_exceeded",
        heading: "観客の申し込みが最低参加人数を超えました。",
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

    let queued = 0;
    for (const threshold of thresholds) {
      const { data, error } = await supabase.rpc("enqueue_line_messages_notification", {
        p_event_key: `live_event_participant_threshold:${eventId}:${threshold.key}`,
        p_recipient_line_user_id: host.line_user_id,
        p_messages: buildThresholdMessage(threshold.heading, event.title || "ライブ募集", eventId),
      });
      if (error) {
        console.error("ライブ参加人数通知Outbox登録エラー:", error.code ?? "UNKNOWN");
      } else if (data === true) {
        queued += 1;
      }
    }
    if (queued > 0) {
      await drainLineNotificationOutbox(supabase, 5, { maxBatches: 2, maxDurationMs: 5_000 });
    }
    return { queued };
  } catch (error) {
    console.error("ライブ参加人数通知処理エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return { queued: 0 };
  }
}
