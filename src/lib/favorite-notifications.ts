import type { SupabaseClient } from "@supabase/supabase-js";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

const FALLBACK_LIFF_URL = "https://liff.line.me/2011785381-9aiN7yAT";

/**
 * Keep notification links inside the environment that generated the message.
 * Vercel provides a branch URL for Preview and the project's production URL
 * for Production. VERCEL_URL is a deployment-specific fallback.
 */
function getFavoriteNotificationUrl() {
  const host = process.env.VERCEL_ENV === "production"
    ? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL
    : process.env.VERCEL_BRANCH_URL ?? process.env.VERCEL_URL;
  return host ? `https://${host}` : FALLBACK_LIFF_URL;
}

function buildFavoriteFlexMessage(heading: string, title: string, area?: string | null) {
  const contents: Record<string, unknown>[] = [
    { type: "text", text: heading, weight: "bold", size: "md", wrap: true, color: "#29243A" },
    { type: "separator", margin: "md", color: "#E8E5EF" },
    { type: "text", text: title, weight: "bold", size: "lg", wrap: true, color: "#29243A", margin: "md" },
  ];
  if (area) {
    contents.push({ type: "text", text: `エリア：${area}`, size: "sm", color: "#77717F", wrap: true, margin: "sm" });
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
      body: { type: "box", layout: "vertical", spacing: "md", contents },
      footer: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [{
          type: "button",
          style: "primary",
          color: "#51416F",
          height: "md",
          action: { type: "uri", label: "詳細を確認する", uri: getFavoriteNotificationUrl() },
        }],
      },
    },
  }];
}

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

    const heading = event.itemKind === "lesson_offer" ? "新しいレッスン情報が登録されました。"
      : isRentalRequest ? "新しいレンタル案件が登録されました。"
      : event.itemKind === "live_event" || isLiveRequest ? "新しいライブ情報が登録されました。"
      : "新しい演奏者募集案件が登録されました。";
    const messages = buildFavoriteFlexMessage(heading, event.title, event.area);

    let queued = 0;
    const recipientRows = eligibleRecipients;
    for (let offset = 0; offset < recipientRows.length; offset += 10) {
      await Promise.all(recipientRows.slice(offset, offset + 10).map(async (recipient) => {
        if (!recipient.line_user_id) return;
        const { data, error } = await supabase.rpc("enqueue_line_messages_notification", {
          p_event_key: `favorite_new_item:${event.itemKind}:${event.itemId}:${recipient.id}`,
          p_recipient_line_user_id: recipient.line_user_id,
          p_messages: messages,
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


type ProfileMatchSnapshot = {
  area?: string | null;
  areas?: string[] | null;
  genres?: string[] | null;
  instruments?: string[] | null;
  facilityType?: string | null;
};

function profileMatchesConditions(conditions: Conditions, profile: ProfileMatchSnapshot, profileKind: "performer" | "facility") {
  const actualAreas = profileKind === "performer"
    ? (profile.areas?.length ? profile.areas : profile.area ? [profile.area] : [])
    : (profile.area ? [profile.area] : []);
  const hasProfileCondition = Boolean(
    conditions.areas?.length ||
    (profileKind === "performer" && (conditions.genres?.length || conditions.instruments?.length))
  );
  if (!hasProfileCondition) return false;
  const areaMatch = !conditions.areas?.length || actualAreas.some((area) => areaMatches(conditions.areas, area));
  if (!areaMatch) return false;
  if (profileKind === "facility") return true;
  return intersects(conditions.genres, profile.genres ?? [])
    && intersects(conditions.instruments, profile.instruments ?? []);
}

function stableProfileFingerprint(profile: ProfileMatchSnapshot, profileKind: "performer" | "facility") {
  const source = JSON.stringify({
    kind: profileKind,
    areas: [...(profile.areas?.length ? profile.areas : profile.area ? [profile.area] : [])].map(normalize).sort(),
    genres: [...(profile.genres ?? [])].map(normalize).sort(),
    instruments: [...(profile.instruments ?? [])].map(normalize).sort(),
    facilityType: profile.facilityType ? normalize(profile.facilityType) : "",
  });
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Profile edits notify condition subscribers only when the new profile
 * changes from non-matching to matching. Ordinary favorites are not notified
 * for profile text edits. The profile fingerprint makes retries idempotent.
 */
export async function notifyNewProfileConditionMatches(
  supabase: SupabaseClient,
  input: {
    ownerUserId: string;
    profileKind: "performer" | "facility";
    before: ProfileMatchSnapshot;
    after: ProfileMatchSnapshot;
  },
) {
  try {
    const { data: settings, error: settingsError } = await supabase
      .from("favorite_notification_settings")
      .select("user_id, conditions")
      .eq("enabled", true);
    if (settingsError) {
      console.error("プロフィール条件通知対象取得エラー:", settingsError.code ?? "UNKNOWN");
      return { queued: 0 };
    }
    const recipientIds = (settings ?? [])
      .filter((row) => {
        const conditions = (row.conditions ?? {}) as Conditions;
        return !profileMatchesConditions(conditions, input.before, input.profileKind)
          && profileMatchesConditions(conditions, input.after, input.profileKind);
      })
      .map((row) => row.user_id as string)
      .filter((id) => id !== input.ownerUserId);
    if (!recipientIds.length) return { queued: 0 };

    const { data: recipients, error: recipientsError } = await supabase
      .from("users")
      .select("id, line_user_id")
      .in("id", recipientIds)
      .eq("account_status", "active")
      .not("line_user_id", "is", null);
    if (recipientsError) {
      console.error("プロフィール条件通知先確認エラー:", recipientsError.code ?? "UNKNOWN");
      return { queued: 0 };
    }

    const fingerprint = stableProfileFingerprint(input.after, input.profileKind);
    let queued = 0;
    for (const recipient of recipients ?? []) {
      if (!recipient.line_user_id) continue;
      const heading = input.profileKind === "performer"
        ? "条件に合う演奏者プロフィールが更新されました。"
        : "条件に合う施設プロフィールが更新されました。";
      const { data, error } = await supabase.rpc("enqueue_line_messages_notification", {
        p_event_key: `favorite_profile_match:${input.profileKind}:${input.ownerUserId}:${fingerprint}:${recipient.id}`,
        p_recipient_line_user_id: recipient.line_user_id,
        p_messages: buildFavoriteFlexMessage(heading, "プロフィールを確認できます。"),
      });
      if (error) console.error("プロフィール条件通知Outbox登録エラー:", error.code ?? "UNKNOWN");
      else if (data === true) queued += 1;
    }
    if (queued > 0) await drainLineNotificationOutbox(supabase, 5, { maxBatches: 2, maxDurationMs: 5_000 });
    return { queued };
  } catch (error) {
    console.error("プロフィール条件通知処理エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return { queued: 0 };
  }
}
