
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  logProxyOperation,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

import { enforceAdminRoleForRequest } from "@/lib/admin-role-context";
export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient(undefined);

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

function jsonResponse(
  body: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(body, {
    status,
    headers: NO_STORE_HEADERS,
  });
}

export async function GET(request: NextRequest) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "facility");
    if (adminRoleResponse) return adminRoleResponse;
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    // 代理セッションCookieがあるのに有効なセッションを取得できない場合は拒否する
    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    let userId: string;

    if (proxyContext) {
      if (proxyContext.targetRole !== "facility") {
        return jsonResponse(
          { error: "施設アカウントで操作してください。" },
          403
        );
      }

      const audit = await logProxyOperation(
        proxyContext,
        request,
        "facility_matches_list_view"
      );

      if (!audit.success) {
        return jsonResponse(
          { error: "操作履歴を記録できませんでした。" },
          500
        );
      }

      userId = proxyContext.targetUserId;
    } else {
      // LINE IDトークンを取得
      const authorization = request.headers.get("authorization");
      const tokenMatch = authorization?.match(/^Bearer\s+(.+)$/i);
      const idToken = tokenMatch?.[1]?.trim() ?? "";

      if (!idToken) {
        return jsonResponse(
          {
            error:
              "LINEの本人確認情報がありません。再ログインしてください。",
          },
          401
        );
      }

      // LINE IDトークンを検証
      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return jsonResponse(
          {
            error:
              "LINEの本人確認に失敗しました。再ログインしてください。",
          },
          401
        );
      }

      // 認証済みLINEユーザーを取得
      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        return jsonResponse(
          { error: "ユーザー情報が見つかりません。" },
          404
        );
      }

      userId = user.id;
    }

    // 認証済みユーザーの施設を取得
    const { data: facility, error: facilityError } = await supabase
      .from("facilities")
      .select("id")
      .eq("user_id", userId)
      .single();

    if (facilityError || !facility) {
      return jsonResponse(
        {
          error: "施設プロフィールが見つかりません。",
        },
        404
      );
    }

    // !inner を指定し、施設所有案件に紐づくマッチングだけを取得
    const { data: matches, error: matchesError } = await supabase
      .from("matches")
      .select(`
        id,
        matched_at,
        status,
        performance_status,
        completed_at,
        performance_requests!inner (
          title,
          description,
          request_type,
          performance_date,
          start_time,
          end_time,
          area,
          venue_address,
          instruments,
          genres,
          reward,
          status
        ),
        performers (
          name,
          instruments,
          genres,
          area,
          bio,
          users (
            display_name,
            picture_url,
            avatar_type,
            avatar_emoji
          )
        )
      `)
      .eq("performance_requests.facility_id", facility.id)
      .order("matched_at", {
        ascending: false,
      })
      .limit(200);

    if (matchesError) {
      console.error(
        "施設マッチング取得エラー:",
        matchesError.code ?? "UNKNOWN"
      );

      return jsonResponse(
        {
          error: "マッチング情報の取得に失敗しました。",
        },
        500
      );
    }

    return jsonResponse({
      matches: matches ?? [],
    });
  } catch (error) {
    console.error(
      "施設マッチングAPIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return jsonResponse(
      {
        error: "サーバーエラーが発生しました。",
      },
      500
    );
  }
}
