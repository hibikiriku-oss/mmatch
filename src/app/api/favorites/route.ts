import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineBearerToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import { getProxyOperationContextOrThrow, isSameOriginRequest, logProxyOperation } from "@/lib/proxy-operation";

const supabase = createLazySupabaseClient(undefined);

type AuthResult =
  | { userId: string; userType: string; proxyContext: Awaited<ReturnType<typeof getProxyOperationContextOrThrow>> }
  | { response: NextResponse };

async function getAuthenticatedUser(
  request: NextRequest
): Promise<AuthResult> {
  const proxyContext = await getProxyOperationContextOrThrow(request);

  if (proxyContext) {
    if (proxyContext.targetRole !== "facility" && proxyContext.targetRole !== "performer") {
      return { response: NextResponse.json({ error: "このアカウントではお気に入りを利用できません" }, { status: 403 }) };
    }
    return {
      userId: proxyContext.targetUserId,
      userType: proxyContext.targetRole,
      proxyContext,
    };
  }

  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();

  if (!token) {
    return {
      response: NextResponse.json(
        { error: "LINEの本人確認情報がありません。再ログインしてください。" },
        { status: 401 }
      ),
    };
  }

  const verified = await verifyLineBearerToken(token);

  if (!verified) {
    return {
      response: NextResponse.json(
        { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
        { status: 401 }
      ),
    };
  }

  const { data: user, error: userError } = await supabase
    .from("users")
    .select("id, user_type")
    .eq("line_user_id", verified.userId)
    .eq("account_status", "active")
    .maybeSingle();

  if (userError) {
    logSafeServerError("お気に入りAPIのユーザー取得エラー:", userError);
    return {
      response: NextResponse.json(
        { error: "ユーザー情報の取得に失敗しました" },
        { status: 500 }
      ),
    };
  }

  if (!user) {
    return {
      response: NextResponse.json(
        { error: "ユーザーが見つかりません。先にユーザー登録を行ってください。" },
        { status: 404 }
      ),
    };
  }

  let userType = user.user_type;
  if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
    const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, true);
    if (!role.ok) return { response: role.response };
    userType = role.role;
  }
  return { userId: user.id, userType, proxyContext: null };
}
function getTargetEntity(body: unknown, userType: string): { id: string; type: "performer" | "facility" } | null {
  if (typeof body !== "object" || body === null) return null;
  const value = body as Record<string, unknown>;
  const performerId = value.targetPerformerId;
  const facilityId = value.targetFacilityId;
  if ((userType === "facility" || userType === "performer") && typeof performerId === "string" && performerId.trim()) return { id: performerId.trim(), type: "performer" };
  if (userType === "performer" && typeof facilityId === "string" && facilityId.trim()) return { id: facilityId.trim(), type: "facility" };
  return null;
}

function normalizeConditions(value: unknown): { areas: string[]; genres: string[]; instruments: string[]; request_types: string[] } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const keys = ["areas", "genres", "instruments", "request_types"] as const;
  const output: Record<string, string[]> = {};
  for (const key of keys) {
    const raw = input[key] ?? [];
    if (!Array.isArray(raw) || raw.length > 30 || !raw.every((item) => typeof item === "string" && item.trim().length > 0 && item.trim().length <= 80)) return null;
    output[key] = Array.from(new Set(raw.map((item: string) => item.trim())));
  }
  if (output.request_types.some((item) => !["performer_request", "live", "lesson"].includes(item))) return null;
  return output as { areas: string[]; genres: string[]; instruments: string[]; request_types: string[] };
}


type ConditionCase = {
  id: string;
  kind: "performer_request" | "live" | "lesson";
  title: string;
  area: string | null;
  detailPath: string;
  dateLabel: string | null;
  ownerName: string | null;
};

function normalizeConditionText(value: string) {
  return value.normalize("NFKC").trim().toLocaleLowerCase("ja-JP");
}
function conditionIntersects(selected: string[] | undefined, actual: string[]) {
  if (!selected?.length) return true;
  if (!actual.length) return false;
  const values = new Set(actual.map(normalizeConditionText));
  return selected.some((item) => values.has(normalizeConditionText(item)));
}
function conditionAreaMatches(selected: string[] | undefined, actual: string | null | undefined) {
  if (!selected?.length) return true;
  if (!actual) return false;
  const value = normalizeConditionText(actual);
  return selected.some((item) => {
    const candidate = normalizeConditionText(item);
    return candidate === value || value.includes(candidate) || candidate.includes(value);
  });
}
function matchesSavedConditions(
  conditions: { areas?: string[]; genres?: string[]; instruments?: string[]; request_types?: string[] },
  item: { kind: ConditionCase["kind"]; area: string | null; genres?: string[] | null; instruments?: string[] | null },
) {
  const hasConditions = Boolean(conditions.areas?.length || conditions.genres?.length || conditions.instruments?.length || conditions.request_types?.length);
  return hasConditions
    && conditionAreaMatches(conditions.areas, item.area)
    && conditionIntersects(conditions.genres, item.genres ?? [])
    && conditionIntersects(conditions.instruments, item.instruments ?? [])
    && conditionIntersects(conditions.request_types, [item.kind]);
}

async function getConditionMatches(userType: string, rawConditions: unknown): Promise<ConditionCase[]> {
  const conditions = (rawConditions && typeof rawConditions === "object" ? rawConditions : {}) as {
    areas?: string[]; genres?: string[]; instruments?: string[]; request_types?: string[];
  };
  if (!conditions.areas?.length && !conditions.genres?.length && !conditions.instruments?.length && !conditions.request_types?.length) return [];
  const now = new Date().toISOString();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const matches: ConditionCase[] = [];

  if (userType === "performer" && (!conditions.request_types?.length || conditions.request_types.includes("performer_request") || conditions.request_types.includes("live"))) {
    const { data, error } = await supabase.from("performance_requests")
      .select("id,title,area,request_type,performance_date,application_deadline,instruments,genres,facilities(name,users!inner(account_status))")
      .eq("status", "open").is("deleted_at", null).gte("application_deadline", now)
      .eq("facilities.users.account_status", "active").order("application_deadline", { ascending: true }).limit(100);
    if (error) throw error;
    for (const row of data ?? []) {
      const kind = ["live", "festival", "session"].includes(row.request_type) ? "live" : "performer_request";
      if (!matchesSavedConditions(conditions, { kind, area: row.area, genres: row.genres, instruments: row.instruments })) continue;
      const facility = Array.isArray(row.facilities) ? row.facilities[0] : row.facilities;
      matches.push({ id: row.id, kind, title: row.title, area: row.area, detailPath: `/performer/requests/${row.id}`, dateLabel: row.performance_date ?? null, ownerName: facility?.name ?? null });
    }
  }

  if ((userType === "facility" || userType === "performer") && (!conditions.request_types?.length || conditions.request_types.includes("live"))) {
    const { data, error } = await supabase.from("live_events")
      .select("id,title,area,event_date,application_deadline,performers!live_events_host_performer_id_fkey(name,genres,instruments,users!inner(account_status))")
      .eq("status", "open").gte("application_deadline", now)
      .eq("performers.users.account_status", "active").order("event_date", { ascending: true }).limit(100);
    if (error) throw error;
    for (const row of data ?? []) {
      const performer = Array.isArray(row.performers) ? row.performers[0] : row.performers;
      if (!matchesSavedConditions(conditions, { kind: "live", area: row.area, genres: performer?.genres, instruments: performer?.instruments })) continue;
      matches.push({ id: row.id, kind: "live", title: row.title, area: row.area, detailPath: userType === "performer" ? `/performer/live-events/${row.id}` : "/facility/performers", dateLabel: row.event_date ?? null, ownerName: performer?.name ?? null });
    }
  }

  if (userType === "performer" && (!conditions.request_types?.length || conditions.request_types.includes("lesson"))) {
    const { data, error } = await supabase.from("lesson_offers")
      .select("id,title,area,lesson_date,status,instruments,genres,performers!inner(name,users!inner(account_status))")
      .eq("status", "open").eq("performers.users.account_status", "active")
      .or(`lesson_date.is.null,lesson_date.gte.${today}`)
      .order("created_at", { ascending: false }).limit(100);
    if (error) throw error;
    for (const row of data ?? []) {
      if (!matchesSavedConditions(conditions, { kind: "lesson", area: row.area, genres: row.genres, instruments: row.instruments })) continue;
      const performer = Array.isArray(row.performers) ? row.performers[0] : row.performers;
      matches.push({ id: row.id, kind: "lesson", title: row.title, area: row.area, detailPath: `/performer/lesson/${row.id}`, dateLabel: row.lesson_date ?? null, ownerName: performer?.name ?? null });
    }
  }

  if (userType === "facility" && (!conditions.request_types?.length || conditions.request_types.includes("lesson"))) {
    const { data, error } = await supabase.from("lesson_offers")
      .select("id,title,area,lesson_date,status,instruments,genres,performers!inner(name,users!inner(account_status))")
      .eq("status", "open").eq("performers.users.account_status", "active")
      .or(`lesson_date.is.null,lesson_date.gte.${today}`)
      .order("created_at", { ascending: false }).limit(100);
    if (error) throw error;
    for (const row of data ?? []) {
      if (!matchesSavedConditions(conditions, { kind: "lesson", area: row.area, genres: row.genres, instruments: row.instruments })) continue;
      const performer = Array.isArray(row.performers) ? row.performers[0] : row.performers;
      matches.push({ id: row.id, kind: "lesson", title: row.title, area: row.area, detailPath: "/facility/performers", dateLabel: row.lesson_date ?? null, ownerName: performer?.name ?? null });
    }
  }

  const unique = new Map<string, ConditionCase>();
  for (const item of matches) unique.set(`${item.kind}:${item.id}`, item);
  return Array.from(unique.values());
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if ("response" in auth) {
      return auth.response;
    }

    if (auth.proxyContext) {
      const audit = await logProxyOperation(auth.proxyContext, request, auth.userType === "facility" ? "facility_favorites_list_view" : "performer_favorites_list_view");
      if (!audit.success) {
        return NextResponse.json({ error: "代理操作の監査記録に失敗しました" }, { status: 500 });
      }
    }

    const {
      data: favoriteRows,
      error: favoritesError,
    } = await supabase
      .from("favorites")
      .select("id, target_user_id, created_at, notification_enabled")
      .eq("user_id", auth.userId)
      .order("created_at", { ascending: false });

    if (favoritesError) {
      logSafeServerError("お気に入り取得エラー:", favoritesError);

      return NextResponse.json(
        { error: "お気に入りの取得に失敗しました" },
        { status: 500 }
      );
    }

    const { data: notificationSettings, error: settingsError } = await supabase.from("favorite_notification_settings").select("enabled, conditions").eq("user_id", auth.userId).maybeSingle();
    if (settingsError) return NextResponse.json({ error: "通知条件の取得に失敗しました" }, { status: 500 });
    const conditionMatches = notificationSettings?.enabled
      ? await getConditionMatches(auth.userType, notificationSettings.conditions)
      : [];

    if (!favoriteRows || favoriteRows.length === 0) {
      return NextResponse.json({ favorites: [], conditionMatches, notificationSettings: notificationSettings ?? { enabled: false, conditions: {} } }, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
    }

    const targetUserIds = favoriteRows.map(
      (favorite) => favorite.target_user_id
    );

    const {
      data: targetUsers,
      error: targetUsersError,
    } = await supabase
      .from("users")
      .select(
        "id, display_name, picture_url, user_type, avatar_type, avatar_emoji"
      )
      .in("id", targetUserIds)
      .eq("account_status", "active");

    if (targetUsersError) {
      logSafeServerError("お気に入り対象ユーザー取得エラー:", targetUsersError);

      return NextResponse.json(
        {
          error:
            "お気に入り対象ユーザーの取得に失敗しました",
        },
        { status: 500 }
      );
    }

    const {
      data: performers,
      error: performersError,
    } = await supabase
      .from("performers")
      .select("id, user_id, name, area, instruments, genres, bio")
      .in("user_id", targetUserIds);

    if (performersError) {
      logSafeServerError("お気に入り演奏者取得エラー:", performersError);

      return NextResponse.json(
        {
          error:
            "お気に入り演奏者情報の取得に失敗しました",
        },
        { status: 500 }
      );
    }

    const {
      data: facilities,
      error: facilitiesError,
    } = await supabase
      .from("facilities")
      .select(
        "id, user_id, name, facility_type, description"
      )
      .in("user_id", targetUserIds);

    if (facilitiesError) {
      logSafeServerError("お気に入り施設取得エラー:", facilitiesError);

      return NextResponse.json(
        {
          error:
            "お気に入り施設情報の取得に失敗しました",
        },
        { status: 500 }
      );
    }

    if (auth.userType !== "facility" && auth.userType !== "performer") {
      return NextResponse.json(
        { error: "このアカウントではお気に入りを利用できません" },
        { status: 403 }
      );
    }

    const activeTargetUserIds = new Set(
      (targetUsers ?? []).map((target) => target.id)
    );
    const visibleFavoriteRows = favoriteRows.filter((favorite) =>
      activeTargetUserIds.has(favorite.target_user_id)
    );

    const favorites = visibleFavoriteRows.map((favorite) => {
      const targetUser =
        targetUsers?.find((target) => target.id === favorite.target_user_id) ?? null;
      const performer =
        performers?.find((item) => item.user_id === favorite.target_user_id) ?? null;
      const facility =
        facilities?.find((item) => item.user_id === favorite.target_user_id) ?? null;

      const publicUser = targetUser
        ? {
            display_name: targetUser.display_name,
            picture_url: targetUser.picture_url,
            user_type: targetUser.user_type,
            avatar_type: targetUser.avatar_type,
            avatar_emoji: targetUser.avatar_emoji,
            performers: performer ? { id: performer.id, name: performer.name, area: performer.area, instruments: performer.instruments, genres: performer.genres, bio: performer.bio } : null,
            facilities: facility ? { id: facility.id, name: facility.name, facility_type: facility.facility_type, description: facility.description } : null,
          }
        : null;

      return {
        id: favorite.id,
        target_performer_id: performer?.id ?? null,
        target_facility_id: facility?.id ?? null,
        notification_enabled: favorite.notification_enabled !== false,
        created_at: favorite.created_at,
        users: publicUser,
      };
    });

    return NextResponse.json(
      { favorites, conditionMatches, notificationSettings: notificationSettings ?? { enabled: false, conditions: {} } },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (error) {
    logSafeServerError("お気に入りAPIエラー:", error);

    return NextResponse.json(
      {
        error:
          "お気に入り情報の取得中にエラーが発生しました",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if ("response" in auth) {
      return auth.response;
    }
    const restriction = await enforceUserRestriction(auth.userId, "full");
    if (restriction) return restriction;

    if (auth.proxyContext && !isSameOriginRequest(request)) {
      return NextResponse.json({ error: "不正なリクエストです" }, { status: 403 });
    }

    const body: unknown = await request.json();
    const targetEntity = getTargetEntity(body, auth.userType);

    if (!targetEntity) {
      return NextResponse.json(
        { error: "お気に入り対象のプロフィールIDが指定されていません" },
        { status: 400 }
      );
    }

    if (auth.userType !== "facility" && auth.userType !== "performer") {
      return NextResponse.json(
        { error: "このアカウントではお気に入りを利用できません" },
        { status: 403 }
      );
    }

    let targetUserId: string | null = null;
    let targetProfileError: { message: string } | null = null;

    if (targetEntity.type === "performer") {
      const { data, error } = await supabase
        .from("performers")
        .select("user_id, users!inner(id)")
        .eq("id", targetEntity.id)
        .eq("users.account_status", "active")
        .maybeSingle();
      targetUserId = data?.user_id ?? null;
      targetProfileError = error;
    } else {
      const { data, error } = await supabase
        .from("facilities")
        .select("user_id, users!inner(id)")
        .eq("id", targetEntity.id)
        .eq("users.account_status", "active")
        .maybeSingle();
      targetUserId = data?.user_id ?? null;
      targetProfileError = error;
    }

    if (targetProfileError) {
      logSafeServerError("お気に入り対象ユーザー確認エラー:", targetProfileError);
      return NextResponse.json(
        { error: "お気に入り対象ユーザーの確認に失敗しました" },
        { status: 500 }
      );
    }

    if (!targetUserId) {
      return NextResponse.json(
        { error: "お気に入り対象のプロフィールが見つかりません" },
        { status: 404 }
      );
    }
    if (auth.userId === targetUserId) {
      return NextResponse.json(
        { error: "自分自身をお気に入りには登録できません" },
        { status: 400 }
      );
    }

    if (auth.proxyContext) {
      const audit = await logProxyOperation(auth.proxyContext, request, 'favorite_add', { targetUserId });
      if (!audit.success) {
        return NextResponse.json({ error: "代理操作の監査記録に失敗しました" }, { status: 500 });
      }
    }

    const {
      data: favorite,
      error: favoriteError,
    } = await supabase
      .from("favorites")
      .insert({
        user_id: auth.userId,
        target_user_id: targetUserId,
        notification_enabled: true,
      })
      .select("id, created_at, notification_enabled")
      .single();

    if (favoriteError) {
      if (favoriteError.code === "23505") {
        return NextResponse.json(
          {
            error:
              "すでにお気に入り登録されています",
          },
          { status: 409 }
        );
      }

      logSafeServerError("お気に入り登録エラー:", favoriteError);

      return NextResponse.json(
        { error: "お気に入り登録に失敗しました" },
        { status: 500 }
      );
    }

    return NextResponse.json({
      favorite: {
        id: favorite.id,
        ...(targetEntity.type === "performer" ? { target_performer_id: targetEntity.id } : { target_facility_id: targetEntity.id }),
        notification_enabled: true,
        created_at: favorite.created_at,
      },
    });
  } catch (error) {
    logSafeServerError("お気に入り登録APIエラー:", error);

    return NextResponse.json(
      {
        error:
          "お気に入り登録中にエラーが発生しました",
      },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);
    if ("response" in auth) return auth.response;
    const restriction = await enforceUserRestriction(auth.userId, "full");
    if (restriction) return restriction;
    if (auth.userType !== "facility" && auth.userType !== "performer") return NextResponse.json({ error: "このアカウントではお気に入りを利用できません" }, { status: 403 });
    if (auth.proxyContext && !isSameOriginRequest(request)) return NextResponse.json({ error: "不正なリクエストです" }, { status: 403 });
    const body = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) return NextResponse.json({ error: "更新内容が正しくありません" }, { status: 400 });
    if (auth.proxyContext) {
      const isFavoriteToggle = typeof body.favoriteId === "string" && typeof body.notificationEnabled === "boolean";
      const audit = await logProxyOperation(
        auth.proxyContext,
        request,
        isFavoriteToggle ? "favorite_notification_toggle" : "favorite_notification_conditions_update",
        isFavoriteToggle ? { notificationEnabled: body.notificationEnabled } : { enabled: body.enabled === true },
      );
      if (!audit.success) return NextResponse.json({ error: "代理操作の監査記録に失敗しました" }, { status: 500 });
    }
    if (typeof body.favoriteId === "string" && typeof body.notificationEnabled === "boolean") {
      const { data, error } = await supabase.from("favorites").update({ notification_enabled: body.notificationEnabled }).eq("id", body.favoriteId).eq("user_id", auth.userId).select("id, notification_enabled").maybeSingle();
      if (error) return NextResponse.json({ error: "通知設定を更新できませんでした" }, { status: 500 });
      if (!data) return NextResponse.json({ error: "お気に入りが見つかりません" }, { status: 404 });
      return NextResponse.json({ favorite: data });
    }
    if (typeof body.enabled === "boolean") {
      const conditions = normalizeConditions(body.conditions);
      if (!conditions) return NextResponse.json({ error: "通知条件の形式が正しくありません" }, { status: 400 });
      if (body.enabled && !conditions.areas.length && !conditions.genres.length && !conditions.instruments.length && !conditions.request_types.length) return NextResponse.json({ error: "通知条件を1つ以上入力してください" }, { status: 400 });
      const { error } = await supabase.from("favorite_notification_settings").upsert({ user_id: auth.userId, enabled: body.enabled, conditions, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      if (error) return NextResponse.json({ error: "通知条件を保存できませんでした" }, { status: 500 });
      return NextResponse.json({ success: true, notificationSettings: { enabled: body.enabled, conditions } });
    }
    return NextResponse.json({ error: "更新内容が正しくありません" }, { status: 400 });
  } catch (error) {
    logSafeServerError("お気に入り通知設定APIエラー:", error);
    return NextResponse.json({ error: "通知設定の更新に失敗しました" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if ("response" in auth) {
      return auth.response;
    }
    const restriction = await enforceUserRestriction(auth.userId, "full");
    if (restriction) return restriction;

    if (auth.proxyContext && !isSameOriginRequest(request)) {
      return NextResponse.json({ error: "不正なリクエストです" }, { status: 403 });
    }

    const body: unknown = await request.json();
    const targetEntity = getTargetEntity(body, auth.userType);

    if (!targetEntity) {
      return NextResponse.json(
        { error: "お気に入り対象のプロフィールIDが指定されていません" },
        { status: 400 }
      );
    }

    if (auth.userType !== "facility" && auth.userType !== "performer") {
      return NextResponse.json(
        { error: "このアカウントではお気に入りを利用できません" },
        { status: 403 }
      );
    }

    let targetUserId: string | null = null;
    let targetProfileError: { message: string } | null = null;

    if (targetEntity.type === "performer") {
      const { data, error } = await supabase
        .from("performers")
        .select("user_id")
        .eq("id", targetEntity.id)
        .maybeSingle();
      targetUserId = data?.user_id ?? null;
      targetProfileError = error;
    } else {
      const { data, error } = await supabase
        .from("facilities")
        .select("user_id")
        .eq("id", targetEntity.id)
        .maybeSingle();
      targetUserId = data?.user_id ?? null;
      targetProfileError = error;
    }

    if (targetProfileError) {
      logSafeServerError("お気に入り対象プロフィール取得エラー:", targetProfileError);
      return NextResponse.json(
        { error: "お気に入り対象の確認に失敗しました" },
        { status: 500 }
      );
    }

    if (!targetUserId) {
      return NextResponse.json(
        { error: "お気に入り対象のプロフィールが見つかりません" },
        { status: 404 }
      );
    }
    if (auth.proxyContext) {
      const audit = await logProxyOperation(auth.proxyContext, request, 'favorite_remove', { targetUserId });
      if (!audit.success) {
        return NextResponse.json({ error: "代理操作の監査記録に失敗しました" }, { status: 500 });
      }
    }


    const { error: deleteError } = await supabase
      .from("favorites")
      .delete()
      .eq("user_id", auth.userId)
      .eq("target_user_id", targetUserId);

    if (deleteError) {
      logSafeServerError("お気に入り解除エラー:", deleteError);

      return NextResponse.json(
        { error: "お気に入り解除に失敗しました" },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    logSafeServerError("お気に入り解除APIエラー:", error);

    return NextResponse.json(
      {
        error:
          "お気に入り解除中にエラーが発生しました",
      },
      { status: 500 }
    );
  }
}
