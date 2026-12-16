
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
const QUERY_BATCH_SIZE = 500;
const MATCH_BATCH_SIZE = 1000;

function privateJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  return NextResponse.json(body, { ...init, headers });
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
        return privateJson(
          { error: "施設アカウントで操作してください" },
          { status: 403 }
        );
      }

      const audit = await logProxyOperation(
        proxyContext,
        request,
        "facility_requests_list_view"
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作履歴を記録できませんでした" },
          { status: 500 }
        );
      }

      userId = proxyContext.targetUserId;
    } else {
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

      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        logSafeServerError("ユーザー取得エラー:", userError);
        return privateJson(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    // 施設を取得
    const {
      data: facility,
      error: facilityError,
    } = await supabase
      .from("facilities")
      .select("id")
      .eq("user_id", userId)
      .single();

    if (facilityError || !facility) {
      logSafeServerError("施設取得エラー:", facilityError);

      return privateJson(
        {
          error: "施設プロフィールが見つかりません",
        },
        { status: 404 }
      );
    }

    // 施設案件一覧は画面側で全件を検索・絞り込み・並び替えするため、
    // Supabaseの1,000行上限を超えても欠落しないよう範囲取得します。
    const requestRows: Array<Record<string, any>> = [];

    for (let offset = 0; ; offset += QUERY_BATCH_SIZE) {
      const { data: requestBatch, error: requestsError } = await supabase
        .from("performance_requests")
        .select(`
          id,
          title,
          description,
          performance_date,
          application_deadline,
          start_time,
          end_time,
          area,
          instruments,
          genres,
          reward,
          request_type,
          status,
          created_at
        `)
        .eq("facility_id", facility.id)
        .is("deleted_at", null)
        .order("performance_date", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + QUERY_BATCH_SIZE - 1);

      if (requestsError) {
        logSafeServerError("案件取得エラー:", requestsError);

        return privateJson(
          { error: "案件一覧の取得に失敗しました" },
          { status: 500 }
        );
      }

      const batch = requestBatch || [];
      requestRows.push(...batch);

      if (batch.length < QUERY_BATCH_SIZE) break;
    }

    const requestList = requestRows.map((item) => ({
      ...item,
      request_type:
        item.request_type === "festival"
          ? "live"
          : item.request_type,
    }));

    /*
     * 案件に紐づくマッチング履歴を取得する。
     *
     * 同じ案件が
     * 「マッチング → キャンセル → 再マッチング」
     * される可能性があるため、
     * matched_at の新しい順で取得する。
     */
    const requestIds = requestList.map((item) => item.id);

    const activeMatches: Array<{
      request_id: string;
      performance_status: string | null;
      completed_at: string | null;
    }> = [];

    // request_id のIN条件と返却行数を小さく保ち、履歴が増えても集計を欠落させません。
    for (let requestOffset = 0; requestOffset < requestIds.length; requestOffset += QUERY_BATCH_SIZE) {
      const requestIdBatch = requestIds.slice(
        requestOffset,
        requestOffset + QUERY_BATCH_SIZE
      );

      for (let matchOffset = 0; ; matchOffset += MATCH_BATCH_SIZE) {
        const { data: matchData, error: matchesError } = await supabase
          .from("matches")
          .select("request_id, performance_status, completed_at")
          .in("request_id", requestIdBatch)
          .eq("status", "active")
          .range(matchOffset, matchOffset + MATCH_BATCH_SIZE - 1);

        if (matchesError) {
          logSafeServerError("マッチング情報取得エラー:", matchesError);

          return privateJson(
            { error: "マッチング情報の取得に失敗しました" },
            { status: 500 }
          );
        }

        const batch = matchData || [];
        // 過去のキャンセル履歴は一覧の表示状態に不要です。
        // NULL の performance_status は従来どおり有効なマッチとして扱います。
        activeMatches.push(
          ...batch.filter(
            (match) => match.performance_status !== "cancelled"
          )
        );

        if (batch.length < MATCH_BATCH_SIZE) break;
      }
    }

    // 案件ごとに有効なマッチ数と完了状態だけを集計します。
    // 全履歴や最新履歴の詳細はこの一覧画面では使用していません。
    const matchStatusByRequestId = new Map<
      string,
      { count: number; allCompleted: boolean }
    >();

    for (const match of activeMatches) {
      const current = matchStatusByRequestId.get(match.request_id) || {
        count: 0,
        allCompleted: true,
      };

      current.count += 1;
      current.allCompleted =
        current.allCompleted &&
        (match.performance_status === "completed" ||
          match.completed_at !== null);

      matchStatusByRequestId.set(match.request_id, current);
    }

    const enrichedRequests = requestList.map((item) => {
      const matchStatus = matchStatusByRequestId.get(item.id);
      const displayStatus =
        matchStatus && matchStatus.count > 0
          ? matchStatus.allCompleted
            ? "completed"
            : "matched"
          : item.status;

      return {
        ...item,
        display_status: displayStatus,
      };
    });

    return privateJson({
      requests: enrichedRequests,
    });
  } catch (error) {
    logSafeServerError("施設案件APIエラー:", error);

    return privateJson(
      {
        error: "サーバーエラー",
      },
      { status: 500 }
    );
  }
}
