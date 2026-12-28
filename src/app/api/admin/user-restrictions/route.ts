import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient();
const headers = { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache", Expires: "0" };
const json = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers });

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;

  const params = request.nextUrl.searchParams;
  const userId = (params.get("userId") ?? "").trim();
  if (userId) {
    const { data: user, error: userError } = await supabase
      .from("users")
      .select("id, member_id, display_name, user_type, coin_balance, created_at")
      .eq("id", userId)
      .maybeSingle();
    if (userError) return json({ error: "ユーザー情報を取得できません。" }, 500);
    if (!user) return json({ error: "対象ユーザーが見つかりません。" }, 404);

    const { data, error } = await supabase.rpc("get_user_restriction_snapshot", { p_user_id: userId });
    if (error || !data) {
      console.error("ユーザー制限状態取得エラー:", error?.code ?? "UNKNOWN");
      return json({ error: "制限状態・履歴を取得できません。Preview DBの適用状況を確認してください。" }, 500);
    }
    return json({ user, current: data.current, history: data.history ?? [] });
  }

  const keyword = (params.get("q") ?? "").trim();
  if (keyword.length > 100) return json({ error: "検索キーワードは100文字以内で入力してください。" }, 400);

  let query = supabase.from("users")
    .select("id, member_id, display_name, user_type, coin_balance, created_at")
    .order("created_at", { ascending: false }).limit(50);
  if (keyword) {
    const escaped = keyword.replace(/[\\%_(),]/g, "\\$&");
    query = query.or(`display_name.ilike.%${escaped}%,member_id.ilike.%${escaped}%`);
  }
  const { data: recentUsers, error } = await query;
  if (error) return json({ error: "ユーザー検索に失敗しました。" }, 500);

  const now = new Date();
  const nowIso = now.toISOString();
  const { data: activeRestrictionRows, error: activeRestrictionError } = await supabase
    .from("user_restrictions")
    .select("user_id, restriction_level, starts_at, expires_at")
    .in("restriction_level", ["warning", "partial", "full"])
    .lte("starts_at", nowIso)
    .or("expires_at.is.null,expires_at.gt." + nowIso);
  if (activeRestrictionError) {
    console.error("有効な利用制限の取得エラー:", activeRestrictionError.code ?? "UNKNOWN");
    return json({ error: "ユーザーの制限状態を取得できません。" }, 500);
  }

  const activeRestrictionIds = (activeRestrictionRows ?? []).map((row) => row.user_id);
  let activeUsers: typeof recentUsers = [];
  if (activeRestrictionIds.length) {
    let activeUsersQuery = supabase.from("users")
      .select("id, member_id, display_name, user_type, coin_balance, created_at")
      .in("id", activeRestrictionIds);
    if (keyword) {
      const escaped = keyword.replace(/[\\%_(),]/g, "\\$&");
      activeUsersQuery = activeUsersQuery.or(`display_name.ilike.%${escaped}%,member_id.ilike.%${escaped}%`);
    }
    const { data: foundActiveUsers, error: activeUsersError } = await activeUsersQuery;
    if (activeUsersError) return json({ error: "制限中ユーザーの情報を取得できません。" }, 500);
    activeUsers = foundActiveUsers ?? [];
  }

  const mergedUsers = new Map<string, NonNullable<typeof recentUsers>[number]>();
  for (const user of recentUsers ?? []) mergedUsers.set(user.id, user);
  for (const user of activeUsers) mergedUsers.set(user.id, user);
  const userIds = Array.from(mergedUsers.keys());

  const { data: restrictionRows, error: restrictionError } = userIds.length
    ? await supabase.from("user_restrictions")
        .select("user_id, restriction_level, starts_at, expires_at")
        .in("user_id", userIds)
    : { data: [], error: null };
  if (restrictionError) {
    console.error("ユーザー一覧の制限状態取得エラー:", restrictionError.code ?? "UNKNOWN");
    return json({ error: "ユーザーの制限状態を取得できません。" }, 500);
  }

  const restrictionByUserId = new Map<string, {
    restriction_level: string;
    expires_at: string | null;
    is_active: boolean;
  }>();
  for (const row of restrictionRows ?? []) {
    const isActive =
      row.restriction_level !== "none" &&
      (!row.starts_at || new Date(row.starts_at).getTime() <= now.getTime()) &&
      (!row.expires_at || new Date(row.expires_at).getTime() > now.getTime());
    restrictionByUserId.set(row.user_id, {
      restriction_level: row.restriction_level,
      expires_at: row.expires_at,
      is_active: isActive,
    });
  }

  const users = Array.from(mergedUsers.values()).map((user) => ({
    ...user,
    restriction: restrictionByUserId.get(user.id) ?? {
      restriction_level: "none", expires_at: null, is_active: false,
    },
  })).sort((a, b) => {
    const priority = (user: typeof a) => {
      if (!user.restriction.is_active) return 3;
      if (user.restriction.restriction_level === "full") return 0;
      if (user.restriction.restriction_level === "partial") return 1;
      if (user.restriction.restriction_level === "warning") return 2;
      return 3;
    };
    return priority(a) - priority(b) || new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  const { count: restrictedCount, error: countError } = await supabase
    .from("user_restrictions")
    .select("user_id", { count: "exact", head: true })
    .in("restriction_level", ["partial", "full"])
    .lte("starts_at", nowIso)
    .or("expires_at.is.null,expires_at.gt." + nowIso);
  if (countError) {
    console.error("利用制限者数取得エラー:", countError.code ?? "UNKNOWN");
    return json({ error: "利用制限者数を取得できません。" }, 500);
  }

  return json({ users, restrictedCount: restrictedCount ?? 0 });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;

  const body = await request.json().catch(() => null) as {
    userId?: unknown; level?: unknown; reason?: unknown; expiresAt?: unknown;
  } | null;
  if (!body || typeof body.userId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.userId) ||
      !["warning", "partial", "full", "none"].includes(String(body.level)) ||
      typeof body.reason !== "string" || !body.reason.trim() || body.reason.trim().length > 2000 ||
      (body.expiresAt !== null && body.expiresAt !== undefined && typeof body.expiresAt !== "string")) {
    return json({ error: "入力内容を確認してください。理由は1〜2000文字で入力してください。" }, 400);
  }

  let expiresAt: string | null = null;
  if (body.expiresAt) {
    const parsed = new Date(body.expiresAt);
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      return json({ error: "制限終了日時は現在より後に設定してください。" }, 400);
    }
    expiresAt = parsed.toISOString();
  }
  if (body.level === "none" && expiresAt) {
    return json({ error: "制限解除時に終了日時は指定できません。" }, 400);
  }

  const { data: targetUser, error: targetUserError } = await supabase.from("users").select("id,line_user_id").eq("id", body.userId).maybeSingle();
  if (targetUserError || !targetUser) return json({ error: "対象ユーザーが見つかりません。" }, 404);

  const { data, error } = await supabase.rpc("set_user_restriction", {
    p_user_id: body.userId,
    p_restriction_level: body.level,
    p_reason: body.reason.trim(),
    p_expires_at: expiresAt,
    p_admin_line_user_id: auth.userId,
  });
  if (error || !data) {
    console.error("ユーザー制限更新エラー:", error?.code ?? "UNKNOWN");
    const notFound = error?.message?.includes("USER_NOT_FOUND");
    return json({ error: notFound ? "対象ユーザーが見つかりません。" : "制限状態を保存できませんでした。入力内容とPreview DBの状態を確認してください。" }, notFound ? 404 : 500);
  }
  if (targetUser.line_user_id) {
    const labels: Record<string, string> = { warning: "警告", partial: "一部機能の利用制限", full: "全面的な利用制限", none: "利用制限の解除" };
    const expiry = expiresAt ? "\n終了予定：" + new Date(expiresAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "";
    const message = "MMatchからのお知らせ\n\nアカウントの状態が「" + labels[String(body.level)] + "」に変更されました。\n理由：" + body.reason.trim() + expiry + "\n\n詳細はホーム画面上部の「！」から確認できます。ご不明な点はお問い合わせから管理者へご連絡ください。";
    try {
      const { error: enqueueError } = await supabase.rpc("enqueue_line_messages_notification", {
        p_event_key: "user_restriction:" + String(body.userId) + ":" + String(data.updated_at ?? Date.now()),
        p_recipient_line_user_id: targetUser.line_user_id,
        p_messages: [{ type: "text", text: message }],
      });
      if (enqueueError) console.error("利用制限LINE通知の登録に失敗:", enqueueError.code ?? "UNKNOWN");
      else await drainLineNotificationOutbox(supabase, 5, { maxBatches: 2, maxDurationMs: 5000 });
    } catch (notificationError) {
      console.error("利用制限LINE通知エラー:", notificationError instanceof Error ? notificationError.name : "UNKNOWN");
    }
  }
  return json({ success: true, restriction: data, notificationQueued: Boolean(targetUser.line_user_id) });
}
