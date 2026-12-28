
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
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

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "facility");
    if (adminRoleResponse) return adminRoleResponse;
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
          { error: "施設アカウントで操作してください。" },
          { status: 403 }
        );
      }

      if (!isSameOriginRequest(request)) {
        return NextResponse.json(
          { error: "不正なリクエストです。" },
          { status: 403 }
        );
      }

      userId = proxyContext.targetUserId;
    } else {
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";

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

      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        return NextResponse.json(
          { error: "ユーザーが見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    const restriction = await enforceUserRestriction(userId, "full");
    if (restriction) return restriction;

    const { id: matchId } = await params;

    if (!UUID_PATTERN.test(matchId)) {
      return NextResponse.json(
        { error: "マッチングIDが不正です" },
        { status: 400 }
      );
    }

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "申し立て理由を入力してください" },
        { status: 400 }
      );
    }

    const reason =
      typeof body === "object" &&
      body !== null &&
      "reason" in body &&
      typeof body.reason === "string"
        ? body.reason.trim()
        : "";

    if (!reason) {
      return NextResponse.json(
        { error: "申し立て理由を入力してください" },
        { status: 400 }
      );
    }

    if (reason.length > 1000) {
      return NextResponse.json(
        { error: "申し立て理由は1000文字以内で入力してください" },
        { status: 400 }
      );
    }

    const { data: facility, error: facilityError } = await supabase
      .from("facilities")
      .select("id")
      .eq("user_id", userId)
      .single();

    if (facilityError || !facility) {
      return NextResponse.json(
        { error: "施設プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    const { data: rawMatch, error: matchError } = await supabase
      .from("matches")
      .select(`
        id,
        status,
        performance_status,
        completion_disputed_at,
        performance_requests!inner (
          facility_id
        )
      `)
      .eq("id", matchId)
      .single();

    if (matchError || !rawMatch) {
      return NextResponse.json(
        { error: "マッチングが見つかりません" },
        { status: 404 }
      );
    }

    const match = rawMatch as unknown as {
      id: string;
      status: string;
      performance_status: string;
      completion_disputed_at: string | null;
      performance_requests:
        | { facility_id: string }
        | { facility_id: string }[];
    };

    const performanceRequest = Array.isArray(match.performance_requests)
      ? match.performance_requests[0]
      : match.performance_requests;

    if (
      !performanceRequest ||
      performanceRequest.facility_id !== facility.id
    ) {
      return NextResponse.json(
        { error: "このマッチングを操作する権限がありません" },
        { status: 403 }
      );
    }

    if (match.status !== "active") {
      return NextResponse.json(
        { error: "有効なマッチングではありません" },
        { status: 400 }
      );
    }

    if (
      match.performance_status === "completed" ||
      match.performance_status === "cancelled"
    ) {
      return NextResponse.json(
        {
          error:
            "完了またはキャンセル済みの演奏には申し立てできません",
        },
        { status: 400 }
      );
    }

    if (match.completion_disputed_at) {
      return NextResponse.json(
        { error: "この演奏にはすでに異議申し立てがあります" },
        { status: 409 }
      );
    }

    // 代理操作の場合はDB登録前に監査ログを保存する
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "facility_completion_dispute_create",
        { matchId }
      );

      if (!audit.success) {
        return NextResponse.json(
          {
            error:
              "操作履歴を記録できなかったため、異議申し立てを中止しました。",
          },
          { status: 500 }
        );
      }
    }

    // matchesの更新と管理者対応案件の作成をDB側で一括実行
    const { data: caseId, error: disputeError } = await supabase.rpc(
      "register_completion_dispute",
      {
        p_match_id: matchId,
        p_disputed_by: "facility",
        p_reason: reason,
        p_user_id: userId,
      }
    );

    if (disputeError) {
      console.error(
        "施設側の異議申し立てエラー:",
        disputeError.code ?? "UNKNOWN"
      );

      const errorMessage = disputeError.message ?? "";

      if (
        errorMessage.includes("Dispute already exists") ||
        errorMessage.includes("duplicate key") ||
        errorMessage.includes("idx_dispute_admin_cases_one_open_per_match")
      ) {
        return NextResponse.json(
          { error: "この演奏にはすでに異議申し立てがあります" },
          { status: 409 }
        );
      }

      if (
        errorMessage.includes("Match is not active") ||
        errorMessage.includes("already completed or cancelled")
      ) {
        return NextResponse.json(
          {
            error:
              "演奏状況が変更されています。画面を再読み込みしてください",
          },
          { status: 409 }
        );
      }

      return NextResponse.json(
        { error: "異議申し立ての登録に失敗しました" },
        { status: 500 }
      );
    }

    if (!caseId) {
      console.error("異議申し立ての管理者案件IDが返されませんでした");
      return NextResponse.json(
        { error: "異議申し立ての登録に失敗しました" },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: "異議申し立てを登録しました",
    });
  } catch (error) {
    console.error(
      "施設側の異議申し立てAPIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "異議申し立ての処理に失敗しました" },
      { status: 500 }
    );
  }
}
