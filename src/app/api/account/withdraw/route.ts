import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
import { enforceUserRestriction } from "@/lib/user-restrictions";

const supabase = createLazySupabaseClient(undefined);

export async function POST(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization");
    const idToken = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";

    if (!idToken) {
      return NextResponse.json(
        { error: "認証情報がありません" },
        { status: 401 }
      );
    }

    const verified = await verifyLineIdToken(idToken);
    if (!verified?.userId) {
      return NextResponse.json(
        { error: "本人確認に失敗しました" },
        { status: 401 }
      );
    }

    const { data: targetUser, error: targetUserError } = await supabase.from("users").select("id").eq("line_user_id", verified.userId).maybeSingle();
    if (targetUserError || !targetUser) return NextResponse.json({ error: "ユーザー情報が見つかりません" }, { status: 404 });
    const restriction = await enforceUserRestriction(targetUser.id, "full");
    if (restriction) return restriction;

    // 管理者LINE IDは一般ユーザーの退会対象にしない。
    const adminLineUserId = process.env.ADMIN_LINE_USER_ID?.trim();

    if (adminLineUserId && verified.userId === adminLineUserId) {
      return NextResponse.json(
        { error: "管理者アカウントは退会できません" },
        { status: 403 }
      );
    }

    const { data, error } = await supabase.rpc(
      "withdraw_user_account_with_notification_outbox",
      { p_line_user_id: verified.userId }
    );

    if (error) {
      console.error("退会処理エラー:", error.code ?? "UNKNOWN");
      const databaseMessage =
        typeof error.message === "string" ? error.message : "";
      const blockerPrefix = "WITHDRAWAL_BLOCKED:";
      const blockerIndex = databaseMessage.indexOf(blockerPrefix);
      const safeBlockerMessage = blockerIndex >= 0
        ? databaseMessage.slice(blockerIndex + blockerPrefix.length).split("\n")[0].trim()
        : null;
      return NextResponse.json(
        {
          error: safeBlockerMessage ||
            "退会処理を完了できませんでした。未処理の取引がないことを確認して再度お試しください。",
        },
        { status: 409 }
      );
    }

    if (!data?.success) {
      return NextResponse.json(
        { error: "退会処理が完了しませんでした" },
        { status: 500 }
      );
    }

    // 退会・返金と通知Outbox登録はwrapper RPC内で同一transactionに確定済み。
    const delivery = await drainLineNotificationOutbox(supabase, 100);

    return NextResponse.json({
      success: true,
      cancelledMatchCount: data.cancelledMatchCount ?? 0,
      notificationSent: delivery.sent,
      notificationFailed: delivery.retried + delivery.failedToRecord,
    });
  } catch (error) {
    logSafeServerError("退会APIエラー:", error);
    return NextResponse.json(
      { error: "退会処理中にエラーが発生しました" },
      { status: 500 }
    );
  }
}
