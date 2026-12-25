import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  logProxyOperation,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

import { enforceAdminRoleForRequest } from "@/lib/admin-role-context";
const supabase = createLazySupabaseClient(undefined);

export async function GET(request: NextRequest) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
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
          { error: "演奏者アカウントのみ利用できます。" },
          { status: 403 }
        );
      }

      userId = proxyContext.targetUserId;
    } else {
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";

      if (!idToken) {
        return NextResponse.json(
          { error: "ログインが必要です。再ログインしてください。" },
          { status: 401 }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return NextResponse.json(
          { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
          { status: 401 }
        );
      }

      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .maybeSingle();

      if (userError) throw userError;

      if (!user) {
        return NextResponse.json(
          { error: "有効なアカウントが見つかりません。" },
          { status: 403 }
        );
      }

      userId = user.id;
    }

    // ----------------------------------------
    // 2. 演奏者プロフィールを取得
    // ----------------------------------------
    const { data: performer, error: performerError } = await supabase
      .from("performers")
      .select("id")
      .eq("user_id", userId)
      .maybeSingle();

    if (performerError) throw performerError;

    if (!performer) {
      return NextResponse.json(
        { error: "演奏者プロフィールが見つかりません。" },
        { status: 404 }
      );
    }

    const performerId = performer.id;

    // ----------------------------------------
    // 3. 代理操作の閲覧監査ログ
    // ----------------------------------------
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_lesson_history_view"
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録に失敗したため履歴を表示できません。" },
          { status: 500 }
        );
      }
    }

    // ----------------------------------------
    // 4. レッスン履歴を取得
    // ----------------------------------------
    const offerColumns = `
      id,
      performer_id,
      title,
      area,
      address,
      lesson_date,
      start_time,
      end_time,
      lesson_fee,
      status
    `;

    // 講師募集と受講応募は独立した取得なので並列化する。
    const [ownedResult, applicationsResult] = await Promise.all([
      supabase
        .from("lesson_offers")
        .select(offerColumns)
        .eq("performer_id", performerId)
        .order("created_at", { ascending: false }),
      supabase
        .from("lesson_applications")
        .select(`
          id,
          lesson_offer_id,
          applicant_performer_id,
          message,
          status,
          matched_at,
          completed_at,
          created_at
        `)
        .eq("applicant_performer_id", performerId)
        .order("created_at", { ascending: false }),
    ]);

    if (ownedResult.error) throw ownedResult.error;
    if (applicationsResult.error) throw applicationsResult.error;
    const ownedOffers = ownedResult.data || [];
    const applications = applicationsResult.data || [];

    const offerIds = Array.from(
      new Set((applications || []).map((item) => item.lesson_offer_id))
    );

    let appliedOffers: any[] = [];

    if (offerIds.length > 0) {
      const { data, error } = await supabase
        .from("lesson_offers")
        .select(offerColumns)
        .in("id", offerIds);

      if (error) throw error;
      appliedOffers = data || [];
    }

    const offerById = new Map(
      appliedOffers.map((offer) => [offer.id, offer])
    );

    const ownedOfferIds = ownedOffers.map((offer) => offer.id);
    let teacherApplications: any[] = [];
    if (ownedOfferIds.length > 0) {
      const { data, error } = await supabase
        .from("lesson_applications")
        .select("id, lesson_offer_id, applicant_performer_id, status, matched_at, completed_at, created_at")
        .in("lesson_offer_id", ownedOfferIds)
        .in("status", ["matched", "cancelled"])
        .order("matched_at", { ascending: false });
      if (error) throw error;
      teacherApplications = data || [];
    }

    const lessons = [
      ...(ownedOffers || []).map((offer) => ({
        id: `teacher-${offer.id}`,
        offer_id: offer.id,
        role: "teacher",
        title: offer.title,
        area: offer.area,
        address: offer.address,
        lesson_date: offer.lesson_date,
        start_time: offer.start_time,
        end_time: offer.end_time,
        lesson_fee: offer.lesson_fee,
        status: offer.status,
        application_status: null,
      })),
      ...teacherApplications.map((application) => {
        const offer = ownedOffers.find((item) => item.id === application.lesson_offer_id);
        return {
          id: `teacher-match-${application.id}`,
          offer_id: application.lesson_offer_id,
          role: "teacher",
          title: offer?.title || "レッスン",
          area: offer?.area || null,
          address: offer?.address || null,
          lesson_date: offer?.lesson_date || null,
          start_time: offer?.start_time || null,
          end_time: offer?.end_time || null,
          lesson_fee: offer?.lesson_fee ?? null,
          status: offer?.status || null,
          application_status: application.status,
          matched_at: application.matched_at,
          completed_at: application.completed_at,
        };
      }),

      ...(applications || []).map((application) => {
        const offer = offerById.get(application.lesson_offer_id);

        return {
          id: `student-${application.id}`,
          offer_id: application.lesson_offer_id,
          role: "student",
          title: offer?.title || "レッスン",
          area: offer?.area || null,
          address:
            application.status === "matched"
              ? offer?.address || null
              : null,
          lesson_date: offer?.lesson_date || null,
          start_time: offer?.start_time || null,
          end_time: offer?.end_time || null,
          lesson_fee: offer?.lesson_fee ?? null,
          status: offer?.status || null,
          application_status: application.status,
          matched_at: application.matched_at,
          completed_at: application.completed_at,
        };
      }),
    ];

    return NextResponse.json(
      { lessons },
      {
        headers: {
          "Cache-Control": "private, no-store, max-age=0",
        },
      }
    );
  } catch (error) {
    logSafeServerError("マイイベント：レッスン履歴取得エラー", error);

    return NextResponse.json(
      { error: "レッスン履歴を取得できませんでした。" },
      { status: 500 }
    );
  }
}
