import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueLineNotification } from "@/lib/line-notification-outbox";

/**
 * Queue a minimal administrator alert. Notification delivery must never turn
 * a successfully persisted user action into an API failure.
 */
export async function notifyAdminActionRequired(
  supabase: SupabaseClient,
  eventKey: string,
  message: string,
): Promise<void> {
  const adminLineUserId = process.env.ADMIN_LINE_USER_ID;
  if (!adminLineUserId) {
    console.error("管理者通知先が未設定です:", "ADMIN_LINE_USER_ID_MISSING");
    return;
  }
  try {
    const result = await enqueueLineNotification(
      supabase,
      eventKey,
      adminLineUserId,
      message.slice(0, 900),
    );
    if (!result.queued) {
      console.error("管理者通知をOutboxへ登録できませんでした:", "ADMIN_ALERT_NOT_QUEUED");
    }
  } catch (error) {
    console.error("管理者通知処理エラー:", error instanceof Error ? error.name : "UNKNOWN");
  }
}
