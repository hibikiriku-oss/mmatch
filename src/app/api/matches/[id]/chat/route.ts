import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";

export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient({
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

const PAGE_SIZE = 100;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RouteContext = {
  params: Promise<{
    id: string;
  }>;
};

function jsonError(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status, headers: NO_STORE_HEADERS }
  );
}

async function getAuthorizedMatch(
  request: NextRequest,
  matchId: string
) {
  const authorization =
    request.headers.get("authorization");

  const idToken =
    authorization?.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";

  if (!idToken) {
    return {
      error: jsonError(
        "LINEの本人確認情報がありません。再ログインしてください。",
        401
      ),
    };
  }

  const verified = await verifyLineIdToken(idToken);

  if (!verified) {
    return {
      error: jsonError(
        "LINEの本人確認に失敗しました。再ログインしてください。",
        401
      ),
    };
  }

  const { data: currentUser, error: currentUserError } =
    await supabase
      .from("users")
      .select("id")
      .eq("line_user_id", verified.userId)
      .eq("account_status", "active")
      .single();

  if (currentUserError || !currentUser) {
    return {
      error: jsonError("ユーザーが見つかりません", 404),
    };
  }

  const { data: match, error: matchError } =
    await supabase
      .from("matches")
      .select(
        `
        id,
        status,
        performance_status,
        performer_id,
        request_id,
        band_id
        `
      )
      .eq("id", matchId)
      .single();

  if (matchError || !match) {
    logSafeServerError("マッチング取得エラー:", matchError);

    return {
      error: jsonError("マッチングが見つかりません", 404),
    };
  }

  if (
    match.status !== "active" ||
    match.performance_status === "cancelled"
  ) {
    return {
      error: jsonError(
        "このマッチングではチャットを利用できません",
        403
      ),
    };
  }

  const { data: performer, error: performerError } =
    await supabase
      .from("performers")
      .select("user_id")
      .eq("id", match.performer_id)
      .single();

  if (performerError || !performer) {
    logSafeServerError("演奏者取得エラー:", performerError);

    return {
      error: jsonError("演奏者情報が見つかりません", 404),
    };
  }

  const { data: performanceRequest, error: requestError } =
    await supabase
      .from("performance_requests")
      .select("facility_id")
      .eq("id", match.request_id)
      .single();

  if (requestError || !performanceRequest) {
    logSafeServerError("演奏依頼取得エラー:", requestError);

    return {
      error: jsonError("演奏依頼が見つかりません", 404),
    };
  }

  const { data: facility, error: facilityError } =
    await supabase
      .from("facilities")
      .select("user_id")
      .eq("id", performanceRequest.facility_id)
      .single();

  if (facilityError || !facility) {
    logSafeServerError("施設取得エラー:", facilityError);

    return {
      error: jsonError("施設情報が見つかりません", 404),
    };
  }

  const isFacility =
    currentUser.id === facility.user_id;

  let isPerformer = false;

  if (match.band_id) {
    // バンドの場合は現在のアクティブなリーダーだけを許可する。
    const { data: leaders, error: leaderError } =
      await supabase
        .from("band_members")
        .select("performer_id")
        .eq("band_id", match.band_id)
        .eq("role", "leader")
        .eq("status", "active");

    if (leaderError) {
      logSafeServerError("バンドリーダー取得エラー:", leaderError);

      return {
        error: jsonError(
          "バンドの利用権限を確認できませんでした",
          500
        ),
      };
    }

    const leaderPerformerIds =
      (leaders ?? []).map((leader) => leader.performer_id);

    if (leaderPerformerIds.length > 0) {
      const { data: leaderUsers, error: leaderUserError } =
        await supabase
          .from("performers")
          .select("user_id")
          .in("id", leaderPerformerIds);

      if (leaderUserError) {
        logSafeServerError("バンドリーダーユーザー取得エラー:", leaderUserError);

        return {
          error: jsonError(
            "バンドの利用権限を確認できませんでした",
            500
          ),
        };
      }

      isPerformer = (leaderUsers ?? []).some(
        (leader) => leader.user_id === currentUser.id
      );
    }
  } else {
    isPerformer =
      currentUser.id === performer.user_id;
  }

  if (!isPerformer && !isFacility) {
    return {
      error: jsonError(
        "このチャットを利用する権限がありません",
        403
      ),
    };
  }

  return {
    currentUser,
    match,
    lineUserId: verified.userId,
  };
}

export async function GET(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const { id: matchId } = await context.params;
    if (!UUID_PATTERN.test(matchId)) {
      return jsonError("マッチングIDが正しくありません", 400);
    }

    const authorization = await getAuthorizedMatch(request, matchId);
    if (authorization.error) return authorization.error;
    const { currentUser } = authorization;

    const searchParams = request.nextUrl.searchParams;
    const isSummary = searchParams.get("summary") === "true";
    const beforeCreatedAt = searchParams.get("beforeCreatedAt");
    const beforeId = searchParams.get("beforeId");
    const hasCreatedAt = beforeCreatedAt !== null;
    const hasId = beforeId !== null;

    if (hasCreatedAt !== hasId || (isSummary && hasCreatedAt)) {
      return jsonError("過去メッセージの取得条件が正しくありません", 400);
    }

    let cursorCreatedAt: string | null = null;
    if (hasCreatedAt && hasId) {
      if (!UUID_PATTERN.test(beforeId!) || !beforeCreatedAt || !Number.isFinite(Date.parse(beforeCreatedAt))) {
        return jsonError("過去メッセージの取得条件が正しくありません", 400);
      }
      cursorCreatedAt = new Date(beforeCreatedAt).toISOString();
    }

    const { data, error } = await supabase.rpc("get_match_chat_page_atomic", {
      p_match_id: matchId,
      p_user_id: currentUser.id,
      p_summary: isSummary,
      p_before_created_at: cursorCreatedAt,
      p_before_id: hasId ? beforeId : null,
      p_page_size: PAGE_SIZE,
      p_line_user_id: authorization.lineUserId,
    });

    if (error || !data?.success) {
      const errorCode = data?.errorCode;
      if (errorCode === "match_unavailable" || errorCode === "user_inactive") {
        return jsonError("このマッチングではチャットを利用できません", 403);
      }
      if (errorCode === "not_authorized") {
        return jsonError("このチャットを利用する権限がありません", 403);
      }
      logSafeServerError("チャット取得RPCエラー:", error ?? { code: errorCode });
      return jsonError("チャット情報の取得に失敗しました", 500);
    }

    if (isSummary) {
      return NextResponse.json(
        { unreadCount: data.unreadCount ?? 0 },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { messages: data.messages ?? [], hasMore: data.hasMore === true },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    logSafeServerError("チャット取得APIエラー:", error);
    return jsonError("チャット情報の取得中にエラーが発生しました", 500);
  }
}

export async function POST(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const { id: matchId } = await context.params;

    if (!UUID_PATTERN.test(matchId)) {
      return jsonError("マッチングIDが正しくありません", 400);
    }

    const authorization = await getAuthorizedMatch(
      request,
      matchId
    );

    if (authorization.error) {
      return authorization.error;
    }

    const { currentUser } = authorization;
    const restrictionResponse = await enforceUserRestriction(currentUser.id, "partial");
    if (restrictionResponse) return restrictionResponse;

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return jsonError(
        "送信データの形式が正しくありません",
        400
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonError(
        "送信データの形式が正しくありません",
        400
      );
    }

    const input = body as Record<string, unknown>;

    const message =
      typeof input.message === "string"
        ? input.message.trim()
        : "";

    if (!message) {
      return jsonError(
        "メッセージを入力してください",
        400
      );
    }

    if (message.length > 1000) {
      return jsonError(
        "メッセージは1000文字以内で入力してください",
        400
      );
    }

    const { data: sendResult, error: messageError } = await supabase.rpc(
      "send_match_chat_message_atomic",
      {
        p_match_id: matchId,
        p_user_id: currentUser.id,
        p_message: message,
        p_line_user_id: authorization.lineUserId,
      }
    );

    if (messageError || !sendResult?.success) {
      const errorCode = sendResult?.errorCode;
      if (errorCode === "match_unavailable" || errorCode === "user_inactive") {
        return jsonError("このマッチングではチャットを利用できません", 403);
      }
      if (errorCode === "not_authorized") {
        return jsonError("このチャットを利用する権限がありません", 403);
      }
      logSafeServerError("メッセージ送信エラー:", messageError ?? { code: errorCode });
      return jsonError("メッセージの送信に失敗しました", 500);
    }

    return NextResponse.json(
      {
        message: {
          ...sendResult.message,
          isMine: true,
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    logSafeServerError("チャット送信APIエラー:", error);

    return jsonError(
      "メッセージ送信中にエラーが発生しました",
      500
    );
  }
}