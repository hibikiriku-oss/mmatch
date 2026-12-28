
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  isSameOriginRequest,
  logProxyOperation,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

import { enforceAdminRoleForRequest } from "@/lib/admin-role-context";
const supabase = createLazySupabaseClient(undefined);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: NextRequest,
  context: {
    params: Promise<{
      id: string;
    }>;
  }
) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "facility");
    if (adminRoleResponse) return adminRoleResponse;
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    // 無効な代理セッションCookieがある場合は拒否する
    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    let userId: string;

    if (proxyContext) {
      if (proxyContext.targetRole !== "facility") {
        return NextResponse.json(
          { error: "施設アカウントで操作してください。" },
          { status: 403 }
        );
      }

      if (!isSameOriginRequest(request)) {
        return NextResponse.json(
          { error: "不正なリクエストです。" },
          { status: 403 }
        );
      }

      userId = proxyContext.targetUserId;
    } else {
      const authorization = request.headers.get("authorization");
      const idToken =
        authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";

      if (!idToken) {
        return NextResponse.json(
          {
            error:
              "LINEの本人確認情報がありません。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return NextResponse.json(
          {
            error:
              "LINEの本人確認に失敗しました。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        console.error(
          "ユーザー取得エラー:",
          userError?.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    const restriction = await enforceUserRestriction(userId, "full");
    if (restriction) return restriction;

    const { id: matchId } = await context.params;

    if (!UUID_PATTERN.test(matchId)) {
      return NextResponse.json(
        { error: "マッチングIDが不正です" },
        { status: 400 }
      );
    }

    const { data: facility, error: facilityError } =
      await supabase
        .from("facilities")
        .select("id, name")
        .eq("user_id", userId)
        .single();

    if (facilityError || !facility) {
      console.error(
        "施設取得エラー:",
        facilityError?.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        { error: "施設プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    const { data: match, error: matchError } = await supabase
      .from("matches")
      .select(`
        id,
        request_id,
        performer_id,
        status,
        performance_status,
        completed_at,
        completion_disputed_at,
        performance_requests!inner (
          id,
          title,
          performance_date,
          start_time,
          end_time,
          facility_id
        ),
        performers (
          id,
          name,
          user_id
        )
      `)
      .eq("id", matchId)
      .eq("performance_requests.facility_id", facility.id)
      .single();

    if (matchError || !match) {
      console.error(
        "マッチング取得エラー:",
        matchError?.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        {
          error:
            "マッチング情報が見つからないか、キャンセルする権限がありません",
        },
        { status: 404 }
      );
    }

    if (match.completion_disputed_at) {
      return NextResponse.json(
        {
          error:
            "異議申し立ての対応が完了するまでキャンセルできません",
        },
        { status: 409 }
      );
    }

    if (
      match.status === "cancelled" ||
      match.performance_status === "cancelled"
    ) {
      return NextResponse.json(
        { error: "このマッチングはすでにキャンセルされています" },
        { status: 400 }
      );
    }

    if (
      match.performance_status === "completed" ||
      match.completed_at
    ) {
      return NextResponse.json(
        { error: "演奏完了後のマッチングはキャンセルできません" },
        { status: 400 }
      );
    }

    if (match.status !== "active") {
      return NextResponse.json(
        { error: "このマッチングは現在キャンセルできません" },
        { status: 400 }
      );
    }

    const { data: cancelResult, error: cancelError } =
      await supabase.rpc(
        "cancel_match_with_notification_outbox",
        {
          p_match_id: matchId,
          p_facility_id: facility.id,
          p_actor_user_id: userId,
          p_actor_role: "facility",
        }
      );

    if (cancelError) {
      console.error(
        "キャンセル処理RPCエラー:",
        cancelError.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        { error: "キャンセル処理に失敗しました" },
        { status: 500 }
      );
    }

    const result = cancelResult as {
      success?: boolean;
      errorMessage?: string | null;
      refundAmount?: number;
      refundPendingAmount?: number;
      refundPending?: boolean;
      balanceAfter?: number | null;
      matchId?: string;
    } | null;

    if (!result?.success) {
      const errorMessage =
        result?.errorMessage ||
        "マッチングをキャンセルできませんでした";

      const status = errorMessage.includes("異議申し立て")
        ? 409
        : 400;

      return NextResponse.json(
        { error: errorMessage },
        { status }
      );
    }

    // キャンセル処理はDB側ですでに確定している
    // 代理操作の場合は確定後に操作履歴を記録する
    let auditLogWarning: string | undefined;

    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "facility_match_cancelled",
        {
          matchId,
          refundAmount: result.refundAmount ?? 0,
          refundPendingAmount: result.refundPendingAmount ?? 0,
        }
      );

      if (!audit.success) {
        auditLogWarning =
          "キャンセルは完了しましたが、操作履歴の保存に失敗しました。再度キャンセル操作を行わないでください。";
      }
    }

    // Cancellation and Outbox insertion have already committed atomically in the RPC.
    const notificationDelivery = await drainLineNotificationOutbox(
      supabase,
      20
    );
    const notificationSent = notificationDelivery.sent > 0;

    return NextResponse.json({
      success: true,
      message:
        (result.refundPendingAmount ?? 0) > 0
          ? `マッチングをキャンセルし、案件を再募集状態に戻しました。${(result.refundAmount ?? 0) > 0 ? `手数料${result.refundAmount}コインを返金しました。` : ""}残高上限等により${result.refundPendingAmount}コインの返金は保留中です。`
          : (result.refundAmount ?? 0) > 0
            ? `マッチングをキャンセルし、案件を再募集状態に戻しました。手数料を${result.refundAmount}コイン返金しました。`
            : "マッチングをキャンセルし、案件を再募集状態に戻しました。返金対象の手数料はありません。",
      ...(auditLogWarning ? { warning: auditLogWarning } : {}),
      match: {
        id: matchId,
        status: "cancelled",
        performance_status: "cancelled",
      },
      refundAmount: result.refundAmount ?? 0,
      refundPendingAmount: result.refundPendingAmount ?? 0,
      refundPending: result.refundPending ?? false,
      balanceAfter: result.balanceAfter ?? null,
      notificationSent,
    });
  } catch (error) {
    console.error(
      "施設側マッチングキャンセルAPIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      {
        error: "マッチングのキャンセル中にエラーが発生しました",
      },
      { status: 500 }
    );
  }
}
