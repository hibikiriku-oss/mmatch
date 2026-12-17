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
function privateJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  return NextResponse.json(body, { ...init, headers });
}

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
        return privateJson(
          { error: "演奏者アカウントのみ閲覧できます" },
          { status: 403 }
        );
      }

      userId = proxyContext.targetUserId;
    } else {
      // LINE IDトークンを検証
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";

      if (!idToken) {
        return privateJson(
          {
            error:
              "LINEの本人確認情報がありません。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return privateJson(
          {
            error:
              "LINEの本人確認に失敗しました。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      // 通常ユーザーは検証済みLINE IDからDBユーザーを特定
      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        return privateJson(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    // ----------------------------------------
    // 2. 演奏者プロフィールを取得
    // ----------------------------------------
    const { data: performer, error: performerError } = await supabase
      .from("performers")
      .select("id, user_id")
      .eq("user_id", userId)
      .single();

    if (performerError || !performer) {
      return privateJson(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    // ----------------------------------------
    // 3. 代理操作の監査ログ
    // ----------------------------------------
    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_invitations_list_view",
        { performer_id: performer.id }
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録に失敗したため閲覧を中止しました" },
          { status: 500 }
        );
      }
    }

    // ----------------------------------------
    // 4. 施設からの直接依頼を取得
    // ----------------------------------------
    const {
      data: applications,
      error: applicationsError,
    } = await supabase
      .from("applications")
      .select(
        `
        id,
        request_id,
        performer_id,
        message,
        status,
        source,
        created_at
        `
      )
      .eq("performer_id", performer.id)
      .eq("source", "facility_invite")
      .order("created_at", { ascending: false });

    if (applicationsError) {
      console.error(
        "依頼取得エラー:",
        applicationsError.code ?? "UNKNOWN"
      );

      return privateJson(
        { error: "演奏依頼の取得に失敗しました" },
        { status: 500 }
      );
    }

    // 依頼がなければ、ここで終了
    if (!applications || applications.length === 0) {
      return privateJson({ invitations: [] });
    }

    // ----------------------------------------
    // 5. 案件IDを重複なく取得
    // ----------------------------------------
    const requestIds = [
      ...new Set(
        applications
          .map((application) => application.request_id)
          .filter((id): id is string => Boolean(id))
      ),
    ];

    if (requestIds.length === 0) {
      return privateJson({ invitations: [] });
    }

    // ----------------------------------------
    // 6. 案件情報をまとめて取得
    // ----------------------------------------
    const {
      data: performanceRequests,
      error: requestsError,
    } = await supabase
      .from("performance_requests")
      .select(
        "id, facility_id, title, description, performance_date, start_time, end_time, area, venue_address, reward, status, facilities!inner(id, name, facility_type, description)"
      )
      .in("id", requestIds);

    if (requestsError) {
      console.error(
        "案件取得エラー:",
        requestsError.code ?? "UNKNOWN"
      );

      return privateJson(
        { error: "案件情報の取得に失敗しました" },
        { status: 500 }
      );
    }

    // 案件IDから案件情報を引けるようにする
    const requestMap = new Map(
      (performanceRequests || []).map((item) => [item.id, item])
    );

    // ----------------------------------------
    // 9. 取得済みデータを組み合わせる
    // ----------------------------------------
    const invitations = [];

    for (const application of applications) {
      const performanceRequest = requestMap.get(application.request_id);

      if (!performanceRequest) {
        continue;
      }

      const { facilities: joinedFacility, ...request } = performanceRequest as typeof performanceRequest & {
        facilities: { id: string; name: string | null; facility_type: string | null; description: string | null } | { id: string; name: string | null; facility_type: string | null; description: string | null }[] | null;
      };
      const facility = Array.isArray(joinedFacility) ? joinedFacility[0] : joinedFacility;

      if (!facility) continue;

      invitations.push({
        id: application.id,
        request_id: application.request_id,
        performer_id: application.performer_id,
        message: application.message,
        status: application.status,
        source: application.source,
        created_at: application.created_at,
        request,
        facility,
      });
    }

    return privateJson({ invitations });
  } catch (error) {
    console.error(
      "演奏依頼取得APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
