
import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { normalizeRequiredStringArray } from "@/lib/profile-input";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import {
  getProxyOperationContextOrThrow,
  logProxyOperation,
} from "@/lib/proxy-operation";

function privateJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  return NextResponse.json(body, { ...init, headers });
}

const supabase = createLazySupabaseClient(undefined);

export async function GET(request: NextRequest) {
  try {
    let viewerUserId: string | null = null;
    const proxyContext = await getProxyOperationContextOrThrow(request);

    if (proxyContext) {
      viewerUserId = proxyContext.targetUserId;
      if (proxyContext.targetRole !== "facility") {
        return NextResponse.json(
          { error: "施設アカウントでのみ利用できます" },
          { status: 403, headers: { "Cache-Control": "no-store" } }
        );
      }


      const audit = await logProxyOperation(
        proxyContext,
        request,
        "facility_performers_list_view"
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録に失敗したため処理を中止しました" },
          { status: 500, headers: { "Cache-Control": "no-store" } }
        );
      }
    } else {
      // 通常利用時のLINE認証は従来どおり維持
      const authorization = request.headers.get("authorization");
      const match = authorization?.match(/^Bearer\s+(.+)$/i);
      const token = match?.[1]?.trim() ?? "";

      if (!token) {
        return NextResponse.json(
          { error: "ログインが必要です。再ログインしてください。" },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        );
      }

      const verified = await verifyLineBearerToken(token);

      if (!verified) {
        return NextResponse.json(
          { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        );
      }

      const { data: viewer, error: viewerError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .maybeSingle();

      if (viewerError || !viewer) {
        return NextResponse.json(
          { error: "有効なユーザーとして認証できません" },
          { status: 403, headers: { "Cache-Control": "no-store" } }
        );
      }
      viewerUserId = viewer.id;
    }
    const { data: performers, error: performersError } =
      await supabase
        .from("performers")
        .select(`
          id,
          user_id,
          name,
          instruments,
          genres,
          area,
          areas,
          bio,
          status_level,
          created_at,
          users!inner (
            display_name,
            picture_url,
            avatar_type,
            avatar_emoji
          )
        `)
        .eq("users.account_status", "active")
        .order("created_at", {
          ascending: false,
        });

    if (performersError) {
      logSafeServerError("演奏者一覧取得エラー:", performersError);

      return NextResponse.json(
        { error: "演奏者一覧の取得に失敗しました" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    const performerList = performers || [];
    const performerIds = performerList.map(
      (performer) => performer.id
    );
    const userIds = performerList
      .map((performer) => performer.user_id)
      .filter(Boolean);

    let completedMatchIds: string[] = [];

    if (performerIds.length > 0) {
      const { data: completedMatches, error: matchesError } =
        await supabase
          .from("matches")
          .select("id")
          .in("performer_id", performerIds)
          .eq("performance_status", "completed")
          .not("completed_at", "is", null);

      if (matchesError) {
        logSafeServerError("完了済みマッチング取得エラー:", matchesError);

        return NextResponse.json(
          { error: "評価情報の取得に失敗しました" },
          { status: 500, headers: { "Cache-Control": "no-store" } }
        );
      }

      completedMatchIds = (completedMatches || []).map(
        (match) => match.id
      );
    }

    let reviews: {
      reviewee_id: string;
      rating: number;
    }[] = [];

    if (userIds.length > 0 && completedMatchIds.length > 0) {
      const { data: reviewData, error: reviewError } =
        await supabase
          .from("reviews")
          .select("reviewee_id, rating")
          .in("reviewee_id", userIds)
          .is("rating_target_band_id", null)
          .in("match_id", completedMatchIds);

      if (reviewError) {
        logSafeServerError("評価取得エラー:", reviewError);

        return NextResponse.json(
          { error: "評価情報の取得に失敗しました" },
          { status: 500, headers: { "Cache-Control": "no-store" } }
        );
      }

      reviews = reviewData || [];
    }

    const performersWithReviews = performerList.map(
      (performer) => {
        const performerReviews = reviews.filter(
          (review) => review.reviewee_id === performer.user_id
        );

        const reviewCount = performerReviews.length;

        const averageRating =
          reviewCount > 0
            ? Number(
                (
                  performerReviews.reduce(
                    (sum, review) => sum + review.rating,
                    0
                  ) / reviewCount
                ).toFixed(1)
              )
            : null;

        const { user_id: _performerUserId, ...publicPerformer } = performer;

        return {
          ...publicPerformer,
          is_mine: performer.user_id === viewerUserId,
          areas:
            performer.areas?.length > 0
              ? performer.areas
              : performer.area
                ? [performer.area]
                : [],
          review_count: reviewCount,
          average_rating: averageRating,
        };
      }
    );

    return NextResponse.json(
      {
        performers: performersWithReviews,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    logSafeServerError("演奏者一覧取得エラー:", error);

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const {
      name,
      area,
      areas: submittedAreas,
      instruments,
      genres,
      bio,
      status_level,
      avatarType,
      avatarEmoji,
    } = body;

    const normalizedAreas: string[] = Array.isArray(submittedAreas)
      ? [
          ...new Set(
            submittedAreas
              .filter(
                (item: unknown): item is string =>
                  typeof item === "string"
              )
              .map((item: string) => item.trim())
              .filter(Boolean)
          ),
        ]
      : typeof area === "string" && area.trim()
        ? [area.trim()]
        : [];

    const primaryArea =
      typeof area === "string" && area.trim()
        ? area.trim()
        : normalizedAreas[0] || "";

    const normalizedInstruments = normalizeRequiredStringArray(instruments);
    const normalizedGenres = normalizeRequiredStringArray(genres);

    if (
      typeof name !== "string" ||
      !name.trim() ||
      normalizedAreas.length === 0 ||
      !normalizedInstruments ||
      !normalizedGenres
    ) {
      return privateJson(
        { error: "名前・活動エリア・楽器・ジャンルを入力してください" },
        { status: 400 }
      );
    }

    const validStatusLevels = ["beginner", "amateur", "pro"];

    if (
      typeof status_level !== "string" ||
      !validStatusLevels.includes(status_level)
    ) {
      return privateJson(
        { error: "演奏レベルを選択してください" },
        { status: 400 }
      );
    }

    // アイコン設定の検証
    const normalizedAvatarType =
      avatarType === "emoji" ? "emoji" : "line";

    if (
      avatarType !== undefined &&
      avatarType !== "line" &&
      avatarType !== "emoji"
    ) {
      return privateJson(
        { error: "アイコンの種類が正しくありません" },
        { status: 400 }
      );
    }

    if (
      normalizedAvatarType === "emoji" &&
      (typeof avatarEmoji !== "string" || !avatarEmoji.trim())
    ) {
      return privateJson(
        { error: "絵文字アイコンを選択してください" },
        { status: 400 }
      );
    }

    // LINEアクセストークンまたはIDトークンを検証
    const authorization = request.headers.get("authorization");
    const match = authorization?.match(/^Bearer\s+(.+)$/i);
    const token = match?.[1]?.trim() ?? "";

    if (!token) {
      return privateJson(
        {
          error: "LINEの本人確認情報がありません。再ログインしてください。",
        },
        { status: 401 }
      );
    }

    const verified = await verifyLineBearerToken(token);

    if (!verified) {
      return privateJson(
        {
          error: "LINEの本人確認に失敗しました。再ログインしてください。",
        },
        { status: 401 }
      );
    }

    const lineUserId = verified.userId;

    const { data: user, error: userError } = await supabase
      .from("users")
      .select("id, user_type")
      .eq("line_user_id", lineUserId)
      .eq("account_status", "active")
      .single();

    if (userError || !user) {
      logSafeServerError("ユーザー取得エラー:", userError);

      return privateJson(
        { error: "ユーザー情報が見つかりません" },
        { status: 404 }
      );
    }

    if (lineUserId === process.env.ADMIN_LINE_USER_ID?.trim()) {
      const role = await getAdminActiveRoleContextForIdentity(request, lineUserId, false);
      if (!role.ok || role.role !== "performer" || role.userId !== user.id) {
        return privateJson({ error: "演奏者ロールを選択してください" }, { status: role.ok ? 403 : role.response.status });
      }
    } else if (user.user_type !== "performer") {
      return privateJson({ error: "演奏者プロフィールの新規登録は演奏者アカウントでのみ行えます" }, { status: 403 });
    }

    const restriction = await enforceUserRestriction(user.id, "partial");
    if (restriction) return restriction;

    const { data: profileResult, error: profileError } = await supabase.rpc(
      "create_performer_profile_with_avatar",
      {
        p_user_id: user.id,
        p_name: name.trim(),
        p_area: primaryArea,
        p_areas: normalizedAreas,
        p_instruments: normalizedInstruments,
        p_genres: normalizedGenres,
        p_bio: typeof bio === "string" ? bio : "",
        p_status_level: status_level,
        p_avatar_type: normalizedAvatarType,
        p_avatar_emoji:
          normalizedAvatarType === "emoji" ? avatarEmoji.trim() : null,
      }
    );

    if (profileError || !profileResult?.success || !profileResult.performer) {
      console.error(
        "演奏者プロフィール登録エラー:",
        profileError?.code ?? "RPC_FAILED"
      );
      return privateJson(
        { error: profileResult?.error || "演奏者プロフィールの登録に失敗しました" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    return privateJson({
      success: true,
      performer: profileResult.performer,
    });
  } catch (error) {
    logSafeServerError("演奏者登録エラー:", error);

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
