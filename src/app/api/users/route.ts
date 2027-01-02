
import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { enqueueLineMessagesNotification } from "@/lib/line-notification-outbox";
import { buildRegistrationNotice } from "@/lib/registration-line-notification";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import {
  verifyLineBearerToken,
  verifyLineIdToken,
} from "@/lib/line-auth";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

const supabase = createLazySupabaseClient(undefined);

async function notifyAdminOfPendingRegistration(user: {
  id: string;
  display_name: string | null;
  user_type: string;
}) {
  const adminLineUserId = process.env.ADMIN_LINE_USER_ID?.trim();
  if (!adminLineUserId) {
    console.error("登録申請管理者通知をスキップしました:", "ADMIN_NOT_CONFIGURED");
    return;
  }

  const roleLabel = user.user_type === "performer" ? "演奏者" : "施設";
  const displayName = user.display_name?.trim() || "未設定";
  try {
    await enqueueLineMessagesNotification(
      supabase,
      `registration_application:${user.id}:admin`,
      adminLineUserId,
      [buildRegistrationNotice({
        audience: "admin",
        title: "新しい登録申請があります",
        description: `氏名：${displayName}／区分：${roleLabel}。管理画面から申請内容を確認してください。`,
        buttonLabel: "承認待ちを確認",
      })],
    );
  } catch (error) {
    logSafeServerError("登録申請管理者LINE通知エラー:", error);
  }
}

const USER_FIELDS =
  "id, member_id, display_name, picture_url, line_picture_url, avatar_type, avatar_emoji, user_type, account_status";


const noStoreHeaders = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
  Vary: "Cookie, Authorization",
};

// ログイン中の本人の有効なユーザー情報を取得
export async function GET(request: NextRequest) {
  try {
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);

    if (hasProxyCookie) {
      const proxyContext = await getProxyOperationContext(request);

      // 代理Cookieがあるのに有効なセッションを取得できない場合は、
      // 通常のLINE認証へフォールバックさせない
      if (!proxyContext) {
        return proxyUnauthorizedResponse();
      }

      if (
        proxyContext.targetRole !== "performer" &&
        proxyContext.targetRole !== "facility"
      ) {
        return NextResponse.json(
          { error: "代理操作対象のアカウント種別が不正です" },
          { status: 403, headers: noStoreHeaders }
        );
      }

      const target = proxyContext.target;
      const { data: targetAvatar, error: targetAvatarError } = await supabase
        .from("users")
        .select("picture_url, line_picture_url")
        .eq("id", proxyContext.targetUserId)
        .maybeSingle();

      if (targetAvatarError || !targetAvatar) {
        logSafeServerError("代理対象プロフィール画像取得エラー:", targetAvatarError);
        return NextResponse.json(
          { error: "プロフィール画像を取得できませんでした" },
          { status: 500, headers: noStoreHeaders }
        );
      }

      if (
        target.user_type !== proxyContext.targetRole ||
        target.account_status !== "active"
      ) {
        return proxyUnauthorizedResponse();
      }

      // 代理対象の公開用プロフィール項目だけを返す
      const publicUser = {
        display_name: target.display_name,
        picture_url: (target.avatar_type ?? "line") === "line"
          ? targetAvatar.line_picture_url
          : target.avatar_type === "media"
            ? targetAvatar.picture_url
            : null,
        avatar_type: target.avatar_type ?? "line",
        avatar_emoji: target.avatar_emoji,
        user_type: target.user_type,
        account_status: target.account_status,
      };

      return NextResponse.json(
        { user: publicUser },
        { headers: noStoreHeaders }
      );
    }

    const authorization = request.headers.get("authorization");
    const bearerToken = authorization?.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";

    if (!bearerToken) {
      return NextResponse.json(
        { error: "LINEの本人確認情報がありません。再ログインしてください。" },
        {
          status: 401,
          headers: noStoreHeaders,
        }
      );
    }

    const verified = await verifyLineBearerToken(bearerToken);

    if (!verified?.userId) {
      return NextResponse.json(
        { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
        {
          status: 401,
          headers: noStoreHeaders,
        }
      );
    }

    const { data: user, error } = await supabase
      .from("users")
      .select(USER_FIELDS)
      .eq("line_user_id", verified.userId)
      .maybeSingle();

    if (error) {
      logSafeServerError("ユーザー情報取得エラー:", error);

      return NextResponse.json(
        { error: "ユーザー情報の取得に失敗しました" },
        {
          status: 500,
          headers: noStoreHeaders,
        }
      );
    }

    if (!user || !["active", "pending_approval"].includes(user.account_status)) {
      return NextResponse.json(
        { error: "有効なユーザー情報が見つかりません" },
        {
          status: 404,
          headers: noStoreHeaders,
        }
      );
    }

    const publicUser = {
      id: user.id,
      member_id: user.member_id,
      display_name: user.display_name,
      picture_url: (user.avatar_type ?? "line") === "line"
        ? user.line_picture_url
        : user.avatar_type === "media"
          ? user.picture_url
          : null,
      avatar_type: user.avatar_type ?? "line",
      avatar_emoji: user.avatar_emoji,
      user_type: user.user_type,
      account_status: user.account_status,
    };

    return NextResponse.json(
      { user: publicUser },
      { headers: noStoreHeaders }
    );
  } catch (error) {
    logSafeServerError("ユーザー情報取得APIエラー:", error);

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      {
        status: 500,
        headers: noStoreHeaders,
      }
    );
  }
}

// 新規登録・退会後の再登録
export async function POST(request: NextRequest) {
  try {
    // 代理操作中の新規登録・再登録は禁止
    if (request.cookies.has(PROXY_SESSION_COOKIE)) {
      return proxyUnauthorizedResponse();
    }

    const body = await request.json();

    const { idToken, displayName, pictureUrl, userType, referrerMemberId } = body;

    if (
      typeof idToken !== "string" ||
      !idToken ||
      typeof userType !== "string"
    ) {
      return NextResponse.json(
        { error: "必要な情報がありません" },
        { status: 400, headers: noStoreHeaders }
      );
    }

    if (
      userType !== "performer" &&
      userType !== "facility"
    ) {
      return NextResponse.json(
        { error: "ユーザー種別が不正です" },
        { status: 400, headers: noStoreHeaders }
      );
    }

    // LINE公式の検証APIで本人確認
    const verified = await verifyLineIdToken(idToken);

    if (!verified?.userId) {
      return NextResponse.json(
        { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
        { status: 401, headers: noStoreHeaders }
      );
    }

    // 既に有効なアカウントがある場合は変更しない
    const { data: existingUser, error: fetchError } = await supabase
      .from("users")
      .select(USER_FIELDS)
      .eq("line_user_id", verified.userId)
      .maybeSingle();

    if (fetchError) {
      logSafeServerError("既存ユーザー確認エラー:", fetchError);

      return NextResponse.json(
        { error: "ユーザー情報の確認に失敗しました" },
        { status: 500, headers: noStoreHeaders }
      );
    }

    if (
      existingUser &&
      ["active", "pending_approval"].includes(existingUser.account_status)
    ) {
      if (existingUser.account_status === "pending_approval") {
        await notifyAdminOfPendingRegistration({
          id: existingUser.id,
          display_name: existingUser.display_name,
          user_type: existingUser.user_type,
        });
      }
      return NextResponse.json(
        { user: existingUser },
        { headers: noStoreHeaders }
      );
    }

    // 退会済みレコードは再利用せず、新しいアカウント登録へ進む。
    // 退会時のLINE連携情報匿名化により、過去レコードとは別に登録できる。
    if (existingUser && existingUser.account_status !== "withdrawn") {
      return NextResponse.json(
        {
          error:
            "このアカウントは現在利用できません。管理者にお問い合わせください。",
        },
        { status: 403, headers: noStoreHeaders }
      );
    }

    let referrerUserId: string | null = null;
    if (typeof referrerMemberId === "string" && referrerMemberId.trim()) {
      const referralCode = referrerMemberId.trim().toUpperCase();
      if (!/^[A-Z0-9]{8,32}$/.test(referralCode)) {
        return NextResponse.json(
          { error: "招待QRコードの情報が正しくありません。招待リンクから開き直してください。" },
          { status: 400, headers: noStoreHeaders }
        );
      }

      const { data: referrer, error: referrerError } = await supabase
        .from("users")
        .select("id, line_user_id")
        .eq("member_id", referralCode)
        .eq("account_status", "active")
        .maybeSingle();

      if (referrerError || !referrer || referrer.line_user_id === verified.userId) {
        return NextResponse.json(
          { error: "招待コードが無効です。紹介者が利用可能なアカウントか確認してください。" },
          { status: 400, headers: noStoreHeaders }
        );
      }
      referrerUserId = referrer.id;
    }

    // 新規登録。紹介者は登録時に固定し、承認後の特典付与はDB RPCで一括処理する。
    const { data: insertedUser, error: insertError } = await supabase
      .from("users")
      .insert({
        line_user_id: verified.userId,
        display_name:
          typeof displayName === "string"
            ? displayName
            : "",
        picture_url:
          typeof pictureUrl === "string"
            ? pictureUrl
            : null,
        line_picture_url:
          typeof pictureUrl === "string"
            ? pictureUrl
            : null,
        user_type: userType,
        account_status: "pending_approval",
        coin_balance: 0,
        referred_by_user_id: referrerUserId,
      })
      .select(USER_FIELDS)
      .single();

    if (insertError) {
      // 同時登録などで一意制約に当たった場合は、
      // 有効なアカウントを再取得する。
      if (insertError.code === "23505") {
        const { data: racedUser, error: racedFetchError } =
          await supabase
            .from("users")
            .select(USER_FIELDS)
            .eq("line_user_id", verified.userId)
            .maybeSingle();

        if (
          !racedFetchError &&
          racedUser &&
          ["active", "pending_approval"].includes(racedUser.account_status)
        ) {
          return NextResponse.json(
            { user: racedUser },
            { headers: noStoreHeaders }
          );
        }
      }

      logSafeServerError("ユーザー登録DBエラー:", insertError);

      return NextResponse.json(
        { error: "ユーザー登録に失敗しました" },
        { status: 500, headers: noStoreHeaders }
      );
    }

    await notifyAdminOfPendingRegistration({
      id: insertedUser.id,
      display_name: insertedUser.display_name,
      user_type: insertedUser.user_type,
    });

    return NextResponse.json(
      { user: insertedUser },
      { headers: noStoreHeaders }
    );
  } catch (error) {
    logSafeServerError("ユーザー登録APIエラー:", error);

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      {
        status: 500,
        headers: noStoreHeaders,
      }
    );
  }
}
