
import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

const supabase = createLazySupabaseClient(undefined);

type RouteContext = {
  params: Promise<{ id: string }>;
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function getCurrentPerformer(lineUserId: string) {
  const { data: user, error: userError } = await supabase
    .from("users")
    .select("id")
    .eq("line_user_id", lineUserId)
    .eq("account_status", "active")
    .maybeSingle();

  if (userError) {
    throw new Error(`ユーザー取得エラー: ${userError.message}`);
  }

  if (!user) return null;

  const { data: performer, error: performerError } = await supabase
    .from("performers")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (performerError) {
    throw new Error(
      `演奏者プロフィール取得エラー: ${performerError.message}`
    );
  }

  return performer ? { ...performer, userId: user.id } : null;
}

export async function POST(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const { id } = await context.params;

    if (!uuidPattern.test(id)) {
      return NextResponse.json(
        { error: "レッスン募集IDが正しくありません" },
        { status: 400 }
      );
    }

    const authorization = request.headers.get("authorization");
    const idToken = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";

    if (!idToken) {
      return NextResponse.json(
        { error: "LINEの本人確認情報がありません。再ログインしてください。" },
        { status: 401 }
      );
    }

    const verified = await verifyLineIdToken(idToken);

    if (!verified?.userId) {
      return NextResponse.json(
        { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
        { status: 401 }
      );
    }

    const performer = await getCurrentPerformer(verified.userId);

    if (!performer) {
      return NextResponse.json(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 403 }
      );
    }

    const restriction = await enforceUserRestriction(performer.userId, "full");
    if (restriction) return restriction;

    const { data, error } = await supabase.rpc(
      "withdraw_lesson_offer",
      {
        p_lesson_offer_id: id,
        p_performer_id: performer.id,
      }
    );

    if (error) {
      logSafeServerError("レッスン募集取り下げRPCエラー:", error);

      return NextResponse.json(
        { error: "レッスン募集の取り下げに失敗しました" },
        { status: 409 }
      );
    }

    if (!data?.success) {
      return NextResponse.json(
        {
          error:
            data?.errorMessage ??
            "募集を取り下げできませんでした",
        },
        { status: 409 }
      );
    }

    // DBトランザクション内で登録された通知Outboxを配信する。
    // 配信に失敗した通知は既存のOutbox再試行処理に委ねる。
    let notificationPending = false;

    try {
      await drainLineNotificationOutbox(supabase, 20);
    } catch (notificationError) {
      notificationPending = true;
      logSafeServerError("レッスン募集取り下げ通知配信エラー:", notificationError);
    }

    return NextResponse.json({
      success: true,
      alreadyWithdrawn: data.already_withdrawn ?? false,
      rejectedCount: data.rejected_count ?? 0,
      cancelledCount: data.cancelled_count ?? 0,
      refundTotal: data.refund_total ?? 0,
      notificationPending,
    });
  } catch (error) {
    logSafeServerError("レッスン募集取り下げAPIエラー:", error);

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
