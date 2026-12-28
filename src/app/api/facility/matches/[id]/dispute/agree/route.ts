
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

    // 代理操作の場合はDB処理前に監査ログを保存する
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "facility_completion_dispute_agree",
        { matchId }
      );

      if (!audit.success) {
        return NextResponse.json(
          {
            error:
              "操作履歴を記録できなかったため、同意処理を中止しました。",
          },
          { status: 500 }
        );
      }
    }

    const { data, error } = await supabase.rpc(
      "agree_completion_dispute",
      {
        p_match_id: matchId,
        p_side: "facility",
      }
    );

    if (error) {
      console.error(
        "施設側の取り下げ同意エラー:",
        error.code ?? "UNKNOWN"
      );

      if (error.message.includes("no_active_dispute")) {
        return NextResponse.json(
          { error: "現在、取り下げ対象の異議申し立てはありません" },
          { status: 409 }
        );
      }

      if (error.message.includes("match_not_active")) {
        return NextResponse.json(
          { error: "現在の演奏状況では同意を登録できません" },
          { status: 409 }
        );
      }

      return NextResponse.json(
        { error: "取り下げへの同意登録に失敗しました" },
        { status: 500 }
      );
    }

    return NextResponse.json(data);
  } catch (error) {
    console.error(
      "施設側の取り下げ同意APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "取り下げへの同意処理に失敗しました" },
      { status: 500 }
    );
  }
}
