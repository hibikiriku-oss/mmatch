
import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
import {
  getProxyOperationContextOrThrow,
  isSameOriginRequest,
  logProxyOperation,
} from "@/lib/proxy-operation";

import { enforceAdminRoleForRequest } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";
const supabase = createLazySupabaseClient(undefined);

const UUID_PATTERN =
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function jsonResponse(
  body: unknown,
  init: ResponseInit = {}
): NextResponse {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store, max-age=0");
  headers.set("Pragma", "no-cache");
  headers.set("Vary", "Authorization, Cookie");

  return NextResponse.json(body, { ...init, headers });
}

function getJapanToday(): string {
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

function getBearerToken(request: NextRequest): string | null {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token || null;
}

function getSafeApplicationError(errorMessage: string): {
  message: string;
  status: number;
} {
  if (errorMessage === "IDEMPOTENCY_CONFLICT") {
    return {
      message:
        "同じ応募操作IDに異なる内容が指定されました。画面を再読み込みして再度お試しください。",
      status: 409,
    };
  }

  if (
    errorMessage.includes("削除されている") ||
    errorMessage.includes("見つかりません")
  ) {
    return {
      message: "この案件は削除されているか、見つかりません。",
      status: 404,
    };
  }

  if (errorMessage.includes("すでに応募")) {
    return {
      message: "この案件にはすでに応募しています。",
      status: 409,
    };
  }

  if (errorMessage.includes("すでに採用")) {
    return {
      message: "この案件ではすでに採用されています。",
      status: 409,
    };
  }

  if (errorMessage.includes("再応募できない")) {
    return {
      message: "この案件には再応募できません。",
      status: 409,
    };
  }

  if (errorMessage.includes("応募期限")) {
    return {
      message: "応募期限を過ぎているため、この案件には応募できません。",
      status: 400,
    };
  }

  if (
    errorMessage.includes("対象レベル") ||
    errorMessage.includes("募集対象")
  ) {
    return {
      message:
        "この案件の募集対象とプロフィールの演奏者レベルが一致しません。",
      status: 403,
    };
  }

  if (errorMessage.includes("権限")) {
    return {
      message: "この操作を行う権限がありません。",
      status: 403,
    };
  }

  if (
    errorMessage.includes("コイン") ||
    errorMessage.includes("残高")
  ) {
    return {
      message: "コイン残高が不足しているか、利用できない状態です。",
      status: 400,
    };
  }

  if (
    errorMessage.includes("現在応募できません") ||
    errorMessage.includes("募集を終了")
  ) {
    return {
      message: "この案件は現在応募できません。",
      status: 400,
    };
  }

  return {
    message:
      "応募処理を完了できませんでした。内容を確認して再度お試しください。",
    status: 400,
  };
}

async function getNormalUserId(request: NextRequest) {
  const idToken = getBearerToken(request);

  if (!idToken) {
    return {
      userId: null,
      error: jsonResponse(
        { error: "LINEの本人確認情報がありません" },
        { status: 401 }
      ),
    };
  }

  const verified = await verifyLineIdToken(idToken);

  if (!verified) {
    return {
      userId: null,
      error: jsonResponse(
        { error: "LINEの本人確認に失敗しました" },
        { status: 401 }
      ),
    };
  }

  const { data: user, error: userError } = await supabase
    .from("users")
    .select("id")
    .eq("line_user_id", verified.userId)
    .eq("account_status", "active")
    .single();

  if (userError || !user) {
    return {
      userId: null,
      error: jsonResponse(
        { error: "ユーザー情報が見つかりません" },
        { status: 404 }
      ),
    };
  }

  return { userId: user.id, error: null };
}

async function getPerformer(userId: string) {
  return supabase
    .from("performers")
    .select("id, name, status_level")
    .eq("user_id", userId)
    .single();
}

// =====================================================
// GET：応募状態取得
// =====================================================

export async function GET(request: NextRequest) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    const requestId = request.nextUrl.searchParams.get("requestId");

    if (!requestId) {
      return jsonResponse(
        { error: "案件IDがありません" },
        { status: 400 }
      );
    }

    if (!UUID_PATTERN.test(requestId)) {
      return jsonResponse(
        { error: "案件IDの形式が正しくありません" },
        { status: 400 }
      );
    }

    const proxyContext = await getProxyOperationContextOrThrow(request);
    let userId: string;

    if (proxyContext) {
      if (proxyContext.targetRole !== "performer") {
        return jsonResponse(
          { error: "演奏者アカウントでのみ利用できます" },
          { status: 403 }
        );
      }
      userId = proxyContext.targetUserId;
    } else {
      const auth = await getNormalUserId(request);
      if (auth.error) return auth.error;
      userId = auth.userId!;
    }

    const { data: performer, error: performerError } =
      await getPerformer(userId);

    if (performerError || !performer) {
      return jsonResponse(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "personal_application_status_view",
        { request_id: requestId }
      );

      if (!audit.success) {
        return jsonResponse(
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
        .eq("performer_id", performer.id)
        .is("band_id", null)
        .maybeSingle();

    if (applicationError) {
      logSafeServerError("応募状態取得エラー:", applicationError);
      return jsonResponse(
        { error: "応募状態の取得に失敗しました" },
        { status: 500 }
      );
    }

    return jsonResponse({
      success: true,
      application: application
        ? { id: application.id, status: application.status }
        : null,
      performerStatusLevel: performer.status_level ?? null,
    });
  } catch (error) {
    logSafeServerError("応募状態取得APIエラー:", error);
    return jsonResponse(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}

// =====================================================
// POST：応募登録
// =====================================================

export async function POST(request: NextRequest) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return jsonResponse(
        { error: "リクエストの形式が正しくありません" },
        { status: 400 }
      );
    }

    if (
      typeof body !== "object" ||
      body === null ||
      Array.isArray(body)
    ) {
      return jsonResponse(
        { error: "入力内容が正しくありません" },
        { status: 400 }
      );
    }

    const { requestId, message, operationId } = body as {
      requestId?: unknown;
      message?: unknown;
      operationId?: unknown;
    };

    if (!requestId) {
      return jsonResponse(
        { error: "案件IDがありません" },
        { status: 400 }
      );
    }

    if (
      typeof requestId !== "string" ||
      !UUID_PATTERN.test(requestId) ||
      typeof operationId !== "string" ||
      !UUID_PATTERN.test(operationId) ||
      (message !== undefined &&
        message !== null &&
        typeof message !== "string") ||
      (typeof message === "string" && message.length > 2000)
    ) {
      return jsonResponse(
        {
          error:
            "入力内容を確認してください（メッセージは2000文字以内です）",
        },
        { status: 400 }
      );
    }

    const applicationMessage =
      typeof message === "string" ? message : "";

    const proxyContext = await getProxyOperationContextOrThrow(request);
    let userId: string;

    if (proxyContext) {
      if (proxyContext.targetRole !== "performer") {
        return jsonResponse(
          { error: "演奏者アカウントでのみ利用できます" },
          { status: 403 }
        );
      }

      if (!isSameOriginRequest(request)) {
        return jsonResponse(
          { error: "不正なリクエストです" },
          { status: 403 }
        );
      }

      userId = proxyContext.targetUserId;
    } else {
      const idToken = getBearerToken(request);

      if (!idToken) {
        return jsonResponse(
          {
            error:
              "LINEの本人確認情報がありません。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return jsonResponse(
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
        logSafeServerError("ユーザー取得エラー:", userError);

        return jsonResponse(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }
    const restrictionResponse = await enforceUserRestriction(userId, "partial");
    if (restrictionResponse) return restrictionResponse;

    const {
      data: performer,
      error: performerError,
    } = await getPerformer(userId);

    if (performerError || !performer) {
      logSafeServerError("演奏者取得エラー:", performerError);
      return jsonResponse(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "personal_application_submit",
        {
          request_id: requestId,
          operation_id: operationId,
        }
      );

      if (!audit.success) {
        return jsonResponse(
          { error: "操作記録を保存できないため、処理を中止しました" },
          { status: 500 }
        );
      }
    }

    const {
      data: performanceRequest,
      error: requestError,
    } = await supabase
      .from("performance_requests")
      .select(
        "id, status, title, performance_date, start_time, end_time, area, facility_id, target_levels, application_deadline, reward"
      )
      .eq("id", requestId)
      .is("deleted_at", null)
      .maybeSingle();

    if (requestError) {
      logSafeServerError("案件取得エラー:", requestError);
      return jsonResponse(
        { error: "案件情報の取得に失敗しました" },
        { status: 500 }
      );
    }

    if (!performanceRequest) {
      return jsonResponse(
        { error: "案件が見つかりません" },
        { status: 404 }
      );
    }

    // 募集元施設が利用制限中の場合、他ユーザーからの新規応募も受け付けない。
    const { data: requestFacility, error: requestFacilityError } = await supabase
      .from("facilities")
      .select("user_id")
      .eq("id", performanceRequest.facility_id)
      .maybeSingle();

    if (requestFacilityError || !requestFacility?.user_id) {
      logSafeServerError("募集元施設の利用状態取得エラー:", requestFacilityError);
      return jsonResponse({ error: "募集元施設の利用状態を確認できませんでした" }, { status: 503 });
    }

    const facilityRestriction = await enforceUserRestriction(requestFacility.user_id, "partial");
    if (facilityRestriction) return facilityRestriction;

    const today = getJapanToday();
    const applicationDeadline = String(
      performanceRequest.application_deadline || ""
    ).slice(0, 10);

    if (!applicationDeadline || today > applicationDeadline) {
      return jsonResponse(
        {
          error:
            "応募期限を過ぎているため、この案件には応募できません",
        },
        { status: 400 }
      );
    }

    if (performanceRequest.status !== "open") {
      return jsonResponse(
        { error: "この案件は現在応募できません" },
        { status: 400 }
      );
    }

    if (
      Number(performanceRequest.reward ?? 0) > 0 &&
      !["amateur", "pro"].includes(
        String(performer.status_level ?? "").trim().toLowerCase()
      )
    ) {
      return jsonResponse(
        { error: "謝礼ありの案件はアマチュア・プロのみ応募できます。" },
        { status: 403 }
      );
    }

    const targetLevels = performanceRequest.target_levels;

    if (
      Array.isArray(targetLevels) &&
      targetLevels.length > 0 &&
      (
        !performer.status_level ||
        !targetLevels.includes(performer.status_level)
      )
    ) {
      const levelNames: Record<string, string> = {
        beginner: "ビギナー",
        amateur: "アマチュア",
        pro: "プロ",
      };

      const targetLevelNames = targetLevels
        .map((level: string) => levelNames[level] ?? level)
        .join("・");

      return jsonResponse(
        {
          error:
            `この案件の募集対象は「${targetLevelNames}」です。` +
            "登録プロフィールの演奏者レベルが対象外のため応募できません。",
        },
        { status: 403 }
      );
    }

    const {
      data: applicationResultData,
      error: applicationResultError,
    } = await supabase.rpc("submit_personal_application_idempotent", {
      p_operation_id: operationId,
      p_user_id: userId,
      p_request_id: requestId,
      p_performer_id: performer.id,
      p_message: applicationMessage,
    });

    if (applicationResultError) {
      logSafeServerError("応募一括処理RPCエラー:", applicationResultError);
      return jsonResponse(
        {
          error:
            "応募処理に失敗しました。時間をおいて再度お試しください。",
        },
        { status: 500 }
      );
    }

    const applicationResult = Array.isArray(applicationResultData)
      ? applicationResultData[0]
      : applicationResultData;

    if (!applicationResult?.success) {
      const internalErrorMessage =
        typeof applicationResult?.error_message === "string"
          ? applicationResult.error_message
          : "";

      console.error("応募一括処理が失敗しました");
      const safeError =
        getSafeApplicationError(internalErrorMessage);

      return jsonResponse(
        { error: safeError.message },
        { status: safeError.status }
      );
    }

    const {
      data: savedApplication,
      error: savedApplicationError,
    } = await supabase
      .from("applications")
      .select(
        "id, request_id, performer_id, message, status, source, band_id, created_at"
      )
      .eq("id", applicationResult.application_id)
      .eq("performer_id", performer.id)
      .single();

    if (savedApplicationError || !savedApplication) {
      logSafeServerError("応募データ取得エラー:", savedApplicationError);
    }

    const application = savedApplication ?? {
      id: applicationResult.application_id,
      request_id: requestId,
      performer_id: performer.id,
      message: applicationMessage || null,
      status: "pending",
      source: "performer_apply",
      band_id: null,
    };

    let notificationSent = false;

    if (applicationResult.is_replay !== true) {
      const delivery = await drainLineNotificationOutbox(supabase, 20);
      notificationSent = delivery.sent > 0;
    }

    return jsonResponse({
      success: true,
      application,
      coinBalance: applicationResult.balance_after,
      notificationSent,
    });
  } catch (error) {
    logSafeServerError("応募APIエラー:", error);
    return jsonResponse(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
