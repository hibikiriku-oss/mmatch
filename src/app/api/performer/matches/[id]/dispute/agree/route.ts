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
    // ----------------------------------------
    // 1. 代理セッション確認
    // ----------------------------------------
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
      .select("id, performer_id, band_id")
      .eq("id", matchId)
      .maybeSingle();

    if (matchError) {
      console.error(
        "取り下げ同意対象の取得エラー:",
        matchError.code ?? "UNKNOWN"
      );

      return NextResponse.json(
        { error: "マッチング情報の取得に失敗しました" },
        { status: 500 }
      );
    }

    if (!match) {
      return NextResponse.json(
        { error: "マッチングが見つからないか、操作する権限がありません" },
        { status: 404 }
      );
    }

    // ----------------------------------------
    // 5. 同意権限の確認
    // ----------------------------------------
    if (match.band_id) {
      // バンドマッチングは、現在のアクティブなリーダーだけが同意可能
      const { data: membership, error: membershipError } = await supabase
        .from("band_members")
        .select("role")
        .eq("band_id", match.band_id)
        .eq("performer_id", performer.id)
        .eq("status", "active")
        .maybeSingle();

      if (membershipError) {
        console.error(
          "バンド取り下げ同意権限の確認エラー:",
          membershipError.code ?? "UNKNOWN"
        );

        return NextResponse.json(
          { error: "操作権限を確認できませんでした" },
          { status: 500 }
        );
      }

      if (!membership || membership.role !== "leader") {
        return NextResponse.json(
          { error: "バンドの取り下げ同意はリーダーのみ行えます" },
          { status: 403 }
        );
      }
    } else {
      // 個人マッチングは従来どおり本人だけが同意可能
      if (match.performer_id !== performer.id) {
        return NextResponse.json(
          { error: "マッチングが見つからないか、操作する権限がありません" },
          { status: 404 }
        );
      }
    }

    // ----------------------------------------
    // 6. 代理操作の監査ログ
    // ----------------------------------------
    // DB関数による更新より先に記録する。
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_completion_dispute_agreed",
        {
          match_id: match.id,
          band_id: match.band_id,
        }
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "操作記録に失敗したため同意を登録できません" },
          { status: 500 }
        );
      }
    }

    // ----------------------------------------
    // 7. 取り下げへの同意を登録
    // ----------------------------------------
    const { data, error } = await supabase.rpc(
      "agree_completion_dispute",
      {
        p_match_id: matchId,
        p_side: "performer",
      }
    );

    if (error) {
      console.error(
        "演奏者側の取り下げ同意エラー:",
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
      "演奏者側の取り下げ同意APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return NextResponse.json(
      { error: "取り下げへの同意処理に失敗しました" },
      { status: 500 }
    );
  }
}
