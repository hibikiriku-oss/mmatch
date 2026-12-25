import type { SupabaseClient } from "@supabase/supabase-js";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

type FavoriteAlertEvent = {
  ownerUserId: string;
  itemId: string;
  itemKind: "performance_request" | "live_event" | "lesson_offer";
  title: string;
  area?: string | null;
  genres?: string[] | null;
  instruments?: string[] | null;
  requestType?: string | null;
};

type Conditions = {
  areas?: string[];
  genres?: string[];
  instruments?: string[];
  request_types?: string[];
};

function normalize(value: string) {
  return value.normalize("NFKC").trim().toLocaleLowerCase("ja-JP");
}

function intersects(selected: string[] | undefined, actual: string[]) {
  if (!Array.isArray(selected) || selected.length === 0) return true;
  if (actual.length === 0) return false;
  const values = new Set(actual.map(normalize));
  return selected.some((item) => values.has(normalize(item)));
}

function areaMatches(selected: string[] | undefined, actual: string | null | undefined) {
  if (!Array.isArray(selected) || selected.length === 0) return true;
  if (!actual) return false;
  const value = normalize(actual);
  return selected.some((item) => {
    const candidate = normalize(item);
    return candidate === value || value.includes(candidate) || candidate.includes(value);
  });
}

function hasAnyCondition(conditions: Conditions) {
  return Boolean(
    conditions.areas?.length ||
    conditions.genres?.length ||
    conditions.instruments?.length ||
    conditions.request_types?.length
  );
}

function matchesConditions(conditions: Conditions, event: FavoriteAlertEvent) {
  if (!hasAnyCondition(conditions)) return false;
  const eventType = event.itemKind === "lesson_offer"
    ? "lesson"
    : event.itemKind === "performance_request"
      ? (["live", "festival", "session"].includes(event.requestType ?? "") ? "live" : event.requestType === "rental" ? "rental" : "performer_request")
      : "live";
  return areaMatches(conditions.areas, event.area)
    && intersects(conditions.genres, event.genres ?? [])
    && intersects(conditions.instruments, event.instruments ?? [])
    && intersects(conditions.request_types, [eventType]);
}

/**
 * Called only after the source item has been committed. Notification failures
 * are intentionally isolated and must never roll back the item creation.
 * The event key is shared by favorite and condition matches so a recipient
 * receives one message even when both rules match the same item.
 */
export async function notifyFavoriteAndConditionMatches(
  supabase: SupabaseClient,
  event: FavoriteAlertEvent,
) {
  try {
    const [favoriteResult, settingsResult] = await Promise.all([
      supabase
        .from("favorites")
        .select("user_id")
        .eq("target_user_id", event.ownerUserId)
        .eq("notification_enabled", true),
      supabase
        .from("favorite_notification_settings")
        .select("user_id, conditions")
        .eq("enabled", true),
    ]);

    if (favoriteResult.error || settingsResult.error) {
      console.error("お気に入り通知対象取得エラー:", favoriteResult.error?.code ?? settingsResult.error?.code ?? "UNKNOWN");
      return { queued: 0 };
    }

    const favoriteRecipientIds = new Set<string>(
      (favoriteResult.data ?? []).map((row) => row.user_id as string),
    );
    const conditionRecipientIds = new Set<string>();
    const recipientIds = new Set<string>(favoriteRecipientIds);
    for (const row of settingsResult.data ?? []) {
      const conditions = (row.conditions ?? {}) as Conditions;
      if (matchesConditions(conditions, event)) {
        conditionRecipientIds.add(row.user_id as string);
        recipientIds.add(row.user_id as string);
      }
    }
    recipientIds.delete(event.ownerUserId);
    if (recipientIds.size === 0) return { queued: 0 };

    const { data: recipients, error: recipientsError } = await supabase
      .from("users")
      .select("id, line_user_id, user_type")
      .in("id", Array.from(recipientIds))
      .eq("account_status", "active")
      .not("line_user_id", "is", null);

    if (recipientsError) {
      console.error("お気に入り通知先確認エラー:", recipientsError.code ?? "UNKNOWN");
      return { queued: 0 };
    }

    const isLiveRequest = event.itemKind === "performance_request" && ["live", "festival", "session"].includes(event.requestType ?? "");
    const isRentalRequest = event.itemKind === "performance_request" && event.requestType === "rental";
    const eligibleRecipients = (recipients ?? []).filter((recipient) => {
      // 施設は他施設の募集案件ではなく、演奏者が登録したライブ・レッスン情報を条件通知の対象とします。
      if (
        event.itemKind === "performance_request" &&
        conditionRecipientIds.has(recipient.id) &&
        !favoriteRecipientIds.has(recipient.id) &&
        recipient.user_type === "facility"
      ) return false;
      return true;
    });

    const message = [
      event.itemKind === "lesson_offer" ? "新しいレッスン情報が登録されました。"
        : isRentalRequest ? "新しいレンタル案件が登録されました。"
        : event.itemKind === "live_event" || isLiveRequest ? "新しいライブ情報が登録されました。"
        : "新しい演奏者募集案件が登録されました。",
      event.title,
      event.area ? `エリア：${event.area}` : "",
      "MMatchを開いて詳細をご確認ください。",
      "https://liff.line.me/2011785381-9aiN7yAT",
    ].filter(Boolean).join("\n");

    let queued = 0;
    const recipientRows = eligibleRecipients;
    for (let offset = 0; offset < recipientRows.length; offset += 10) {
      await Promise.all(recipientRows.slice(offset, offset + 10).map(async (recipient) => {
        if (!recipient.line_user_id) return;
        const { data, error } = await supabase.rpc("enqueue_line_notification", {
          p_event_key: `favorite_new_item:${event.itemKind}:${event.itemId}:${recipient.id}`,
          p_recipient_line_user_id: recipient.line_user_id,
          p_text: message,
        });
        if (error) {
          console.error("お気に入り通知Outbox登録エラー:", error.code ?? "UNKNOWN");
        } else if (data === true) {
          queued += 1;
        }
      }));
    }
    if (queued > 0) {
      await drainLineNotificationOutbox(supabase, 5, { maxBatches: 2, maxDurationMs: 5_000 });
    }
    return { queued };
  } catch (error) {
    console.error("お気に入り通知処理エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return { queued: 0 };
  }
}
