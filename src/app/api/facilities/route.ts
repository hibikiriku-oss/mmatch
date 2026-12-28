import { isAllowedDescription } from "@/lib/description-validation";
import { notifyNewProfileConditionMatches } from "@/lib/favorite-notifications";

import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  isSameOriginRequest,
  logProxyOperation,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

const supabase = createLazySupabaseClient(undefined);

function privateJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  headers.set("Pragma", "no-cache");
  headers.set("Vary", "Cookie, Authorization");

  return NextResponse.json(body, { ...init, headers });
}

function getIdToken(request: NextRequest) {
  const authorization = request.headers.get("authorization");

  return authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";
}

async function getFacilityUser(request: NextRequest) {
  if (request.cookies.has(PROXY_SESSION_COOKIE)) {
    const proxyContext = await getProxyOperationContext(request);

    // 無効な代理Cookieがある場合は通常認証へフォールバックさせない
    if (!proxyContext) {
      return {
        error: "代理操作セッションが無効です。管理者から再度開始してください。",
        status: 401,
        user: null,
        proxyContext: null,
      };
    }

    if (proxyContext.targetRole !== "facility") {
      return {
        error: "施設アカウントで操作してください",
        status: 403,
        user: null,
        proxyContext: null,
      };
    }

    const { data: targetAvatar, error: targetAvatarError } = await supabase
      .from("users")
      .select("picture_url, line_picture_url")
      .eq("id", proxyContext.targetUserId)
      .maybeSingle();

    if (targetAvatarError || !targetAvatar) {
      logSafeServerError("代理対象施設プロフィール画像取得エラー:", targetAvatarError);
      return { error: "プロフィール画像を取得できませんでした", status: 500, user: null, proxyContext: null };
    }

    return {
      error: null,
      status: 200,
      user: {
        id: proxyContext.targetUserId,
        user_type: proxyContext.target.user_type,
        avatar_type: proxyContext.target.avatar_type ?? "line",
        avatar_emoji: proxyContext.target.avatar_emoji,
        picture_url: proxyContext.target.avatar_type === "media" ? targetAvatar.picture_url : targetAvatar.line_picture_url,
        line_picture_url: targetAvatar.line_picture_url,
      },
      proxyContext,
    };
  }

  const idToken = getIdToken(request);

  if (!idToken) {
    return {
      error: "LINEの本人確認情報がありません。再ログインしてください。",
      status: 401,
      user: null,
      proxyContext: null,
    };
  }

  const verified = await verifyLineBearerToken(idToken);

  if (!verified?.userId) {
    return {
      error: "LINEの本人確認に失敗しました。再ログインしてください。",
      status: 401,
      user: null,
      proxyContext: null,
    };
  }

  const adminLineUserId = process.env.ADMIN_LINE_USER_ID?.trim();

  // 管理者は選択中の施設ロールを先に検証する。
  // 通常ユーザー向けの user_type/account_status 絞り込みで先に失敗しないよう、
  // 管理者ロールコンテキストが確定した user_id を使って本人情報を取得する。
  if (verified.userId === adminLineUserId) {
    const adminRole = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
    if (!adminRole.ok) {
      return { error: "管理者ロールを確認できません。ロール選択画面から再度選択してください", status: adminRole.response.status, user: null, proxyContext: null };
    }
    if (adminRole.role !== "facility") {
      return { error: "施設ロールを選択してください", status: 403, user: null, proxyContext: null };
    }

    const { data: adminUser, error: adminUserError } = await supabase
      .from("users")
      .select("id, user_type, avatar_type, avatar_emoji, picture_url, line_picture_url")
      .eq("id", adminRole.userId)
      .maybeSingle();

    if (adminUserError || !adminUser) {
      logSafeServerError("管理者施設プロフィール利用者取得エラー:", adminUserError);
      return { error: "管理者アカウントを確認できません", status: 404, user: null, proxyContext: null };
    }

    return { error: null, status: 200, user: { ...adminUser, user_type: "facility" }, proxyContext: null };
  }

  const { data: user, error } = await supabase
    .from("users")
    .select("id, user_type, avatar_type, avatar_emoji, picture_url, line_picture_url")
    .eq("line_user_id", verified.userId)
    .eq("account_status", "active")
    .single();

  if (error || !user) {
    return {
      error: "ユーザー情報が見つかりません",
      status: 404,
      user: null,
      proxyContext: null,
    };
  }

  if (user.user_type !== "facility") {
    return { error: "施設ユーザーとして認証できません", status: 403, user: null, proxyContext: null };
  }

  return { error: null, status: 200, user, proxyContext: null };
}

// ========================================
// 施設プロフィール取得
// ========================================
export async function GET(request: NextRequest) {
  try {
    const auth = await getFacilityUser(request);

    if (!auth.user) {
      if (request.cookies.has(PROXY_SESSION_COOKIE) && auth.status === 401) {
        return proxyUnauthorizedResponse();
      }

      return privateJson(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const { data: facility, error } = await supabase
      .from("facilities")
      .select("id, user_id, name, facility_type, address, description")
      .eq("user_id", auth.user.id)
      .single();

    if (error || !facility) {
      logSafeServerError("施設プロフィール取得エラー:", error);

      return privateJson(
        { error: "施設プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    if (auth.proxyContext) {
      const audit = await logProxyOperation(
        auth.proxyContext,
        request,
        "facility_profile_view"
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録を保存できないため情報を返せません" },
          { status: 500 }
        );
      }
    }

    return privateJson({
      success: true,
      facility: {
        ...facility,
        avatar_type: auth.user.avatar_type ?? "line",
        avatar_emoji: auth.user.avatar_emoji ?? null,
        picture_url: auth.user.avatar_type === "media" ? ("picture_url" in auth.user ? auth.user.picture_url ?? null : null) : auth.user.avatar_type === "emoji" ? null : auth.user.line_picture_url ?? ("picture_url" in auth.user ? auth.user.picture_url ?? null : null),
      },
    });
  } catch (error) {
    logSafeServerError("施設プロフィール取得APIエラー:", error);

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}

// ========================================
// 施設プロフィール登録
// ========================================
export async function POST(request: NextRequest) {
  try {
    const auth = await getFacilityUser(request);

    if (request.cookies.has(PROXY_SESSION_COOKIE) && !auth.proxyContext) {
      return proxyUnauthorizedResponse();
    }

    if (auth.proxyContext && !isSameOriginRequest(request)) {
      return privateJson(
        { error: "不正なリクエストです" },
        { status: 403 }
      );
    }

    if (!auth.user) {
      return privateJson(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const restriction = await enforceUserRestriction(auth.user.id, "partial");
    if (restriction) return restriction;

    const body = await request.json();

    const {
      name,
      facilityType,
      address,
      description,
      avatarType,
      avatarEmoji,
      linePictureUrl,
    } = body;

    if (!isAllowedDescription(description)) return privateJson({ error: "紹介文には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });

    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof facilityType !== "string" ||
      !facilityType.trim() ||
      typeof address !== "string" ||
      !address.trim()
    ) {
      return privateJson(
        { error: "必須項目が入力されていません" },
        { status: 400 }
      );
    }

    const normalizedAvatarType = avatarType ?? "line";

    if (
      normalizedAvatarType !== "line" &&
      normalizedAvatarType !== "emoji"
    ) {
      return privateJson(
        { error: "プロフィールアイコンの設定が正しくありません" },
        { status: 400 }
      );
    }

    if (
      normalizedAvatarType === "emoji" &&
      (typeof avatarEmoji !== "string" || !avatarEmoji.trim())
    ) {
      return privateJson(
        { error: "絵文字アイコンを選択してください" },
        { status: 400 }
      );
    }

    if (auth.proxyContext) {
      const audit = await logProxyOperation(
        auth.proxyContext,
        request,
        "facility_profile_create"
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録を保存できないため更新を中止しました" },
          { status: 500 }
        );
      }
    }

    const { data: profileResult, error: profileError } = await supabase.rpc(
      "create_facility_profile_with_avatar",
      {
        p_user_id: auth.user.id,
        p_name: name.trim(),
        p_facility_type: facilityType.trim(),
        p_address: address.trim(),
        p_description:
          typeof description === "string" ? description.trim() : "",
        p_avatar_type: normalizedAvatarType,
        p_avatar_emoji:
          normalizedAvatarType === "emoji" ? avatarEmoji.trim() : null,
      }
    );

    if (profileError || !profileResult?.success || !profileResult.facility) {
      console.error(
        "施設プロフィール登録エラー:",
        profileError?.code ?? "RPC_FAILED"
      );
      return privateJson(
        { error: profileResult?.error || "施設プロフィールの登録に失敗しました" },
        { status: 500 }
      );
    }

    return privateJson({
      success: true,
      facility: profileResult.facility,
    });
  } catch (error) {
    logSafeServerError("施設登録APIエラー:", error);

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}

// ========================================
// 施設プロフィール更新
// ========================================
export async function PATCH(request: NextRequest) {
  try {
    const auth = await getFacilityUser(request);
    if (auth.user) {
      const restriction = await enforceUserRestriction(auth.user.id, "partial");
      if (restriction) return restriction;
    }

    if (request.cookies.has(PROXY_SESSION_COOKIE) && !auth.proxyContext) {
      return proxyUnauthorizedResponse();
    }

    if (auth.proxyContext && !isSameOriginRequest(request)) {
      return privateJson(
        { error: "不正なリクエストです" },
        { status: 403 }
      );
    }

    if (!auth.user) {
      return privateJson(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const body = await request.json();

    const name =
      typeof body.name === "string" ? body.name.trim() : "";

    const facilityType =
      typeof body.facilityType === "string"
        ? body.facilityType.trim()
        : "";

    const address =
      typeof body.address === "string"
        ? body.address.trim()
        : "";

    const description =
      typeof body.description === "string"
        ? body.description.trim()
        : "";
    if (!isAllowedDescription(description)) return privateJson({ error: "紹介文には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });

    const avatarType = body.avatarType;
    const linePictureUrl = body.linePictureUrl;
    const avatarEmoji =
      typeof body.avatarEmoji === "string"
        ? body.avatarEmoji.trim()
        : "";

    if (!name || !facilityType || !address) {
      return privateJson(
        { error: "施設名・施設種類・住所は必須項目です" },
        { status: 400 }
      );
    }

    if (avatarType !== "line" && avatarType !== "emoji" && avatarType !== "media") {
      return privateJson(
        { error: "プロフィールアイコンの設定が正しくありません" },
        { status: 400 }
      );
    }

    if (avatarType === "emoji" && !avatarEmoji) {
      return privateJson(
        { error: "絵文字アイコンを選択してください" },
        { status: 400 }
      );
    }

    if (auth.proxyContext) {
      const audit = await logProxyOperation(
        auth.proxyContext,
        request,
        "facility_profile_update"
      );

      if (!audit.success) {
        return privateJson(
          { error: "操作記録を保存できないため更新を中止しました" },
          { status: 500 }
        );
      }
    }

    const { data: existingFacility, error: facilityLookupError } = await supabase
      .from("facilities")
      .select("id, name, facility_type, address, description")
      .eq("user_id", auth.user.id)
      .single();

    if (facilityLookupError || !existingFacility) {
      logSafeServerError("施設プロフィール取得エラー:", facilityLookupError);

      return privateJson(
        { error: "施設プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    let pictureUrlToRestore: string | null = null;
    let mediaAssetId: string | null = null;
    if (avatarType !== "media") {
      // クライアントから受け取るLINE画像URLは、LINE配信ドメインのHTTPS URLだけ保存する。
      if (typeof linePictureUrl === "string" && linePictureUrl.trim()) {
        try {
          const parsedLinePictureUrl = new URL(linePictureUrl);
          const isLineImageHost = parsedLinePictureUrl.hostname === "profile.line-scdn.net" || parsedLinePictureUrl.hostname.endsWith(".line-scdn.net");
          if (parsedLinePictureUrl.protocol === "https:" && isLineImageHost) {
            const { error: linePictureUpdateError } = await supabase
              .from("users")
              .update({ line_picture_url: parsedLinePictureUrl.toString() })
              .eq("id", auth.user.id)
              .eq("account_status", "active");
            if (linePictureUpdateError) {
              logSafeServerError("LINEプロフィール画像保存エラー:", linePictureUpdateError);
              return privateJson({ error: "LINEプロフィール画像を保存できませんでした" }, { status: 500 });
            }
          }
        } catch {
          // 不正なURLは採用せず、保存済みのLINE画像URLを使用する。
        }
      }
      const { data: avatarUser, error: avatarUserError } = await supabase
        .from("users")
        .select("line_picture_url")
        .eq("id", auth.user.id)
        .maybeSingle();

      if (avatarUserError) {
        logSafeServerError("LINEプロフィール画像取得エラー:", avatarUserError);
        return privateJson({ error: "プロフィールアイコンを確認できませんでした" }, { status: 500 });
      }
      pictureUrlToRestore = avatarUser?.line_picture_url ?? null;
    } else {
      const { data: avatarUser, error: avatarUserError } = await supabase
        .from("users")
        .select("picture_url")
        .eq("id", auth.user.id)
        .maybeSingle();

      if (avatarUserError) {
        logSafeServerError("プロフィール画像取得エラー:", avatarUserError);
        return privateJson({ error: "プロフィールアイコンを確認できませんでした" }, { status: 500 });
      }

      const assetId = avatarUser?.picture_url?.match(/^\/api\/profile-avatar\/([0-9a-f-]{36})$/i)?.[1];
      if (!assetId) {
        return privateJson({ error: "先にアップロード画像をプロフィールアイコンに設定してください" }, { status: 400 });
      }

      const { data: selectedAsset, error: selectedAssetError } = await supabase
        .from("media_assets")
        .select("id")
        .eq("id", assetId)
        .eq("owner_user_id", auth.user.id)
        .eq("scope_type", "facility_profile")
        .eq("scope_id", existingFacility.id)
        .eq("is_deleted", false)
        .maybeSingle();

      if (selectedAssetError) {
        logSafeServerError("プロフィール画像確認エラー:", selectedAssetError);
        return privateJson({ error: "プロフィール画像を確認できませんでした" }, { status: 500 });
      }
      if (!selectedAsset) {
        return privateJson({ error: "選択中のプロフィール画像が見つかりません" }, { status: 400 });
      }
      mediaAssetId = assetId;
    }

    const { data: updateResult, error: updateError } = await supabase.rpc(
      "update_facility_profile_with_avatar",
      {
        p_user_id: auth.user.id,
        p_name: name,
        p_facility_type: facilityType,
        p_address: address,
        p_description: description,
        p_avatar_type: avatarType,
        p_avatar_emoji: avatarType === "emoji" ? avatarEmoji : null,
        p_picture_url: avatarType === "media" ? null : pictureUrlToRestore,
        p_media_asset_id: mediaAssetId,
      }
    );

    if (updateError || !updateResult?.success || !updateResult?.facility) {
      logSafeServerError("施設プロフィール・アイコン一括更新エラー:", updateError ?? updateResult?.error);
      return privateJson(
        { error: "施設プロフィールまたはプロフィールアイコンの更新に失敗しました" },
        { status: 500 }
      );
    }

    await notifyNewProfileConditionMatches(supabase, {
      ownerUserId: auth.user.id,
      profileKind: "facility",
      before: { area: existingFacility.address },
      after: { area: address },
    });

    return privateJson({
      success: true,
      facility: {
        ...updateResult.facility,
        avatar_type: avatarType,
        avatar_emoji: avatarType === "emoji" ? avatarEmoji : null,
      },
    });
  } catch (error) {
    logSafeServerError("施設プロフィール更新APIエラー:", error);

    return privateJson(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
