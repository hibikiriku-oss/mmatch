import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import {
  drainLineNotificationOutbox,
  enqueueLineNotification,
} from "@/lib/line-notification-outbox";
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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    const { id } = await context.params;

    if (!id) {
      return NextResponse.json(
        { error: "依頼IDが指定されていません" },
        { status: 400 }
      );
    }

    // ----------------------------------------
    // 1. 通常LINE認証または管理者代理セッション
    // ----------------------------------------
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    // 無効な代理セッションCookieがある場合は通常認証へ流さず拒否
    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    let userId: string;

    if (proxyContext) {
      if (proxyContext.targetRole !== "performer") {
        return NextResponse.json(
          { error: "演奏者アカウントのみ承諾できます" },
          { status: 403 }
        );
      }

      // 代理操作による更新は同一オリジンからのみ許可
      if (!isSameOriginRequest(request)) {
        return NextResponse.json(
          { error: "不正なリクエストです" },
          { status: 403 }
        );
      }

      userId = proxyContext.targetUserId;
    } else {
      // LINE IDトークンを検証
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";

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

      // 通常ユーザーは検証済みLINE IDからDBユーザーを特定
      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        return NextResponse.json(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    const restriction = await enforceUserRestriction(userId, "partial");
    if (restriction) return restriction;

    // ----------------------------------------
    // 2. 演奏者情報を取得
    // ----------------------------------------
    const { data: performer, error: performerError } =
      await supabase
        .from("performers")
        .select("id, user_id, name")
        .eq("user_id", userId)
        .single();

    if (performerError || !performer) {
      return NextResponse.json(
        { error: "演奏者情報が見つかりません" },
        { status: 404 }
      );
    }

    // ----------------------------------------
    // 3. 承諾対象の直接依頼を確認
    // ----------------------------------------
    const { data: application, error: applicationError } =
      await supabase
        .from("applications")
        .select(`
          id,
          request_id,
          performer_id,
          source,
          status,
          performance_requests (
            id,
            title,
            facility_id,
            status,
            facilities (
              id,
              user_id,
              users (
                id,
                line_user_id,
                account_status
              )
            )
          )
        `)
        .eq("id", id)
        .eq("performer_id", performer.id)
        .eq("source", "facility_invite")
        .eq("status", "pending")
        .single();

    if (applicationError || !application) {
      return NextResponse.json(
        { error: "承諾できる依頼が見つかりません" },
        { status: 404 }
      );
    }

    const performanceRequest = Array.isArray(
      application.performance_requests
    )
      ? application.performance_requests[0]
      : application.performance_requests;

    if (!performanceRequest) {
      return NextResponse.json(
        { error: "案件情報が見つかりません" },
        { status: 404 }
      );
    }

    // 依頼元施設が利用制限中なら、直接依頼の承諾・マッチングも成立させない。
    const facilityRelation = Array.isArray(performanceRequest.facilities)
      ? performanceRequest.facilities[0]
      : performanceRequest.facilities;
    if (!facilityRelation?.user_id) {
      return NextResponse.json(
        { error: "依頼元施設の利用状態を確認できませんでした" },
        { status: 503 }
      );
    }
    const facilityRestriction = await enforceUserRestriction(facilityRelation.user_id, "partial");
    if (facilityRestriction) return facilityRestriction;

    // ----------------------------------------
    // 4. 代理操作の監査ログ
    // ----------------------------------------
    // DB更新RPCより前に記録する。
    // 監査ログに失敗した場合は承諾処理を実行しない。
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_direct_invitation_accept",
        {
          invitation_id: application.id,
          request_id: application.request_id,
        }
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録に失敗したため承諾処理を中止しました" },
          { status: 500 }
        );
      }
    }

    // ----------------------------------------
    // 5. DB関数で承諾・マッチング作成・案件更新
    // ----------------------------------------
    const { data: result, error: rpcError } = await supabase
      .rpc("accept_direct_invitation_atomic", {
        p_application_id: application.id,
        p_performer_id: performer.id,
      });

    if (rpcError) {
      console.error(
        "直接依頼の承諾処理エラー:",
        rpcError.code ?? "UNKNOWN"
      );

      const errorMessage = rpcError.message || "";
      const isInsufficientCoins =
        /コイン不足|コインが不足|チャージが必要|insufficient|coin/i.test(
          errorMessage
        );

      const facilityRelation = Array.isArray(performanceRequest.facilities)
        ? performanceRequest.facilities[0]
        : performanceRequest.facilities;

      const facilityUserRelation = Array.isArray(facilityRelation?.users)
        ? facilityRelation.users[0]
        : facilityRelation?.users;

      const facilityLineUserId = facilityUserRelation?.line_user_id;

      // 直接依頼の支払者は施設。
      // コイン不足時は施設側へ通知する。
      if (
        isInsufficientCoins &&
        facilityUserRelation?.account_status === "active" &&
        typeof facilityLineUserId === "string" &&
        facilityLineUserId &&
        !facilityLineUserId.startsWith("withdrawn:")
      ) {
        await enqueueLineNotification(
          supabase,
          `direct_invite_insufficient:${application.id}`,
          facilityLineUserId,
          "施設のコイン残高不足により、演奏者からの直接依頼承諾をマッチング成立できませんでした。コイン補充後、演奏者に再度承諾を依頼してください。"
        );
      }

      return NextResponse.json(
        {
          error: isInsufficientCoins
            ? "コイン不足のためマッチングできません"
            : "依頼の承諾処理に失敗しました。時間をおいて再度お試しください。",
        },
        {
          status: isInsufficientCoins ? 400 : 500,
        }
      );
    }

    // ----------------------------------------
    // 6. RPC結果を確認
    // ----------------------------------------
    const rpcResult = Array.isArray(result) ? result[0] : result;

    if (!rpcResult?.success || !rpcResult.match_id) {
      const errorMessage =
        rpcResult?.error_message ||
        "この依頼を承諾できませんでした";

      return NextResponse.json(
        { error: errorMessage },
        { status: 409 }
      );
    }

    // ----------------------------------------
    // 7. 作成されたマッチング情報を取得
    // ----------------------------------------
    const { data: match, error: matchFetchError } = await supabase
      .from("matches")
      .select("id")
      .eq("id", rpcResult.match_id)
      .single();

    if (matchFetchError || !match) {
      console.error(
        "マッチング情報取得エラー:",
        matchFetchError?.code ?? "UNKNOWN"
      );

      // DB処理自体は成功済みなので、ここで承諾を取り消さない
      return NextResponse.json({
        success: true,
        message: "マッチングは成立しました",
        match: { id: rpcResult.match_id },
        notificationQueued: true,
      });
    }

    // ----------------------------------------
    // 8. 成立通知を送信
    // ----------------------------------------
    // 成立通知はmatches INSERTと同一トランザクションで
    // Outboxへ登録済み。ここで即時送信を試み、
    // 失敗分はcronが再送する。
    const notificationResult = await drainLineNotificationOutbox(
      supabase,
      20
    );

    return NextResponse.json({
      success: true,
      message: "依頼を承諾し、マッチングが成立しました",
      match,
      notificationQueued: true,
      notificationDelivery: {
        sent: notificationResult.sent,
        retried: notificationResult.retried,
        failedToRecord: notificationResult.failedToRecord,
      },
    });
  } catch (error) {
    console.error(
      "依頼承諾APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "依頼の承諾中にエラーが発生しました" },
      { status: 500 }
    );
  }
}
