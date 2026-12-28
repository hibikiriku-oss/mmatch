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
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    // 無効な代理セッションCookieがある場合は通常認証へ流さず拒否
    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    // 代理操作による更新は同一オリジンからのみ許可
    if (proxyContext && !isSameOriginRequest(request)) {
      return NextResponse.json(
        { error: "不正なリクエストです。" },
        { status: 403 }
      );
    }

    if (proxyContext && proxyContext.targetRole !== "performer") {
      return NextResponse.json(
        { error: "演奏者アカウントのみ利用できます" },
        { status: 403 }
      );
    }

    const { id: matchId } = await params;

    if (!UUID_PATTERN.test(matchId)) {
      return NextResponse.json(
        { error: "マッチングIDが不正です" },
        { status: 400 }
      );
    }

    // ----------------------------------------
    // 1. 申し立て理由を検証
    // ----------------------------------------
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

    // ----------------------------------------
    // 2. 通常LINE認証または管理者代理セッション
    // ----------------------------------------
    let userId: string;

    if (proxyContext) {
      userId = proxyContext.targetUserId;

      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("id", userId)
        .eq("account_status", "active")
        .maybeSingle();

      if (userError) {
        console.error(
          "代理対象ユーザー取得エラー:",
          userError.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "ユーザー情報を取得できませんでした" },
          { status: 500 }
        );
      }

      if (!user) {
        return NextResponse.json(
          { error: "ユーザーが見つかりません" },
          { status: 404 }
        );
      }
    } else {
      const authorization = request.headers.get("authorization");
      const idToken =
        authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";

      if (!idToken) {
        return NextResponse.json(
          { error: "LINEの本人確認情報がありません。再ログインしてください。" },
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

    // ----------------------------------------
    // 3. 演奏者プロフィール取得
    // ----------------------------------------
    const { data: performer, error: performerError } = await supabase
      .from("performers")
      .select("id")
      .eq("user_id", userId)
      .single();

    if (performerError || !performer) {
      return NextResponse.json(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    // ----------------------------------------
    // 4. マッチング取得
    // ----------------------------------------
    const { data: match, error: matchError } = await supabase
      .from("matches")
      .select(`
        id,
        status,
        performance_status,
        performer_id,
        band_id,
        completion_disputed_at
      `)
      .eq("id", matchId)
      .maybeSingle();

    if (matchError) {
      console.error(
        "異議申し立て対象の取得エラー:",
        matchError.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        { error: "マッチング情報の取得に失敗しました" },
        { status: 500 }
      );
    }

    if (!match) {
      return NextResponse.json(
        { error: "マッチングが見つかりません" },
        { status: 404 }
      );
    }

    // ----------------------------------------
    // 5. 異議申し立ての権限確認
    // ----------------------------------------
    if (match.band_id) {
      // バンドの場合、現在のアクティブなリーダーだけが申し立て可能
      const { data: membership, error: membershipError } = await supabase
        .from("band_members")
        .select("role")
        .eq("band_id", match.band_id)
        .eq("performer_id", performer.id)
        .eq("status", "active")
        .maybeSingle();

      if (membershipError) {
        console.error(
          "バンド申し立て権限の確認エラー:",
          membershipError.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "操作権限を確認できませんでした" },
          { status: 500 }
        );
      }

      if (!membership || membership.role !== "leader") {
        return NextResponse.json(
          { error: "バンドの異議申し立てはリーダーのみ行えます" },
          { status: 403 }
        );
      }
    } else {
      // 個人マッチングは本人だけが申し立て可能
      if (match.performer_id !== performer.id) {
        return NextResponse.json(
          { error: "マッチングが見つからないか、操作する権限がありません" },
          { status: 404 }
        );
      }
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
        { error: "完了またはキャンセル済みの演奏には申し立てできません" },
        { status: 400 }
      );
    }

    if (match.completion_disputed_at) {
      return NextResponse.json(
        { error: "この演奏にはすでに異議申し立てがあります" },
        { status: 409 }
      );
    }

    // ----------------------------------------
    // 6. 代理操作の監査ログ
    // ----------------------------------------
    // 権限確認後、DB関数による更新より先に記録する。
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_completion_dispute_registered",
        {
          match_id: match.id,
          band_id: match.band_id,
          reason,
        }
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録に失敗したため異議申し立てを登録できません" },
          { status: 500 }
        );
      }
    }

    // ----------------------------------------
    // 7. 異議申し立てを登録
    // ----------------------------------------
    // matchesの更新と管理者対応案件の作成をDB側で一括実行
    // 代理操作の場合も、p_user_idには代理対象ユーザーのIDを渡す。
    const { data: caseId, error: disputeError } = await supabase.rpc(
      "register_completion_dispute",
      {
        p_match_id: matchId,
        p_disputed_by: "performer",
        p_reason: reason,
        p_user_id: userId,
      }
    );

    if (disputeError) {
      console.error(
        "演奏者側の異議申し立てエラー:",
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
      "演奏者側の異議申し立てAPIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "異議申し立ての処理に失敗しました" },
      { status: 500 }
    );
  }
}
