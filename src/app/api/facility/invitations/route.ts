
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  isSameOriginRequest,
  logProxyOperation,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

const supabase = createLazySupabaseClient(undefined);

export async function POST(request: NextRequest) {
  try {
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
          { error: "施設アカウントのみ直接依頼できます" },
          { status: 403 }
        );
      }

      if (!isSameOriginRequest(request)) {
        return NextResponse.json(
          { error: "不正なリクエストです" },
          { status: 403 }
        );
      }

      userId = proxyContext.targetUserId;
    } else {
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length).trim()
        : "";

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

      const { data: normalUser, error: normalUserError } = await supabase
        .from("users")
        .select("id, user_type")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (normalUserError || !normalUser) {
        return NextResponse.json(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }

      if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
        const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
        if (!role.ok || role.role !== "facility" || role.userId !== normalUser.id) {
          return role.ok ? NextResponse.json({ error: "施設ロールを選択してください" }, { status: 403 }) : role.response;
        }
      } else if (normalUser.user_type !== "facility") {
        return NextResponse.json({ error: "施設アカウントのみ直接依頼できます" }, { status: 403 });
      }
      userId = normalUser.id;
    }

    const restriction = await enforceUserRestriction(userId, "partial");
    if (restriction) return restriction;

    const body = await request.json();

    const requestId = body.request_id;
    const performerId = body.performer_id;
    const message =
      typeof body.message === "string"
        ? body.message.trim()
        : "";

    if (!requestId || !performerId) {
      return NextResponse.json(
        { error: "案件と演奏者を指定してください" },
        { status: 400 }
      );
    }

    // 施設プロフィールを取得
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

    // 施設所有の案件を取得
    const { data: performanceRequest, error: requestError } =
      await supabase
        .from("performance_requests")
        .select(
          "id, facility_id, title, description, performance_date, start_time, end_time, area, status"
        )
        .eq("id", requestId)
        .eq("facility_id", facility.id)
        .single();

    if (requestError || !performanceRequest) {
      console.error(
        "案件取得エラー:",
        requestError?.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        { error: "指定された案件が見つかりません" },
        { status: 404 }
      );
    }

    // 案件が募集中か確認
    if (performanceRequest.status !== "open") {
      return NextResponse.json(
        { error: "この案件は現在募集中ではありません" },
        { status: 400 }
      );
    }

    // 演奏者を取得
    const { data: performer, error: performerError } =
      await supabase
        .from("performers")
        .select(
          "id, user_id, name, instruments, genres, area, bio"
        )
        .eq("id", performerId)
        .single();

    if (performerError || !performer) {
      console.error(
        "演奏者取得エラー:",
        performerError?.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        { error: "指定された演奏者が見つかりません" },
        { status: 404 }
      );
    }

    // 制限対象の演奏者には、施設からの新規直接依頼を送れない。
    const performerRestriction = await enforceUserRestriction(performer.user_id, "partial");
    if (performerRestriction) return performerRestriction;

    // 演奏者のLINE情報を取得
    const { data: performerUser, error: performerUserError } =
      await supabase
        .from("users")
        .select("id, line_user_id, display_name")
        .eq("id", performer.user_id)
        .single();

    if (performerUserError || !performerUser) {
      console.error(
        "演奏者ユーザー取得エラー:",
        performerUserError?.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        { error: "演奏者のLINE情報が見つかりません" },
        { status: 404 }
      );
    }

    // 代理操作の記録に失敗した場合は登録処理を中止する
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "facility_direct_invitation_create",
        {
          request_id: requestId,
          performer_id: performer.id,
        }
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録に失敗したため処理を中止しました" },
          { status: 500 }
        );
      }
    }

    // 直接依頼登録とコイン処理
    const {
      data: invitationResult,
      error: invitationError,
    } = await supabase.rpc(
      "create_facility_invitation_with_coins",
      {
        p_facility_user_id: userId,
        p_request_id: requestId,
        p_performer_id: performer.id,
        p_message: message || null,
      }
    );

    if (invitationError) {
      console.error(
        "直接依頼・コイン処理エラー:",
        invitationError.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        { error: "直接依頼の登録に失敗しました" },
        { status: 500 }
      );
    }

    const result = Array.isArray(invitationResult)
      ? invitationResult[0]
      : invitationResult;

    if (!result?.success) {
      return NextResponse.json(
        {
          error:
            result?.error_message ||
            "直接依頼を登録できませんでした",
          balance: result?.balance_after ?? null,
        },
        { status: 400 }
      );
    }

    const application = {
      id: result.application_id,
      request_id: requestId,
      performer_id: performer.id,
      message: message || null,
      status: "pending",
      source: "facility_invite",
    };

    // 通知はDBトリガーでOutbox登録済み。ここでは即時配信を試みる
    const delivery = await drainLineNotificationOutbox(supabase, 20);
    const notificationSent = delivery.sent > 0;

    return NextResponse.json({
      success: true,
      message: "オファーを送信しました",
      application,
      notificationSent,
      balance: result.balance_after,
    });
  } catch (error) {
    console.error(
      "施設依頼APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
