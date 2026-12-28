
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  isSameOriginRequest,
  logProxyOperation,
  proxyUnauthorizedResponse,
  type ProxyOperationContext,
} from "@/lib/proxy-operation";

import { enforceAdminRoleForRequest } from "@/lib/admin-role-context";
function privateJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  headers.set("Pragma", "no-cache");
  headers.set("Vary", "Authorization, Cookie");
  return NextResponse.json(body, { ...init, headers });
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const supabase =
  supabaseUrl && serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey)
    : null;

type RouteContext = {
  params: Promise<{
    bandId: string;
  }>;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function getAuthenticatedPerformer(
  request: NextRequest,
  proxyContext: ProxyOperationContext | null
) {
  if (!supabase) {
    return {
      error: privateJson(
        { error: "サーバーの設定に問題があります" },
        { status: 500 }
      ),
    };
  }

  let userId: string;
  let user: { id: string };

  if (proxyContext) {
    if (proxyContext.targetRole !== "performer") {
      return {
        error: privateJson(
          { error: "演奏者アカウントでのみ利用できます" },
          { status: 403 }
        ),
      };
    }

    userId = proxyContext.targetUserId;
    user = { id: userId };
  } else {
    const authorization = request.headers.get("authorization");
    const match = authorization?.match(/^Bearer\s+(.+)$/i);
    const idToken = match?.[1]?.trim();

    if (!idToken) {
      return {
        error: privateJson(
          { error: "LINEの認証情報がありません。再ログインしてください" },
          { status: 401 }
        ),
      };
    }

    const verified = await verifyLineIdToken(idToken);

    if (!verified) {
      return {
        error: privateJson(
          { error: "LINEの本人確認に失敗しました。再ログインしてください" },
          { status: 401 }
        ),
      };
    }

    const { data: normalUser, error: userError } = await supabase
      .from("users")
      .select("id")
      .eq("line_user_id", verified.userId)
      .eq("account_status", "active")
      .maybeSingle();

    if (userError) {
      console.error("バンド応募のユーザー取得エラー:", userError);

      return {
        error: privateJson(
          { error: "ユーザー情報を取得できませんでした" },
          { status: 500 }
        ),
      };
    }

    if (!normalUser) {
      return {
        error: privateJson(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        ),
      };
    }

    userId = normalUser.id;
    user = normalUser;
  }

  const { data: performer, error: performerError } = await supabase
    .from("performers")
    .select("id, status_level")
    .eq("user_id", userId)
    .maybeSingle();

  if (performerError) {
    console.error("バンド応募の演奏者取得エラー:", performerError);

    return {
      error: privateJson(
        { error: "演奏者情報を取得できませんでした" },
        { status: 500 }
      ),
    };
  }

  if (!performer) {
    return {
      error: privateJson(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 404 }
      ),
    };
  }

  return {
    user,
    performer,
  };
}

type BandApplicationResult = {
  success: boolean;
  application_id: string | null;
  balance_after: number | null;
  coins_spent: number;
  error_message: string | null;
  is_replay?: boolean;
};

// バンド応募状態取得
export async function GET(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    if (!supabase) {
      return privateJson(
        { error: "サーバーの設定に問題があります" },
        { status: 500 }
      );
    }

    const { bandId } = await context.params;

    if (!UUID_PATTERN.test(bandId)) {
      return privateJson(
        { error: "バンドIDが正しくありません" },
        { status: 400 }
      );
    }

    const requestId = request.nextUrl.searchParams.get("requestId");

    if (!requestId || !UUID_PATTERN.test(requestId)) {
      return privateJson(
        { error: "案件IDが正しくありません" },
        { status: 400 }
      );
    }

    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    const auth = await getAuthenticatedPerformer(request, proxyContext);

    if ("error" in auth) {
      return auth.error;
    }

    const { data: membership, error: membershipError } =
      await supabase
        .from("band_members")
        .select("role, status")
        .eq("band_id", bandId)
        .eq("performer_id", auth.performer.id)
        .eq("role", "leader")
        .eq("status", "active")
        .maybeSingle();

    if (membershipError) {
      console.error("バンドリーダー権限確認エラー:", membershipError);

      return privateJson(
        { error: "バンドの権限を確認できませんでした" },
        { status: 500 }
      );
    }

    if (!membership) {
      return privateJson(
        { error: "このバンドの応募状態を確認する権限がありません" },
        { status: 403 }
      );
    }

    const { data: band, error: bandError } = await supabase
      .from("bands")
      .select("id, status")
      .eq("id", bandId)
      .eq("status", "active")
      .maybeSingle();

    if (bandError) {
      console.error("バンド状態取得エラー:", bandError);

      return privateJson(
        { error: "バンド情報を取得できませんでした" },
        { status: 500 }
      );
    }

    if (!band) {
      return privateJson(
        { error: "このバンドは現在応募に使用できません" },
        { status: 403 }
      );
    }

    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "band_application_status_view",
        {
          band_id: bandId,
          request_id: requestId,
        }
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録を保存できないため、処理を中止しました" },
          { status: 500 }
        );
      }
    }

    const { data: application, error: applicationError } =
      await supabase
        .from("applications")
        .select("id, status")
        .eq("request_id", requestId)
        .eq("band_id", bandId)
        .maybeSingle();

    if (applicationError) {
      console.error("バンド応募状態取得エラー:", applicationError);

      return privateJson(
        { error: "バンド応募状態を取得できませんでした" },
        { status: 500 }
      );
    }

    return privateJson({
      application: application
        ? {
            id: application.id,
            status: application.status,
          }
        : null,
    });
  } catch (error) {
    console.error("バンド応募状態APIエラー:", error);

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}

// バンド応募登録
export async function POST(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    if (!supabase) {
      return privateJson(
        { error: "サーバーの設定に問題があります" },
        { status: 500 }
      );
    }

    const { bandId } = await context.params;

    if (!UUID_PATTERN.test(bandId)) {
      return privateJson(
        { error: "バンドIDが正しくありません" },
        { status: 400 }
      );
    }

    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    if (proxyContext && !isSameOriginRequest(request)) {
      return privateJson(
        { error: "不正なリクエストです" },
        { status: 403 }
      );
    }

    const auth = await getAuthenticatedPerformer(request, proxyContext);

    if ("error" in auth) {
      return auth.error;
    }

    const restriction = await enforceUserRestriction(auth.user.id, "partial");
    if (restriction) return restriction;

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return privateJson(
        { error: "リクエスト形式が正しくありません" },
        { status: 400 }
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return privateJson(
        { error: "入力内容が正しくありません" },
        { status: 400 }
      );
    }

    const input = body as {
      requestId?: unknown;
      message?: unknown;
      operationId?: unknown;
    };

    if (
      typeof input.requestId !== "string" ||
      !UUID_PATTERN.test(input.requestId) ||
      typeof input.operationId !== "string" ||
      !UUID_PATTERN.test(input.operationId)
    ) {
      return privateJson(
        { error: "案件IDが正しくありません" },
        { status: 400 }
      );
    }

    if (
      input.message !== undefined &&
      input.message !== null &&
      typeof input.message !== "string"
    ) {
      return privateJson(
        { error: "応募メッセージの形式が正しくありません" },
        { status: 400 }
      );
    }

    const message =
      typeof input.message === "string"
        ? input.message.trim()
        : "";

    if (message.length > 2000) {
      return privateJson(
        { error: "応募メッセージは2000文字以内で入力してください" },
        { status: 400 }
      );
    }

    const {
      data: leaderMembership,
      error: leaderMembershipError,
    } = await supabase
      .from("band_members")
      .select("role, status")
      .eq("band_id", bandId)
      .eq("performer_id", auth.performer.id)
      .eq("role", "leader")
      .eq("status", "active")
      .maybeSingle();

    if (leaderMembershipError) {
      console.error("バンド応募リーダー確認エラー:", leaderMembershipError);

      return privateJson(
        { error: "バンドの応募権限を確認できませんでした" },
        { status: 500 }
      );
    }

    if (!leaderMembership) {
      return privateJson(
        { error: "バンド応募はアクティブなリーダーのみ実行できます" },
        { status: 403 }
      );
    }

    const { data: activeBand, error: activeBandError } = await supabase
      .from("bands")
      .select("id, status")
      .eq("id", bandId)
      .eq("status", "active")
      .maybeSingle();

    if (activeBandError) {
      console.error("バンド応募バンド状態取得エラー:", activeBandError);

      return privateJson(
        { error: "バンド情報を確認できませんでした" },
        { status: 500 }
      );
    }

    if (!activeBand) {
      return privateJson(
        { error: "このバンドは現在応募に使用できません" },
        { status: 403 }
      );
    }

    const {
      data: performanceRequest,
      error: performanceRequestError,
    } = await supabase
      .from("performance_requests")
      .select("id, status, request_type, reward, application_deadline, facility_id")
      .eq("id", input.requestId)
      .maybeSingle();

    if (performanceRequestError) {
      console.error("バンド応募案件取得エラー:", performanceRequestError);

      return privateJson(
        { error: "案件情報を確認できませんでした" },
        { status: 500 }
      );
    }

    if (!performanceRequest || performanceRequest.status !== "open") {
      return privateJson(
        { error: "この案件は現在応募できません" },
        { status: 409 }
      );
    }

    // 募集元施設が利用制限中の場合、バンドからの新規応募も受け付けない。
    const { data: requestFacility, error: requestFacilityError } = await supabase
      .from("facilities")
      .select("user_id")
      .eq("id", performanceRequest.facility_id)
      .maybeSingle();

    if (requestFacilityError || !requestFacility?.user_id) {
      console.error("バンド応募の募集元施設取得エラー:", requestFacilityError);
      return privateJson(
        { error: "募集元施設の利用状態を確認できませんでした" },
        { status: 503 }
      );
    }

    const facilityRestriction = await enforceUserRestriction(requestFacility.user_id, "partial");
    if (facilityRestriction) return facilityRestriction;

    if (performanceRequest.request_type === "session") {
      return privateJson(
        { error: "セッションは個人名義でのみ応募できます" },
        { status: 400 }
      );
    }

    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    if (
      !performanceRequest.application_deadline ||
      today > String(performanceRequest.application_deadline).slice(0, 10)
    ) {
      return privateJson(
        { error: "応募期限を過ぎているため、この案件には応募できません" },
        { status: 400 }
      );
    }

    if (
      Number(performanceRequest.reward ?? 0) > 0 &&
      !["amateur", "pro"].includes(
        String(auth.performer.status_level ?? "").trim().toLowerCase()
      )
    ) {
      return privateJson(
        {
          error:
            "謝礼ありの案件はバンドリーダーがアマチュア・プロの場合のみ応募できます",
        },
        { status: 403 }
      );
    }

    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "band_application_submit",
        {
          band_id: bandId,
          request_id: input.requestId,
          operation_id: input.operationId,
        }
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録を保存できないため、処理を中止しました" },
          { status: 500 }
        );
      }
    }

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "submit_band_application_idempotent",
      {
        p_operation_id: input.operationId,
        p_user_id: auth.user.id,
        p_performer_id: auth.performer.id,
        p_band_id: bandId,
        p_request_id: input.requestId,
        p_message: message || null,
      }
    );

    if (rpcError) {
      console.error("バンド応募DB処理エラー:", rpcError);

      return privateJson(
        {
          error:
            "バンド応募の処理に失敗しました。時間をおいて再度お試しください。",
        },
        { status: 500 }
      );
    }

    const result = (
      Array.isArray(rpcData) ? rpcData[0] : rpcData
    ) as BandApplicationResult | null;

    if (!result?.success || !result.application_id) {
      const errorMessage =
        result?.error_message || "バンド応募の処理に失敗しました";

      const status =
        errorMessage === "IDEMPOTENCY_CONFLICT" ||
        /すでに.*応募|すでに.*採用|重複/.test(errorMessage)
          ? 409
          : /リーダー/.test(errorMessage)
            ? 403
            : /コイン不足|コインが不足|残高がマイナス/.test(
                  errorMessage
                )
              ? 400
              : /期限|応募できません|対象レベル/.test(errorMessage)
                ? 400
                : 400;

      return privateJson(
        { error: errorMessage },
        { status }
      );
    }

    let notificationSent = false;

    if (result.is_replay !== true) {
      const delivery = await drainLineNotificationOutbox(supabase, 20);
      notificationSent = delivery.sent > 0;
    }

    return privateJson(
      {
        success: true,
        application: {
          id: result.application_id,
          requestId: input.requestId,
          bandId,
          status: "pending",
          source: "band_apply",
        },
        coinsSpent: result.coins_spent,
        coinBalance: result.balance_after,
        notificationSent,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("バンド応募APIエラー:", error);

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
