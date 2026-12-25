import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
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

type BandMembership = {
  band_id: string;
  role: string;
  status: string;
};

type BandRow = {
  id: string;
  name: string | null;
  description: string | null;
  status: string;
};

type MatchRow = {
  id: string;
  request_id: string;
  performer_id: string;
  band_id: string | null;
  matched_at: string;
  status: string;
  performance_status: string;
  completed_at: string | null;
  [key: string]: any;
};

const MATCH_SELECT = `
  id,
  request_id,
  performer_id,
  band_id,
  matched_at,
  status,
  performance_status,
  completed_at,
  performance_requests (
    id,
    title,
    description,
    performance_date,
    start_time,
    end_time,
    area,
    venue_address,
    instruments,
    genres,
    reward,
    status,
    request_type,
    facilities (
      id,
      name,
      facility_type,
      description,
      users (
        picture_url,
        avatar_type,
        avatar_emoji
      )
    )
  )
`;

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
      const authorization = request.headers.get("authorization");
      const token = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";

      if (!token) {
        return privateJson(
          {
            error:
              "LINEの本人確認情報がありません。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      const verified = await verifyLineBearerToken(token);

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
        return privateJson(
          { error: "ユーザーが見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    // ----------------------------------------
    // 2. 演奏者プロフィール取得
    // ----------------------------------------
    const { data: performer, error: performerError } = await supabase
      .from("performers")
      .select("id")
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
        "performer_matches_list_view",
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
    // 4. バンド所属情報取得
    // ----------------------------------------
    // 現在の所属だけでなく、過去の所属記録も取得する。
    // 解散済みバンドの履歴閲覧に限って過去の所属を利用する。
    const [
      { data: memberships, error: membershipsError },
      { data: personalMatches, error: personalMatchesError },
    ] = await Promise.all([
      supabase
        .from("band_members")
        .select("band_id, role, status")
        .eq("performer_id", performer.id),
      supabase
        .from("matches")
        .select(MATCH_SELECT)
        .eq("performer_id", performer.id)
        .order("matched_at", { ascending: false }),
    ]);

    if (membershipsError) {
      console.error(
        "バンド所属情報の取得エラー:",
        membershipsError.code ?? "UNKNOWN"
      );

      return privateJson(
        { error: "バンド所属情報の取得に失敗しました" },
        { status: 500 }
      );
    }

    const membershipRows = (memberships ?? []) as BandMembership[];
    const membershipBandIds = [
      ...new Set(membershipRows.map((membership) => membership.band_id)),
    ];

    const bandById = new Map<string, BandRow>();

    if (membershipBandIds.length > 0) {
      const { data: bands, error: bandsError } = await supabase
        .from("bands")
        .select("id, name, description, status")
        .in("id", membershipBandIds);

      if (bandsError) {
        console.error(
          "バンド情報の取得エラー:",
          bandsError.code ?? "UNKNOWN"
        );

        return privateJson(
          { error: "バンド情報の取得に失敗しました" },
          { status: 500 }
        );
      }

      for (const band of (bands ?? []) as BandRow[]) {
        bandById.set(band.id, band);
      }
    }

    // 活動中バンドは現在のアクティブメンバーのみ対象。
    // 解散済みバンドは、過去の所属記録がある人に履歴閲覧を許可する。
    const allowedBandIds = [
      ...new Set(
        membershipRows
          .filter((membership) => {
            const band = bandById.get(membership.band_id);

            return (
              (membership.status === "active" &&
                band?.status === "active") ||
              (membership.status === "left" &&
                band?.status === "disbanded")
            );
          })
          .map((membership) => membership.band_id)
      ),
    ];

    // ----------------------------------------
    // 5. 個人マッチング取得
    // ----------------------------------------
    if (personalMatchesError) {
      console.error(
        "個人マッチングの取得エラー:",
        personalMatchesError.code ?? "UNKNOWN"
      );

      return privateJson(
        { error: "マッチング情報の取得に失敗しました" },
        { status: 500 }
      );
    }

    // ----------------------------------------
    // 6. 許可されたバンドのマッチング取得
    // ----------------------------------------
    let bandMatches: MatchRow[] = [];

    if (allowedBandIds.length > 0) {
      const { data, error: bandMatchesError } = await supabase
        .from("matches")
        .select(MATCH_SELECT)
        .in("band_id", allowedBandIds)
        .order("matched_at", { ascending: false });

      if (bandMatchesError) {
        console.error(
          "バンドマッチングの取得エラー:",
          bandMatchesError.code ?? "UNKNOWN"
        );

        return privateJson(
          { error: "バンドのマッチング情報の取得に失敗しました" },
          { status: 500 }
        );
      }

      bandMatches = (data ?? []) as MatchRow[];
    }

    // ----------------------------------------
    // 7. 個人・バンドの結果を統合
    // ----------------------------------------
    const uniqueMatches = new Map<string, MatchRow>();

    for (const match of (personalMatches ?? []) as MatchRow[]) {
      if (
        match.band_id === null ||
        (match.band_id !== null &&
          allowedBandIds.includes(match.band_id))
      ) {
        uniqueMatches.set(match.id, match);
      }
    }

    for (const match of bandMatches) {
      uniqueMatches.set(match.id, match);
    }

    // 現在の所属情報だけを、操作権限の判定に利用する。
    const activeRoleByBandId = new Map<string, string>();

    for (const membership of membershipRows) {
      const band = bandById.get(membership.band_id);

      if (
        membership.status === "active" &&
        band?.status === "active"
      ) {
        activeRoleByBandId.set(
          membership.band_id,
          membership.role
        );
      }
    }

    // ----------------------------------------
    // 8. 表示用データ整形
    // ----------------------------------------
    const matches = Array.from(uniqueMatches.values())
      .sort(
        (a, b) =>
          new Date(b.matched_at).getTime() -
          new Date(a.matched_at).getTime()
      )
      .map((match) => {
        const band = match.band_id
          ? bandById.get(match.band_id) ?? null
          : null;

        const performanceRequest = match.performance_requests;
        const facility = performanceRequest?.facilities;

        return {
          ...match,
          performance_requests: performanceRequest
            ? {
                ...performanceRequest,
                facilities: facility
                  ? {
                      ...facility,
                      picture_url: facility.users?.picture_url ?? null,
                      avatar_type: facility.users?.avatar_type ?? null,
                      avatar_emoji: facility.users?.avatar_emoji ?? null,
                    }
                  : null,
              }
            : null,

          band: match.band_id
            ? {
                id: match.band_id,
                name: band?.name ?? "バンド名未設定",
                description: band?.description ?? null,
              }
            : null,

          // 解散済みバンドには操作権限を付与しない
          isBandLeader:
            match.band_id !== null &&
            band?.status === "active" &&
            activeRoleByBandId.get(match.band_id) === "leader",
        };
      });

    return privateJson({ matches });
  } catch (error) {
    console.error(
      "マッチング一覧APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return privateJson(
      { error: "マッチング情報の取得に失敗しました" },
      { status: 500 }
    );
  }
}
