import { isAllowedDescription } from "@/lib/description-validation";
import { notifyNewProfileConditionMatches } from "@/lib/favorite-notifications";
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  isSameOriginRequest,
  logProxyOperation,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";
import { normalizeRequiredStringArray } from "@/lib/profile-input";
import { enforceUserRestriction } from "@/lib/user-restrictions";

const supabase = createLazySupabaseClient(undefined);

function privateJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  return NextResponse.json(body, { ...init, headers });
}

// ========================================
// 演奏者プロフィール取得
// ========================================
export async function GET(request: NextRequest) {
  try {
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    let userId: string;
    let authenticatedLineUserId: string | null = null;

    if (proxyContext) {
      if (proxyContext.targetRole !== "performer") {
        return privateJson(
          { error: "演奏者アカウントで操作してください" },
          { status: 403 }
        );
      }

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

        return privateJson(
          { error: "ユーザー情報を取得できませんでした" },
          { status: 500 }
        );
      }

      if (!user) {
        return privateJson(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }
    } else {
      const authorization = request.headers.get("authorization");
      const match = authorization?.match(/^Bearer\s+(.+)$/i);
      const token = match?.[1]?.trim() ?? "";

      if (!token) {
        return privateJson(
          { error: "LINEの本人確認情報がありません。再ログインしてください。" },
          { status: 401 }
        );
      }

      const verified = await verifyLineBearerToken(token);

      if (!verified?.userId) {
        return privateJson(
          { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
          { status: 401 }
        );
      }

      authenticatedLineUserId = verified.userId;
      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        console.error(
          "ユーザー取得エラー:",
          userError?.code ?? "NOT_FOUND"
        );

        return privateJson(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    if (authenticatedLineUserId && authenticatedLineUserId === process.env.ADMIN_LINE_USER_ID?.trim()) {
      const adminRole = await getAdminActiveRoleContextForIdentity(request, authenticatedLineUserId, false);
      if (!adminRole.ok || adminRole.role !== "performer" || adminRole.userId !== userId) {
        return privateJson({ error: "演奏者ロールを選択してください" }, { status: adminRole.ok ? 403 : adminRole.response.status });
      }
    }

    const { data: performer, error: performerError } = await supabase
      .from("performers")
      .select(
        "id, user_id, name, instruments, genres, area, areas, bio, status_level"
      )
      .eq("user_id", userId)
      .single();

    if (performerError || !performer) {
      console.error(
        "演奏者プロフィール取得エラー:",
        performerError?.code ?? "NOT_FOUND"
      );

      return privateJson(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performer_profile_view"
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録を保存できないため取得を中止しました" },
          { status: 500 }
        );
      }
    }

    const areas =
      Array.isArray(performer.areas) && performer.areas.length > 0
        ? performer.areas
        : performer.area
          ? [performer.area]
          : [];

    return privateJson({
      success: true,
      performer: {
        ...performer,
        areas,
      },
    });
  } catch (error) {
    console.error(
      "プロフィール取得APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}

// ========================================
// 演奏者プロフィール更新
// ========================================
export async function PATCH(request: NextRequest) {
  try {
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxyContext = await getProxyOperationContext(request);

    if (hasProxyCookie && !proxyContext) {
      return proxyUnauthorizedResponse();
    }

    let userId: string;
    let authenticatedLineUserId: string | null = null;

    if (proxyContext) {
      if (proxyContext.targetRole !== "performer") {
        return privateJson(
          { error: "演奏者アカウントで操作してください" },
          { status: 403 }
        );
      }

      if (!isSameOriginRequest(request)) {
        return privateJson(
          { error: "不正なリクエストです" },
          { status: 403 }
        );
      }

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

        return privateJson(
          { error: "ユーザー情報を取得できませんでした" },
          { status: 500 }
        );
      }

      if (!user) {
        return privateJson(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }
    } else {
      const authorization = request.headers.get("authorization");
      const match = authorization?.match(/^Bearer\s+(.+)$/i);
      const token = match?.[1]?.trim() ?? "";

      if (!token) {
        return privateJson(
          { error: "LINEの本人確認情報がありません。再ログインしてください。" },
          { status: 401 }
        );
      }

      const verified = await verifyLineBearerToken(token);

      if (!verified?.userId) {
        return privateJson(
          { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
          { status: 401 }
        );
      }

      authenticatedLineUserId = verified.userId;
      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .single();

      if (userError || !user) {
        console.error(
          "ユーザー取得エラー:",
          userError?.code ?? "NOT_FOUND"
        );

        return privateJson(
          { error: "ユーザー情報が見つかりません" },
          { status: 404 }
        );
      }

      userId = user.id;
    }

    if (authenticatedLineUserId && authenticatedLineUserId === process.env.ADMIN_LINE_USER_ID?.trim()) {
      const adminRole = await getAdminActiveRoleContextForIdentity(request, authenticatedLineUserId, false);
      if (!adminRole.ok || adminRole.role !== "performer" || adminRole.userId !== userId) {
        return privateJson({ error: "演奏者ロールを選択してください" }, { status: adminRole.ok ? 403 : adminRole.response.status });
      }
    }

    const restrictionResponse = await enforceUserRestriction(userId, "partial");
    if (restrictionResponse) return restrictionResponse;

    let body: Record<string, unknown>;

    try {
      const parsedBody: unknown = await request.json();

      if (
        typeof parsedBody !== "object" ||
        parsedBody === null ||
        Array.isArray(parsedBody)
      ) {
        return privateJson(
          { error: "入力内容が正しくありません" },
          { status: 400 }
        );
      }

      body = parsedBody as Record<string, unknown>;
    } catch {
      return privateJson(
        { error: "入力内容が正しくありません" },
        { status: 400 }
      );
    }

    const name =
      typeof body.name === "string" ? body.name.trim() : "";

    const rawAreas: unknown[] = Array.isArray(body.areas)
      ? body.areas
      : typeof body.area === "string"
        ? body.area.split(",")
        : [];

    const areas = rawAreas
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(
        (item, index, array) =>
          item.length > 0 && array.indexOf(item) === index
      );

    const area = areas[0] ?? "";

    const bio =
      typeof body.bio === "string" ? body.bio.trim() : "";
    if (!isAllowedDescription(bio)) return privateJson({ error: "紹介文には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });

    const statusLevel =
      typeof body.statusLevel === "string"
        ? body.statusLevel.trim()
        : "";

    const instruments = normalizeRequiredStringArray(body.instruments);
    const genres = normalizeRequiredStringArray(body.genres);

    if (
      !name ||
      areas.length === 0 ||
      !instruments ||
      !genres ||
      !statusLevel
    ) {
      return privateJson(
        { error: "必須項目を入力してください" },
        { status: 400 }
      );
    }

    if (!["beginner", "amateur", "pro"].includes(statusLevel)) {
      return privateJson(
        { error: "演奏レベルの指定が正しくありません" },
        { status: 400 }
      );
    }

    const { data: performer, error: performerError } = await supabase
      .from("performers")
      .select("id, name, instruments, genres, area, areas, bio, status_level")
      .eq("user_id", userId)
      .maybeSingle();

    if (performerError) {
      console.error(
        "演奏者プロフィール取得エラー:",
        performerError.code ?? "UNKNOWN"
      );

      return privateJson(
        { error: "演奏者プロフィールの確認に失敗しました" },
        { status: 500 }
      );
    }

    // 通常利用者は従来どおり既存プロフィールの更新のみ
    if (!proxyContext && !performer && authenticatedLineUserId !== process.env.ADMIN_LINE_USER_ID?.trim()) {
      return privateJson(
        { error: "演奏者プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    if (proxyContext) {
      const audit = await logProxyOperation(
        proxyContext,
        request,
        performer
          ? "performer_profile_update"
          : "performer_profile_create"
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録を保存できないため更新を中止しました" },
          { status: 500 }
        );
      }
    }

    const profileData = {
      user_id: userId,
      name,
      area,
      areas,
      instruments,
      genres,
      bio,
      status_level: statusLevel,
    };

    const query = supabase
      .from("performers")
      .upsert(profileData, { onConflict: "user_id" })
      .select(
        "id, user_id, name, instruments, genres, area, areas, bio, status_level"
      )
      .single();

    const { data: updatedPerformer, error: updateError } = await query;

    if (updateError) {
      console.error(
        "プロフィール更新エラー:",
        updateError.code ?? "UNKNOWN"
      );

      return privateJson(
        { error: "プロフィールの更新に失敗しました" },
        { status: 500 }
      );
    }

    if (performer) {
      await notifyNewProfileConditionMatches(supabase, {
        ownerUserId: userId,
        profileKind: "performer",
        before: {
          area: performer.area,
          areas: Array.isArray(performer.areas) ? performer.areas : [],
          genres: Array.isArray(performer.genres) ? performer.genres : [],
          instruments: Array.isArray(performer.instruments) ? performer.instruments : [],
        },
        after: {
          area: updatedPerformer.area,
          areas: Array.isArray(updatedPerformer.areas) ? updatedPerformer.areas : [],
          genres: Array.isArray(updatedPerformer.genres) ? updatedPerformer.genres : [],
          instruments: Array.isArray(updatedPerformer.instruments) ? updatedPerformer.instruments : [],
        },
      });
    }

    return privateJson({
      success: true,
      performer: updatedPerformer,
    });
  } catch (error) {
    console.error(
      "プロフィール更新APIエラー:",
      error instanceof Error ? error.name : "UNKNOWN"
    );

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}