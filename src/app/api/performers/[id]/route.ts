import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { getProxyOperationContextOrThrow, logProxyOperation } from "@/lib/proxy-operation";

const supabase = createLazySupabaseClient(undefined);

const noStoreHeaders = {
  "Cache-Control": "no-store",
};

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const proxyContext = await getProxyOperationContextOrThrow(request);

    if (proxyContext) {
      if (proxyContext.targetRole !== "facility") {
        return NextResponse.json(
          { error: "施設アカウントのみ閲覧できます" },
          { status: 403, headers: noStoreHeaders }
        );
      }

      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_detail_view"
      );
      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録に失敗したため処理を中止しました" },
          { status: 500, headers: noStoreHeaders }
        );
      }
    } else {
      // LINEログイン確認
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice(7)
        : null;

      if (!idToken) {
        return NextResponse.json(
          { error: "ログインが必要です" },
          { status: 401, headers: noStoreHeaders }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return NextResponse.json(
          {
            error:
              "LINEの本人確認に失敗しました。再ログインしてください。",
          },
          { status: 401, headers: noStoreHeaders }
        );
      }

      const { data: viewer, error: viewerError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .maybeSingle();

      if (viewerError) {
        console.error("Viewer account lookup failed:", viewerError.code ?? "UNKNOWN");
        return NextResponse.json(
          { error: "ユーザー情報の確認に失敗しました" },
          { status: 500, headers: noStoreHeaders }
        );
      }

      if (!viewer) {
        return NextResponse.json(
          { error: "有効なユーザーとして認証できません" },
          { status: 403, headers: noStoreHeaders }
        );
      }

    }

    const { id } = await context.params;

    if (!id) {
      return NextResponse.json(
        { error: "演奏者IDが指定されていません" },
        { status: 400, headers: noStoreHeaders }
      );
    }

    const { data: performer, error } = await supabase
      .from("performers")
      .select(`
        id,
        user_id,
        name,
        instruments,
        genres,
        area,
        bio,
        users!inner (
          picture_url
        )
      `)
      .eq("id", id)
      .eq("users.account_status", "active")
      .maybeSingle();

    if (error) {
      logSafeServerError("Performer lookup failed:", error);
      return NextResponse.json(
        { error: "演奏者情報の取得に失敗しました" },
        { status: 500, headers: noStoreHeaders }
      );
    }

    if (!performer) {
      return NextResponse.json(
        { error: "演奏者が見つかりません" },
        { status: 404, headers: noStoreHeaders }
      );
    }

    const { data: completedMatches, error: matchesError } =
      await supabase
        .from("matches")
        .select("id")
        .eq("performer_id", performer.id)
        .eq("performance_status", "completed")
        .not("completed_at", "is", null);

    if (matchesError) {
      logSafeServerError("Completed matches lookup failed:", matchesError);
      return NextResponse.json(
        { error: "レビュー情報の取得に失敗しました" },
        { status: 500, headers: noStoreHeaders }
      );
    }

    const completedMatchIds = (completedMatches ?? []).map(
      (match) => match.id
    );

    let reviews: {
      rating: number;
      comment: string | null;
      created_at: string;
    }[] = [];

    if (completedMatchIds.length > 0) {
      const { data: completedReviews, error: reviewsError } =
        await supabase
          .from("reviews")
          .select("match_id, rating, comment, created_at")
          .eq("reviewee_id", performer.user_id)
          .is("rating_target_band_id", null)
          .in("match_id", completedMatchIds)
          .order("created_at", { ascending: false });

      if (reviewsError) {
        logSafeServerError("Reviews lookup failed:", reviewsError);
        return NextResponse.json(
          { error: "レビュー情報の取得に失敗しました" },
          { status: 500, headers: noStoreHeaders }
        );
      }

      reviews = (completedReviews ?? []).map((review) => ({
        rating: review.rating,
        comment: review.comment,
        created_at: review.created_at,
      }));
    }

    const reviewCount = reviews.length;
    const rating =
      reviewCount > 0
        ? Number(
            (
              reviews.reduce((sum, review) => sum + review.rating, 0) /
              reviewCount
            ).toFixed(1)
          )
        : null;

    // 内部処理用のuser_idはAPIレスポンスに含めない
    const {
      user_id: _userId,
      ...publicPerformer
    } = performer;

    return NextResponse.json(
      {
        performer: publicPerformer,
        rating,
        review_count: reviewCount,
        reviews,
      },
      { headers: noStoreHeaders }
    );
  } catch (error) {
    logSafeServerError("Performer API error:", error);
    return NextResponse.json(
      { error: "演奏者情報の取得中にエラーが発生しました" },
      { status: 500, headers: noStoreHeaders }
    );
  }
}
