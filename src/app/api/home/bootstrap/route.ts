import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity, readAdminRoleCookie } from "@/lib/admin-role-context";

export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient(undefined);
const NO_STORE = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
  Expires: "0",
  Vary: "Authorization, Cookie",
};

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function GET(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    const token = match?.[1]?.trim() ?? "";
    if (!token) return json({ error: "LINEの本人確認情報がありません。再ログインしてください。" }, 401);

    // LINEトークンの検証はこのAPI内で一度だけ行い、ホームに必要な情報をまとめて返す。
    const verified = await verifyLineBearerToken(token);
    if (!verified?.userId) return json({ error: "LINEの本人確認に失敗しました。再ログインしてください。" }, 401);

    const { data: initialUser, error: initialUserError } = await supabase
      .from("users")
      .select("id, member_id, display_name, picture_url, line_picture_url, avatar_type, avatar_emoji, user_type, account_status, coin_balance")
      .eq("line_user_id", verified.userId)
      .maybeSingle();

    if (initialUserError) {
      console.error("ホーム初期情報のユーザー取得エラー:", initialUserError.code ?? "UNKNOWN");
      return json({ error: "ユーザー情報を取得できません" }, 500);
    }
    if (!initialUser || !["active", "pending_approval"].includes(initialUser.account_status)) {
      return json({ error: "有効なユーザー情報が見つかりません" }, 404);
    }

    const isAdminAccount = verified.userId === process.env.ADMIN_LINE_USER_ID?.trim();
    if (initialUser.user_type !== "performer" && initialUser.user_type !== "facility") {
      return json({ error: "アカウント種別を確認できません" }, 403);
    }
    let userId = initialUser.id;
    let role: "performer" | "facility" = initialUser.user_type;

    if (isAdminAccount && readAdminRoleCookie(request)) {
      const adminRole = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
      if (!adminRole.ok) return json({ error: "管理者ロールを確認できません。ロール選択画面から再度選択してください" }, adminRole.response.status);
      userId = adminRole.userId;
      role = adminRole.role;
    }

    const user = {
      id: initialUser.id,
      member_id: initialUser.member_id,
      display_name: initialUser.display_name,
      picture_url: (initialUser.avatar_type ?? "line") === "line"
        ? initialUser.line_picture_url
        : initialUser.avatar_type === "media"
          ? initialUser.picture_url
          : null,
      avatar_type: initialUser.avatar_type ?? "line",
      avatar_emoji: initialUser.avatar_emoji,
      user_type: role,
      account_status: initialUser.account_status,
    };

    if (initialUser.account_status === "pending_approval") {
      return json({ user, role, isAdminAccount, coinBalance: initialUser.coin_balance ?? 0 });
    }

    if (role === "performer") {
      const { data: performer, error } = await supabase
        .from("performers")
        .select("id, user_id, name, instruments, genres, area, areas, bio, status_level")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) {
        console.error("ホーム初期情報の演奏者プロフィール取得エラー:", error.code ?? "UNKNOWN");
        return json({ error: "演奏者プロフィールを取得できません" }, 500);
      }
      if (!performer) return json({ error: "演奏者プロフィールが見つかりません" }, 404);
      const areas = Array.isArray(performer.areas) && performer.areas.length > 0
        ? performer.areas
        : performer.area ? [performer.area] : [];
      return json({
        user: { ...user, display_name: performer.name ?? null },
        role,
        isAdminAccount,
        coinBalance: initialUser.coin_balance ?? 0,
        performer: { ...performer, areas },
      });
    }

    const { data: facility, error } = await supabase
      .from("facilities")
      .select("id, user_id, name, facility_type, address, description")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      console.error("ホーム初期情報の施設プロフィール取得エラー:", error.code ?? "UNKNOWN");
      return json({ error: "施設プロフィールを取得できません" }, 500);
    }
    if (!facility) return json({ error: "施設プロフィールが見つかりません" }, 404);

    return json({
      user: {
        ...user,
        display_name: facility.name ?? null,
      },
      role,
      isAdminAccount,
      coinBalance: initialUser.coin_balance ?? 0,
      facility: {
        ...facility,
        avatar_type: initialUser.avatar_type ?? "line",
        avatar_emoji: initialUser.avatar_emoji ?? null,
        picture_url: (initialUser.avatar_type ?? "line") === "line"
          ? initialUser.line_picture_url ?? null
          : initialUser.avatar_type === "media"
            ? initialUser.picture_url ?? null
            : null,
      },
    });
  } catch (error) {
    console.error("ホーム初期情報APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "ホーム情報の取得に失敗しました" }, 500);
  }
}
