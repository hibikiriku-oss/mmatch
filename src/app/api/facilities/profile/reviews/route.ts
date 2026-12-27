import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { getProxyOperationContextOrThrow, logProxyOperation } from "@/lib/proxy-operation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient(undefined);
const noStoreHeaders = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export async function GET(request: NextRequest) {
  try {
    const proxyContext = await getProxyOperationContextOrThrow(request);
    let facilityUserId: string;

    if (proxyContext) {
      if (proxyContext.targetRole !== "facility") {
        return NextResponse.json({ error: "施設アカウントで操作してください。" }, { status: 403, headers: noStoreHeaders });
      }
      facilityUserId = proxyContext.targetUserId;
    } else {
      const authorization = request.headers.get("authorization");
      const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
      if (!token) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401, headers: noStoreHeaders });

      const verified = await verifyLineBearerToken(token);
      if (!verified?.userId) return NextResponse.json({ error: "LINEの本人確認に失敗しました。再ログインしてください。" }, { status: 401, headers: noStoreHeaders });

      let userQuery = supabase.from("users").select("id, user_type, account_status").eq("line_user_id", verified.userId);
      if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
        const roleContext = await getAdminActiveRoleContextForIdentity(request, verified.userId, true);
        if (!roleContext.ok) return NextResponse.json({ error: "施設ロールを選択してください。" }, { status: roleContext.response.status, headers: noStoreHeaders });
        if (roleContext.role !== "facility") return NextResponse.json({ error: "施設ロールを選択してください。" }, { status: 403, headers: noStoreHeaders });
        facilityUserId = roleContext.userId;
      } else {
        const { data: user, error } = await userQuery.eq("account_status", "active").maybeSingle();
        if (error || !user || user.user_type !== "facility") return NextResponse.json({ error: "有効な施設アカウントを確認できません。" }, { status: 403, headers: noStoreHeaders });
        facilityUserId = user.id;
      }
    }

    const { data: facility, error: facilityError } = await supabase
      .from("facilities").select("id, user_id, name").eq("user_id", facilityUserId).maybeSingle();
    if (facilityError || !facility) return NextResponse.json({ error: "施設プロフィールが見つかりません。" }, { status: 404, headers: noStoreHeaders });

    const { data: requests, error: requestsError } = await supabase
      .from("performance_requests").select("id").eq("facility_id", facility.id);
    if (requestsError) throw requestsError;
    const requestIds = (requests ?? []).map((item) => item.id);

    let matchIds: string[] = [];
    if (requestIds.length) {
      const { data: matches, error: matchesError } = await supabase
        .from("matches").select("id").in("request_id", requestIds)
        .eq("performance_status", "completed").not("completed_at", "is", null);
      if (matchesError) throw matchesError;
      matchIds = (matches ?? []).map((item) => item.id);
    }

    let reviews: { id: string; rating: number; comment: string | null; created_at: string; reviewer_id: string }[] = [];
    if (matchIds.length) {
      const { data, error } = await supabase.from("reviews")
        .select("id, rating, comment, created_at, reviewer_id")
        .eq("reviewee_id", facilityUserId).in("match_id", matchIds)
        .order("created_at", { ascending: false });
      if (error) throw error;
      reviews = data ?? [];
    }

    const reviewerIds = [...new Set(reviews.map((review) => review.reviewer_id))];
    let reviewerNames: Record<string, string> = {};
    if (reviewerIds.length) {
      const { data, error } = await supabase.from("users").select("id, display_name").in("id", reviewerIds);
      if (error) throw error;
      reviewerNames = Object.fromEntries((data ?? []).map((user) => [user.id, user.display_name || "匿名ユーザー"]));
    }

    if (proxyContext) {
      const audit = await logProxyOperation(proxyContext, request, "facility_reviews_view");
      if (!audit.success) return NextResponse.json({ error: "操作記録を保存できないため閲覧を中止しました。" }, { status: 500, headers: noStoreHeaders });
    }

    const count = reviews.length;
    const average = count ? reviews.reduce((sum, review) => sum + review.rating, 0) / count : 0;
    return NextResponse.json({
      facility: { id: facility.id, name: facility.name },
      average_rating: Math.round(average * 10) / 10,
      review_count: count,
      reviews: reviews.map((review) => ({
        id: review.id, rating: review.rating, comment: review.comment,
        created_at: review.created_at,
        reviewer_name: reviewerNames[review.reviewer_id] || "匿名ユーザー",
      })),
    }, { headers: noStoreHeaders });
  } catch (error) {
    console.error("Facility reviews API error:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "評価情報を取得できませんでした。" }, { status: 500, headers: noStoreHeaders });
  }
}
