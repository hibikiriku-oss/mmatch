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

type CompletionMatch = {
  id: string;
  request_id: string;
  performer_id: string;
  band_id: string | null;
  status: string;
  performance_status: string;
  completed_at: string | null;
  performer_completion_reported_at: string | null;
  facility_completion_reported_at: string | null;
  completion_disputed_at: string | null;
  completion_disputed_by?: string | null;
  completion_dispute_reason?: string | null;
  completion_method?: string | null;
};

type CompletionResult = {
  success?: boolean;
  alreadyCompleted?: boolean;
  feeCharged?: boolean;
  feeAmount?: number;
  error?: string;
  errorMessage?: string;
  message?: string;
};

function getJapanDateString() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  return `${year}-${month}-${day}`;
}

export async function POST(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{ id: string }>;
  }
) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    // 無効な代理セッションCookieがある場合は通常認証へ流さず拒否
    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    // 代理操作による更新は同一オリジンからのみ許可
    if (proxyContext && !isSameOriginRequest(request)) {
      return NextResponse.json(
        { error: "不正なリクエストです。" },
        { status: 403 }
      );
    }

    let userId: string;
    let displayName: string | null = null;

    // ----------------------------------------
    // 1. 通常LINE認証または管理者代理セッション
    // ----------------------------------------
    if (proxyContext) {
      if (proxyContext.targetRole !== "performer") {
        return NextResponse.json(
          { error: "演奏者アカウントのみ利用できます" },
          { status: 403 }
        );
      }

      userId = proxyContext.targetUserId;

      const { data: targetUser, error: targetUserError } =
        await supabase
          .from("users")
          .select("display_name")
          .eq("id", userId)
          .eq("account_status", "active")
          .maybeSingle();

      if (targetUserError) {
        console.error(
          "代理対象ユーザー取得エラー:",
          targetUserError.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "ユーザー情報を取得できませんでした" },
          { status: 500 }
        );
      }

      if (!targetUser) {
        return NextResponse.json(
          { error: "有効なユーザーが見つかりません" },
          { status: 404 }
        );
      }

      displayName = targetUser.display_name;
    } else {
      const authorization = request.headers.get("authorization");
      const tokenMatch = authorization?.match(/^Bearer\s+(.+)$/i);
      const idToken = tokenMatch?.[1]?.trim();

      if (!idToken) {
        return NextResponse.json(
          { error: "LINEの本人確認情報がありません。再ログインしてください。" },
          { status: 401 }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return NextResponse.json(
          { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
          { status: 401 }
        );
      }

      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id, display_name")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        return NextResponse.json(
          { error: "ユーザーが見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
      displayName = user.display_name;
    }

    const restriction = await enforceUserRestriction(userId, "full");
    if (restriction) return restriction;

    const { id: matchId } = await params;

    // ----------------------------------------
    // 2. 演奏者プロフィール取得
    // ----------------------------------------
    const { data: performer, error: performerError } = await supabase
      .from("performers")
      .select("id, name")
      .eq("user_id", userId)
      .single();

    if (performerError || !performer) {
      return NextResponse.json(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    // ----------------------------------------
    // 3. マッチング取得
    // ----------------------------------------
    // バンドの場合は採用時のリーダーに限定せず、現在のリーダーを後で確認する。
    const { data: rawMatch, error: matchError } = await supabase
      .from("matches")
      .select(
        "id, request_id, performer_id, band_id, status, performance_status, completed_at, performer_completion_reported_at, facility_completion_reported_at, completion_disputed_at"
      )
      .eq("id", matchId)
      .single();

    const match = rawMatch as unknown as CompletionMatch | null;

    if (matchError || !match) {
      return NextResponse.json(
        { error: "マッチングが見つかりません" },
        { status: 404 }
      );
    }

    // ----------------------------------------
    // 4. 演奏完了報告の権限確認
    // ----------------------------------------
    // 個人マッチングの場合は、採用された演奏者本人だけが報告できる。
    if (!match.band_id && match.performer_id !== performer.id) {
      return NextResponse.json(
        { error: "マッチングが見つかりません" },
        { status: 404 }
      );
    }

    // バンドマッチングの場合、現在のアクティブなリーダーだけが
    // 演奏完了を報告できるようにする。
    if (match.band_id) {
      const { data: membership, error: membershipError } = await supabase
        .from("band_members")
        .select("role")
        .eq("band_id", match.band_id)
        .eq("performer_id", performer.id)
        .eq("status", "active")
        .maybeSingle();

      if (membershipError) {
        console.error(
          "バンドリーダー権限の確認エラー:",
          membershipError.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "操作権限を確認できませんでした" },
          { status: 500 }
        );
      }

      if (!membership || membership.role !== "leader") {
        return NextResponse.json(
          { error: "バンドの演奏完了報告はリーダーのみ行えます" },
          { status: 403 }
        );
      }
    }

    if (match.status !== "active") {
      return NextResponse.json(
        { error: "有効なマッチングではありません" },
        { status: 400 }
      );
    }

    if (match.performance_status === "cancelled") {
      return NextResponse.json(
        { error: "キャンセルされた演奏です" },
        { status: 400 }
      );
    }

    if (match.performance_status === "completed") {
      return NextResponse.json({
        success: true,
        completed: true,
        message: "この演奏はすでに完了しています",
      });
    }

    if (match.completion_disputed_at) {
      return NextResponse.json(
        {
          error:
            "演奏完了について異議申し立てがあるため、現在は完了処理できません",
        },
        { status: 409 }
      );
    }

    // ----------------------------------------
    // 5. 代理操作の監査ログ
    // ----------------------------------------
    // 演奏完了報告・確定処理などの変更を行う前に記録する。
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_match_completion_report",
        {
          match_id: match.id,
          band_id: match.band_id,
        }
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録に失敗したため完了報告を処理できません" },
          { status: 500 }
        );
      }
    }

    // このリクエストで新たに演奏者の完了報告を登録したかを記録する。
    // 既存の報告を再送する操作で通知が重複しないようにする。
    let performerReportedNow = false;

    // ----------------------------------------
    // 6. 演奏者の完了報告を記録
    // ----------------------------------------
    // 既存の報告日時は上書きしない。
    if (!match.performer_completion_reported_at) {
      const { data: performanceRequest, error: requestError } =
        await supabase
          .from("performance_requests")
          .select("performance_date")
          .eq("id", match.request_id)
          .maybeSingle();

      if (requestError || !performanceRequest?.performance_date) {
        console.error(
          "演奏予定日の取得エラー:",
          requestError?.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "演奏予定日を確認できませんでした" },
          { status: 500 }
        );
      }

      if (performanceRequest.performance_date > getJapanDateString()) {
        return NextResponse.json(
          {
            error:
              "演奏予定日より前は、演奏完了を報告できません。演奏予定日当日以降に報告してください。",
          },
          { status: 400 }
        );
      }

      const { data: reportRows, error: reportError } = await supabase
        .from("matches")
        .update({
          performer_completion_reported_at: new Date().toISOString(),
        })
        .eq("id", matchId)
        .eq("status", "active")
        .eq("performance_status", "scheduled")
        .is("performer_completion_reported_at", null)
        .is("completion_disputed_at", null)
        .select("id");

      if (reportError) {
        console.error(
          "演奏者の完了報告エラー:",
          reportError.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "演奏完了の報告に失敗しました" },
          { status: 500 }
        );
      }

      if (reportRows && reportRows.length > 0) {
        performerReportedNow = true;
      }

      if (!reportRows || reportRows.length === 0) {
        // 同時操作があった可能性があるため、最新状態を再取得する。
        const { data: currentMatch, error: currentError } =
          await supabase
            .from("matches")
            .select(
              "id, request_id, performer_id, status, performance_status, completed_at, performer_completion_reported_at, facility_completion_reported_at, completion_disputed_at, completion_disputed_by, completion_dispute_reason, completion_method"
            )
            .eq("id", matchId)
            .maybeSingle();

        if (currentError || !currentMatch) {
          return NextResponse.json(
            { error: "最新の演奏状況を取得できませんでした" },
            { status: 500 }
          );
        }

        if (
          currentMatch.status !== "active" ||
          currentMatch.performance_status === "cancelled" ||
          currentMatch.completion_disputed_at
        ) {
          return NextResponse.json(
            {
              error:
                "マッチングの状態が変更されたため、報告を登録できませんでした",
            },
            { status: 409 }
          );
        }

        if (
          currentMatch.performance_status === "completed" ||
          currentMatch.completed_at
        ) {
          return NextResponse.json({
            success: true,
            completed: true,
            message: "この演奏はすでに完了しています",
          });
        }

        if (
          currentMatch.performance_status !== "scheduled" ||
          !currentMatch.performer_completion_reported_at
        ) {
          return NextResponse.json(
            {
              error:
                "報告を登録できませんでした。演奏状況を再読み込みしてください",
            },
            { status: 409 }
          );
        }
      }
    }

    // ----------------------------------------
    // 7. 最新の報告状況を取得
    // ----------------------------------------
    const { data: latestRawMatch, error: latestMatchError } =
      await supabase
        .from("matches")
        .select(
          "id, request_id, performer_id, status, performance_status, completed_at, performer_completion_reported_at, facility_completion_reported_at, completion_disputed_at, completion_disputed_by, completion_dispute_reason, completion_method"
        )
        .eq("id", matchId)
        .single();

    const latestMatch =
      latestRawMatch as unknown as CompletionMatch | null;

    if (latestMatchError || !latestMatch) {
      return NextResponse.json(
        { error: "報告状況の取得に失敗しました" },
        { status: 500 }
      );
    }

    if (
      latestMatch.performance_status === "completed" ||
      latestMatch.completed_at
    ) {
      return NextResponse.json({
        success: true,
        completed: true,
        message: "この演奏はすでに完了しています",
      });
    }

    if (
      latestMatch.status !== "active" ||
      latestMatch.performance_status !== "scheduled" ||
      latestMatch.completion_disputed_at
    ) {
      return NextResponse.json(
        {
          error:
            "マッチングの状態が変更されたため、完了処理を続行できません",
        },
        { status: 409 }
      );
    }

    // 通知処理のクロージャー内でも null 判定済みの値を安全に参照できるよう、
    // 必要な値をここで固定する。
    const requestIdForNotification = latestMatch.request_id;
    const performerNameForNotification =
      performer.name || displayName || "演奏者";

    // 施設へ通知する。通知失敗は完了報告・手数料処理に影響させない。
    // 双方の報告がそろった場合だけ、DB関数で完了確定と手数料処理を行う。
    if (
      latestMatch.performer_completion_reported_at &&
      latestMatch.facility_completion_reported_at
    ) {
      const { data: rpcData, error: rpcError } = await supabase.rpc(
        "complete_match_with_fee",
        {
          p_match_id: matchId,
          p_completion_mode: "mutual",
        }
      );

      if (rpcError) {
        console.error(
          "演奏完了RPCエラー:",
          rpcError.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "演奏完了の確定に失敗しました" },
          { status: 500 }
        );
      }

      const result = rpcData as CompletionResult | null;

      if (!result?.success) {
        const errorMessage =
          result?.errorMessage ||
          result?.error ||
          "演奏完了を確定できませんでした。最新の状況を確認してください";

        console.error("演奏完了RPCが失敗しました:", result);

        return NextResponse.json(
          { error: errorMessage },
          { status: 409 }
        );
      }

      const completionDelivery = result.alreadyCompleted
        ? { sent: 0 }
        : await drainLineNotificationOutbox(supabase, 20);
      const notificationSent = completionDelivery.sent > 0;

      return NextResponse.json({
        success: true,
        completed: true,
        alreadyCompleted: result.alreadyCompleted ?? false,
        feeCharged: result.feeCharged ?? false,
        feeAmount: result.feeAmount ?? 0,
        notificationSent,
        message:
          result.message || "双方の報告により演奏が完了しました",
      });
    }

    const pendingDelivery = performerReportedNow
      ? await drainLineNotificationOutbox(supabase, 20)
      : { sent: 0 };
    const notificationSent = pendingDelivery.sent > 0;

    return NextResponse.json({
      success: true,
      completed: false,
      pendingConfirmation: true,
      notificationSent,
      message: "演奏完了を報告しました。施設側の確認を待っています",
    });
  } catch (error) {
    console.error(
      "演奏完了APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "演奏完了処理に失敗しました" },
      { status: 500 }
    );
  }
}
