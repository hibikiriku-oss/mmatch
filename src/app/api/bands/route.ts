import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyLineBearerToken } from "@/lib/line-auth";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  logProxyOperation,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

import { enforceAdminRoleForRequest } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";
function privateJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  headers.set("Vary", "Authorization, Cookie");
  return NextResponse.json(body, { ...init, headers });
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const supabase =
  supabaseUrl && serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey)
    : null;

async function getAuthenticatedPerformer(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();

  if (!token) {
    return {
      error: privateJson(
        { error: "LINEの認証情報がありません。再ログインしてください" },
        { status: 401 }
      ),
    };
  }

  const verified = await verifyLineBearerToken(token);

  if (!verified) {
    return {
      error: privateJson(
        { error: "LINEの本人確認に失敗しました。再ログインしてください" },
        { status: 401 }
      ),
    };
  }

  if (!supabase) {
    return {
      error: privateJson(
        { error: "サーバーの設定に問題があります" },
        { status: 500 }
      ),
    };
  }

  const { data: user, error: userError } = await supabase
    .from("users")
    .select("id")
    .eq("line_user_id", verified.userId)
    .eq("account_status", "active")
    .maybeSingle();

  if (userError) {
    console.error(
      "ユーザー取得エラー:",
      userError.code ?? "UNKNOWN"
    );

    return {
      error: privateJson(
        { error: "ユーザー情報の取得に失敗しました" },
        { status: 500 }
      ),
    };
  }

  if (!user) {
    return {
      error: privateJson(
        { error: "ユーザー情報が見つかりません" },
        { status: 404 }
      ),
    };
  }

  const { data: performer, error: performerError } = await supabase
    .from("performers")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (performerError) {
    console.error(
      "演奏者取得エラー:",
      performerError.code ?? "UNKNOWN"
    );

    return {
      error: privateJson(
        { error: "演奏者プロフィールの取得に失敗しました" },
        { status: 500 }
      ),
    };
  }

  if (!performer) {
    return {
      error: privateJson(
        { error: "先に演奏者プロフィールを登録してください" },
        { status: 404 }
      ),
    };
  }

  return { performerId: performer.id, userId: user.id };
}

export async function GET(request: NextRequest) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    if (!supabase) {
      return privateJson(
        { error: "サーバーの設定に問題があります" },
        { status: 500 }
      );
    }

    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    let performerId: string;

    if (proxyContext) {
      if (proxyContext.targetRole !== "performer") {
        return privateJson(
          { error: "演奏者アカウントでのみ利用できます" },
          { status: 403 }
        );
      }

      const { data: performer, error: performerError } = await supabase
        .from("performers")
        .select("id")
        .eq("user_id", proxyContext.targetUserId)
        .maybeSingle();

      if (performerError) {
        console.error(
          "代理演奏者プロフィール取得エラー:",
          performerError.code ?? "UNKNOWN"
        );

        return privateJson(
          { error: "演奏者プロフィールの取得に失敗しました" },
          { status: 500 }
        );
      }

      if (!performer) {
        return privateJson(
          { error: "演奏者プロフィールが見つかりません" },
          { status: 404 }
        );
      }

      performerId = performer.id;

      const audit = await logProxyOperation(
        proxyContext,
        request,
        "band_list_view",
        {
          view:
            request.nextUrl.searchParams.get("view") === "disbanded"
              ? "disbanded"
              : "active",
        }
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録を保存できないため、処理を中止しました" },
          { status: 500 }
        );
      }
    } else {
      const auth = await getAuthenticatedPerformer(request);

      if ("error" in auth) {
        return auth.error;
      }

      performerId = auth.performerId;
    }

    // view=disbanded の場合は解散済みバンドを取得する
    const showDisbanded =
      request.nextUrl.searchParams.get("view") === "disbanded";

    const { data: memberships, error } = await supabase
      .from("band_members")
      .select(
        "role, status, joined_at, bands(id, name, description, status, created_at)"
      )
      .eq("performer_id", performerId)
      .order("joined_at", { ascending: false });

    if (error) {
      console.error(
        "バンド一覧取得エラー:",
        error.code ?? "UNKNOWN"
      );

      return privateJson(
        { error: "バンド一覧を取得できませんでした" },
        { status: 500 }
      );
    }

    const bands = (memberships ?? [])
      .filter((membership) => {
        const band = Array.isArray(membership.bands)
          ? membership.bands[0]
          : membership.bands;

        if (!band) {
          return false;
        }

        if (showDisbanded) {
          return (
            membership.status === "left" &&
            band.status === "disbanded"
          );
        }

        return (
          membership.status === "active" &&
          band.status === "active"
        );
      })
      .map((membership) => {
        const band = Array.isArray(membership.bands)
          ? membership.bands[0]
          : membership.bands;

        return {
          id: band!.id,
          name: band!.name,
          description: band!.description,
          status: band!.status,
          createdAt: band!.created_at,
          role: membership.role,
          joinedAt: membership.joined_at,
        };
      });

    return privateJson({
      bands,
      view: showDisbanded ? "disbanded" : "active",
    });
  } catch (error) {
    console.error(
      "バンド一覧APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const adminRoleResponse = await enforceAdminRoleForRequest(request, "performer");
    if (adminRoleResponse) return adminRoleResponse;
    if (!supabase) {
      return privateJson(
        { error: "サーバーの設定に問題があります" },
        { status: 500 }
      );
    }

    // 無効な代理セッションCookieがある場合は通常認証へ移行させない
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    // バンド作成は従来どおりLINE認証のみ許可する。
    // 有効な代理操作セッションからは実行させない。
    if (proxyContext) {
      return privateJson(
        { error: "代理操作中はこの操作を利用できません" },
        { status: 403 }
      );
    }

    const auth = await getAuthenticatedPerformer(request);

    if ("error" in auth) {
      return auth.error;
    }

    const restriction = await enforceUserRestriction(auth.userId, "partial");
    if (restriction) return restriction;

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return privateJson(
        { error: "リクエスト形式が正しくありません" },
        { status: 400 }
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return privateJson(
        { error: "入力内容が正しくありません" },
        { status: 400 }
      );
    }

    const input = body as {
      name?: unknown;
      description?: unknown;
    };

    if (
      typeof input.name !== "string" ||
      input.name.trim().length < 1 ||
      input.name.trim().length > 100
    ) {
      return privateJson(
        { error: "バンド名は1〜100文字で入力してください" },
        { status: 400 }
      );
    }

    if (
      input.description !== undefined &&
      input.description !== null &&
      typeof input.description !== "string"
    ) {
      return privateJson(
        { error: "紹介文の形式が正しくありません" },
        { status: 400 }
      );
    }

    const description =
      typeof input.description === "string"
        ? input.description.trim() || null
        : null;

    const { data: created, error: createError } = await supabase.rpc(
      "create_band_with_leader",
      {
        p_performer_id: auth.performerId,
        p_name: input.name.trim(),
        p_description: description,
      }
    );

    if (createError) {
      console.error(
        "バンド作成エラー:",
        createError.code ?? "UNKNOWN"
      );

      return privateJson(
        { error: "バンドを作成できませんでした" },
        { status: 500 }
      );
    }

    const band = Array.isArray(created) ? created[0] : null;

    if (!band?.band_id) {
      console.error("バンド作成結果が不正です");

      return privateJson(
        { error: "バンド作成結果を確認できませんでした" },
        { status: 500 }
      );
    }

    return privateJson(
      {
        success: true,
        band: {
          id: band.band_id,
          name: band.band_name,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error(
      "バンド作成APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
