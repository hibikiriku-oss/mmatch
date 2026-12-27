
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import {
  getProxyOperationContextOrThrow,
  logProxyOperation,
} from "@/lib/proxy-operation";

const supabase = createLazySupabaseClient(undefined);

const noStoreHeaders = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const { id } = await context.params;

    if (!id) {
      return NextResponse.json(
        { error: "演奏者IDが指定されていません" },
        { status: 400, headers: noStoreHeaders }
      );
    }

    const proxyContext = await getProxyOperationContextOrThrow(request);
    let viewerUserId: string | null = null;

    if (proxyContext) {
      if (proxyContext.targetRole !== "performer") {
        return NextResponse.json(
          { error: "演奏者アカウントで操作してください" },
          { status: 403, headers: noStoreHeaders }
        );
      }

      viewerUserId = proxyContext.targetUserId;
    } else {
      const authorization = request.headers.get("authorization");
      const match = authorization?.match(/^Bearer\s+(.+)$/i);
      const token = match?.[1]?.trim() ?? "";

      if (!token) {
        return NextResponse.json(
          { error: "ログインが必要です" },
          { status: 401, headers: noStoreHeaders }
        );
      }

      const verified = await verifyLineBearerToken(token);

      if (!verified?.userId) {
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
        console.error(
          "Viewer account lookup failed:",
          viewerError.code ?? "UNKNOWN"
        );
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

      viewerUserId = viewer.id;
    }

    const { data: performer, error: performerError } = await supabase
      .from("performers")
      .select("id, user_id, name, users!inner(id)")
      .eq("id", id)
      .eq("users.account_status", "active")
      .maybeSingle();

    if (performerError) {
      console.error("Performer lookup failed:", performerError);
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

    // 代理操作では、自分が操作している演奏者の評価だけを閲覧可能にする。
    if (proxyContext && performer.user_id !== viewerUserId) {
      return NextResponse.json(
        { error: "この演奏者の評価を閲覧する権限がありません" },
        { status: 403, headers: noStoreHeaders }
      );
    }

    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_reviews_view"
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録を保存できないため閲覧を中止しました" },
          { status: 500, headers: noStoreHeaders }
        );
      }
    }

    const { data: completedMatches, error: matchesError } =
      await supabase
        .from("matches")
        .select("id")
        .eq("performer_id", performer.id)
        .eq("performance_status", "completed")
        .not("completed_at", "is", null);

    if (matchesError) {
      console.error("Completed matches lookup failed:", matchesError);
      return NextResponse.json(
        { error: "レビュー情報の取得に失敗しました" },
        { status: 500, headers: noStoreHeaders }
      );
    }

    const completedMatchIds = (completedMatches ?? []).map(
      (match) => match.id
    );

    let reviewList: {
      id: string;
      rating: number;
      comment: string | null;
      created_at: string;
      reviewer_id: string;
    }[] = [];

    if (completedMatchIds.length > 0) {
      const { data: reviews, error: reviewsError } =
        await supabase
          .from("reviews")
          .select("id, match_id, rating, comment, created_at, reviewer_id")
          .eq("reviewee_id", performer.user_id)
          .is("rating_target_band_id", null)
          .in("match_id", completedMatchIds)
          .order("created_at", { ascending: false });

      if (reviewsError) {
        console.error("Reviews lookup failed:", reviewsError);
        return NextResponse.json(
          { error: "レビュー情報の取得に失敗しました" },
          { status: 500, headers: noStoreHeaders }
        );
      }

      reviewList = reviews ?? [];
    }

    const reviewCount = reviewList.length;
    const averageRating =
      reviewCount > 0
        ? reviewList.reduce((total, review) => total + review.rating, 0) /
          reviewCount
        : 0;

    const reviewerIds = Array.from(
      new Set(reviewList.map((review) => review.reviewer_id))
    );

    let reviewerMap: Record<string, string> = {};

    if (reviewerIds.length > 0) {
      const { data: reviewers, error: reviewersError } =
        await supabase
          .from("users")
          .select("id, display_name")
          .in("id", reviewerIds);

      if (reviewersError) {
        console.error("Reviewer lookup failed:", reviewersError);
      } else {
        reviewerMap = Object.fromEntries(
          (reviewers ?? []).map((reviewer) => [
            reviewer.id,
            reviewer.display_name || "匿名ユーザー",
          ])
        );
      }
    }

    const formattedReviews = reviewList.map((review) => ({
      id: review.id,
      rating: review.rating,
      comment: review.comment,
      created_at: review.created_at,
      reviewer_name: reviewerMap[review.reviewer_id] || "匿名ユーザー",
    }));

    return NextResponse.json(
      {
        performer: {
          id: performer.id,
          name: performer.name,
        },
        average_rating: Math.round(averageRating * 10) / 10,
        review_count: reviewCount,
        reviews: formattedReviews,
      },
      { headers: noStoreHeaders }
    );
  } catch (error) {
    console.error("Performer reviews API error:", error);
    return NextResponse.json(
      { error: "レビュー情報の取得に失敗しました" },
      { status: 500, headers: noStoreHeaders }
    );
  }
}
