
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
  status: string;
  performance_status: string;
  completed_at: string | null;
  performer_completion_reported_at: string | null;
  facility_completion_reported_at: string | null;
  completion_disputed_at: string | null;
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
  { params }: { params: Promise<{ id: string }> }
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
      const tokenMatch = authorization?.match(/^Bearer\s+(.+)$/i);
      const idToken = tokenMatch?.[1]?.trim();

      if (!idToken) {
        return NextResponse.json(
          {
            error: "LINEの本人確認情報がありません。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return NextResponse.json(
          {
            error: "LINEの本人確認に失敗しました。再ログインしてください。",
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
        return NextResponse.json(
          { error: "ユーザーが見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    const restriction = await enforceUserRestriction(userId, "full");
    if (restriction) return restriction;

    const { id: matchId } = await params;

    const { data: facility, error: facilityError } = await supabase
      .from("facilities")
      .select("id")
      .eq("user_id", userId)
      .single();

    if (facilityError || !facility) {
      return NextResponse.json(
        { error: "施設プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    const { data: rawMatch, error: matchError } = await supabase
      .from("matches")
      .select(`
        id,
        request_id,
        performer_id,
        status,
        performance_status,
        completed_at,
        performer_completion_reported_at,
        facility_completion_reported_at,
        completion_disputed_at,
        completion_method,
        performance_requests!inner (
          facility_id
        )
      `)
      .eq("id", matchId)
      .single();

    if (matchError || !rawMatch) {
      return NextResponse.json(
        { error: "マッチングが見つかりません" },
        { status: 404 }
      );
    }

    const match = rawMatch as unknown as CompletionMatch & {
      performance_requests:
        | { facility_id: string }
        | { facility_id: string }[];
    };

    const performanceRequest = Array.isArray(match.performance_requests)
      ? match.performance_requests[0]
      : match.performance_requests;

    if (
      !performanceRequest ||
      performanceRequest.facility_id !== facility.id
    ) {
      return NextResponse.json(
        { error: "このマッチングを操作する権限がありません" },
        { status: 403 }
      );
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
            "演奏完了について異議申し立てがあるため、処理できません",
        },
        { status: 409 }
      );
    }

    // 代理操作の場合は、完了報告・確定処理より先に監査ログを保存する。
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "facility_match_completion_report",
        { matchId }
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作履歴を記録できなかったため、処理を中止しました。" },
          { status: 500 }
        );
      }
    }

    // 施設側の完了報告を記録。既存の報告日時は上書きしない。
    if (!match.facility_completion_reported_at) {
      const { data: performanceRequestDate, error: requestDateError } =
        await supabase
          .from("performance_requests")
          .select("performance_date")
          .eq("id", match.request_id)
          .maybeSingle();

      if (requestDateError || !performanceRequestDate?.performance_date) {
        console.error(
          "演奏予定日の取得エラー:",
          requestDateError?.code ?? "UNKNOWN"
        );
        return NextResponse.json(
          { error: "演奏予定日を確認できませんでした" },
          { status: 500 }
        );
      }

      if (
        performanceRequestDate.performance_date > getJapanDateString()
      ) {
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
          facility_completion_reported_at: new Date().toISOString(),
        })
        .eq("id", matchId)
        .eq("status", "active")
        .eq("performance_status", "scheduled")
        .is("facility_completion_reported_at", null)
        .is("completion_disputed_at", null)
        .select("id");

      if (reportError) {
        console.error(
          "施設の完了報告エラー:",
          reportError.code ?? "UNKNOWN"
        );
        return NextResponse.json(
          { error: "演奏完了の報告に失敗しました" },
          { status: 500 }
        );
      }

      if (!reportRows || reportRows.length === 0) {
        // 同時操作の可能性があるため、最新状態を確認する。
        const { data: currentMatch, error: currentError } =
          await supabase
            .from("matches")
            .select(
              "status, performance_status, completed_at, completion_disputed_at, facility_completion_reported_at"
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
          currentMatch.status !== "active" ||
          currentMatch.performance_status !== "scheduled" ||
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

        if (!currentMatch.facility_completion_reported_at) {
          return NextResponse.json(
            {
              error:
                "報告を登録できませんでした。画面を再読み込みしてください",
            },
            { status: 409 }
          );
        }
      }
    }

    // 最新の双方の報告状況を取得する。
    const { data: latestRawMatch, error: latestError } =
      await supabase
        .from("matches")
        .select(`
          id,
          request_id,
          performer_id,
          status,
          performance_status,
          completed_at,
          performer_completion_reported_at,
          facility_completion_reported_at,
          completion_disputed_at,
          completion_method
        `)
        .eq("id", matchId)
        .single();

    const latestMatch = latestRawMatch as unknown as CompletionMatch | null;

    if (latestError || !latestMatch) {
      return NextResponse.json(
        { error: "最新の報告状況を取得できませんでした" },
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
            "マッチングの状態が変更されたため、処理を中止しました",
        },
        { status: 409 }
      );
    }

    // nullチェック後の確定済みマッチングを利用し、通知関数内の型エラーを防ぐ。
    const safeLatestMatch: CompletionMatch = latestMatch;

    // 双方が報告済みなら、DB関数で完了確定と手数料処理を一括実行する。
    if (
      safeLatestMatch.performer_completion_reported_at &&
      safeLatestMatch.facility_completion_reported_at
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
          "演奏完了を確定できませんでした。画面を再読み込みしてください";

        console.error("演奏完了RPCが失敗しました:", result);

        return NextResponse.json(
          { error: errorMessage },
          { status: 409 }
        );
      }

      const completionDelivery = await drainLineNotificationOutbox(
        supabase,
        20
      );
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

    const pendingDelivery = await drainLineNotificationOutbox(supabase, 20);
    const notificationSent = pendingDelivery.sent > 0;

    return NextResponse.json({
      success: true,
      completed: false,
      pendingConfirmation: true,
      notificationSent,
      message: "演奏完了を報告しました。演奏者側の確認を待っています",
    });
  } catch (error) {
    console.error(
      "施設の演奏完了APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "演奏完了処理に失敗しました" },
      { status: 500 }
    );
  }
}
