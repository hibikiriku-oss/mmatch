import { isAllowedDescription } from "@/lib/description-validation";
import { notifyFavoriteAndConditionMatches } from "@/lib/favorite-notifications";

import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import {
  getProxyOperationContextOrThrow,
  isSameOriginRequest,
  logProxyOperation,
} from "@/lib/proxy-operation";

const supabase = createLazySupabaseClient(undefined);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Context = {
  params: Promise<{ id: string }>;
};

async function getFacilityByLineUserId(request: NextRequest, lineUserId: string) {
  const { data: user, error: userError } = await supabase
    .from("users")
    .select("id, user_type")
    .eq("line_user_id", lineUserId)
    .eq("account_status", "active")
    .maybeSingle();

  if (userError || !user) return null;
  if (lineUserId === process.env.ADMIN_LINE_USER_ID?.trim()) {
    const role = await getAdminActiveRoleContextForIdentity(request, lineUserId, false);
    if (!role.ok || role.role !== "facility" || role.userId !== user.id) return null;
  } else if (user.user_type !== "facility") return null;

  const { data: facility, error: facilityError } = await supabase
    .from("facilities")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (facilityError || !facility) {
    return null;
  }

  return facility;
}

async function getFacilityByUserId(userId: string) {
  const { data: facility, error } = await supabase
    .from("facilities")
    .select("id")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !facility) return null;
  return facility;
}
async function getRestrictionUserId(lineUserId: string) {
  const { data, error } = await supabase.from("users").select("id").eq("line_user_id", lineUserId).eq("account_status", "active").maybeSingle();
  return error || !data ? null : data.id;
}

// 案件詳細取得
export async function GET(
  request: NextRequest,
  context: Context
) {
  try {
    const proxyContext = await getProxyOperationContextOrThrow(request);
    let facility: { id: string } | null = null;
    let viewerType: string | null = null;

    if (proxyContext) {
      viewerType = proxyContext.targetRole;
      if (viewerType === "facility") {
        facility = await getFacilityByUserId(proxyContext.targetUserId);
        if (!facility) {
          return NextResponse.json({ error: "施設プロフィールが見つかりません" }, { status: 403 });
        }
      }
      const audit = await logProxyOperation(proxyContext, request, "performance_request_detail_view");
      if (!audit.success) {
        return NextResponse.json({ error: "操作記録に失敗したため処理を中止しました" }, { status: 500 });
      }
    } else {
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";

      if (!idToken) {
        return NextResponse.json(
          { error: "ログインが必要です。LINEでログインしてください。" },
          {
            status: 401,
            headers: { "Cache-Control": "no-store" },
          }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return NextResponse.json(
          { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
          {
            status: 401,
            headers: { "Cache-Control": "no-store" },
          }
        );
      }

      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id, user_type")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .maybeSingle();

      if (userError || !user) {
        return NextResponse.json(
          { error: "ユーザー情報が見つかりません" },
          {
            status: 404,
            headers: { "Cache-Control": "no-store" },
          }
        );
      }

      if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
        // 管理者はDBの user_type ではなく、署名済みCookieの選択ロールを使う。
        // 管理者の演奏者/施設プロフィールを共用するため、DB上の user_type と選択ロールは独立している。
        const adminRole = await getAdminActiveRoleContextForIdentity(request, verified.userId, true);
        if (!adminRole.ok) return adminRole.response;
        if (adminRole.userId !== user.id) {
          return NextResponse.json(
            { error: "管理者アカウントを確認できません" },
            { status: 403, headers: { "Cache-Control": "no-store" } }
          );
        }

        viewerType = adminRole.role;
        if (viewerType === "facility") {
          facility = await getFacilityByUserId(adminRole.userId);
          if (!facility) {
            return NextResponse.json(
              { error: "施設プロフィールが見つかりません" },
              { status: 403, headers: { "Cache-Control": "no-store" } }
            );
          }
        }
      } else {
        viewerType = user.user_type;
        if (viewerType === "facility") {
          facility = await getFacilityByLineUserId(request, verified.userId);
          if (!facility) {
            return NextResponse.json(
              { error: "施設プロフィールが見つかりません" },
              {
                status: 403,
                headers: { "Cache-Control": "no-store" },
              }
            );
          }
        }
      }
    }

    const { id } = await context.params;

    if (!UUID_PATTERN.test(id)) {
      return NextResponse.json(
        { error: "案件IDが正しくありません" },
        {
          status: 400,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    let query = supabase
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
  venue_address,
  instruments,
  genres,
  reward,
  request_type,
  max_participants,
  min_participants,
  participation_fee,
  rental_fee,
  target_levels,
  status,
  created_at,
  facilities!inner (
    id,
    name,
    facility_type,
    description,
    users!inner(id)
  )
`)
      .eq("facilities.users.account_status", "active")
      .eq("id", id)
      .is("deleted_at", null);

    if (viewerType === "performer") {
      const today = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());

      query = query
        .eq("status", "open")
        .gte("application_deadline", today);
    } else if (viewerType === "facility" && facility) {
      query = query.eq("facility_id", facility.id);
    } else {
      return NextResponse.json(
        { error: "このユーザーには閲覧権限がありません" },
        {
          status: 403,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    const { data, error } = await query.maybeSingle();

    if (error) {
      console.error("案件詳細取得エラー:", error);

      return NextResponse.json(
        { error: "案件情報の取得に失敗しました" },
        {
          status: 500,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    if (!data) {
      return NextResponse.json(
        {
          error:
            "案件が見つからないか、この案件を表示する権限がありません",
        },
        {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    const facilityRelation = data.facilities;
    const safeFacility = facilityRelation && typeof facilityRelation === "object"
      ? (() => {
          const { users: _ownerJoin, ...publicFacility } = facilityRelation as any;
          return publicFacility;
        })()
      : facilityRelation;

    const { data: activeMatches, error: activeMatchesError } = await supabase
      .from("matches")
      .select("id, performance_status")
      .eq("request_id", id)
      .eq("status", "active");

    if (activeMatchesError) {
      console.error("成立済みマッチング数の取得に失敗しました");
      return NextResponse.json(
        { error: "案件のマッチング数を取得できませんでした" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    const activeMatchCount = (activeMatches || []).filter(
      (item) => item.performance_status !== "cancelled"
    ).length;

    return NextResponse.json(
      { request: { ...data, facilities: safeFacility, active_match_count: activeMatchCount } },
      {
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    console.error("案件詳細APIエラー:", error);

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}

// 案件編集
export async function PATCH(
  request: NextRequest,
  context: Context
) {
  try {
    const { id } = await context.params;
    const proxyContext = await getProxyOperationContextOrThrow(request);
    let facility: { id: string } | null = null;
    let restrictionUserId: string | null = null;

    if (proxyContext) {
      if (proxyContext.targetRole !== "facility" || !isSameOriginRequest(request)) {
        return NextResponse.json({ error: "この操作は許可されていません" }, { status: 403 });
      }
      restrictionUserId = proxyContext.targetUserId;
      facility = await getFacilityByUserId(proxyContext.targetUserId);
      if (!facility) {
        return NextResponse.json({ error: "施設プロフィールが見つかりません" }, { status: 403 });
      }
    } else {
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";

      if (!idToken) {
        return NextResponse.json(
          { error: "LINEの本人確認情報がありません。再ログインしてください。" },
          { status: 401 }
        );
      }

      const verified = await verifyLineIdToken(idToken);
      if (!verified) {
        return NextResponse.json(
          { error: "LINEの本人確認に失敗しました。再ログインしてください。" },
          { status: 401 }
        );
      }

      restrictionUserId = await getRestrictionUserId(verified.userId);
      facility = await getFacilityByLineUserId(request, verified.userId);
      if (!facility) {
        return NextResponse.json({ error: "施設ユーザーとして認証できません" }, { status: 403 });
      }
    }

    if (!restrictionUserId) return NextResponse.json({ error: "ユーザー情報を確認できません" }, { status: 404 });
    const restriction = await enforceUserRestriction(restrictionUserId, "partial");
    if (restriction) return restriction;

    const { data: existingRequest, error: existingError } =
      await supabase
        .from("performance_requests")
        .select(
          "id, facility_id, status, request_type, max_participants, min_participants, participation_fee, rental_fee, deleted_at"
        )
        .eq("id", id)
        .is("deleted_at", null)
        .single();

    if (existingError || !existingRequest) {
      return NextResponse.json(
        { error: "案件が見つかりません" },
        { status: 404 }
      );
    }

    if (existingRequest.facility_id !== facility.id) {
      return NextResponse.json(
        { error: "この案件を編集する権限がありません" },
        { status: 403 }
      );
    }

    if (existingRequest.status !== "open") {
      return NextResponse.json(
        {
          error:
            "募集終了またはマッチング済みの案件は編集できません",
        },
        { status: 409 }
      );
    }

    const body = await request.json();

    const VALID_TARGET_LEVELS = ["beginner", "amateur", "pro"] as const;
    type TargetLevel = (typeof VALID_TARGET_LEVELS)[number];

    if (
      (existingRequest.request_type !== "rental" && (
      !Array.isArray(body.target_levels) ||
      body.target_levels.length === 0 ||
      !body.target_levels.every(
        (level: unknown): level is TargetLevel =>
          typeof level === "string" &&
          VALID_TARGET_LEVELS.includes(level as TargetLevel)
      )
    ))
    ) {
      return NextResponse.json(
        {
          error:
            "募集対象ランクを1つ以上選択してください。選択できるランクはビギナー・アマチュア・プロです。",
        },
        { status: 400 }
      );
    }

    const normalizedTargetLevels = existingRequest.request_type === "rental"
      ? [...VALID_TARGET_LEVELS]
      : Array.from(new Set<TargetLevel>(body.target_levels));

    const title =
      typeof body.title === "string" ? body.title.trim() : "";

    const description =
      typeof body.description === "string"
        ? body.description.trim()
        : "";
    if (!isAllowedDescription(description)) return NextResponse.json({ error: "募集説明には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });

    const venueAddress =
      typeof body.venue_address === "string"
        ? body.venue_address.trim()
        : "";

    if (
      body.venue_address != null &&
      typeof body.venue_address !== "string"
    ) {
      return NextResponse.json(
        { error: "開催場所住所の形式が正しくありません" },
        { status: 400 }
      );
    }

    if (venueAddress.length > 500) {
      return NextResponse.json(
        { error: "開催場所住所は500文字以内で入力してください" },
        { status: 400 }
      );
    }

    const performanceDate =
      typeof body.performance_date === "string"
        ? body.performance_date
        : "";

    const applicationDeadline =
      typeof body.application_deadline === "string"
        ? body.application_deadline
        : "";

    const startTime =
      typeof body.start_time === "string"
        ? body.start_time
        : "";

    const endTime =
      typeof body.end_time === "string"
        ? body.end_time
        : "";

    const area =
      typeof body.area === "string" ? body.area.trim() : "";

    const instruments = Array.isArray(body.instruments)
      ? body.instruments
          .filter((item: unknown) => typeof item === "string")
          .map((item: string) => item.trim())
          .filter(Boolean)
      : [];

    const genres = Array.isArray(body.genres)
      ? body.genres
          .filter((item: unknown) => typeof item === "string")
          .map((item: string) => item.trim())
          .filter(Boolean)
      : [];

    const reward =
      ["rental", "session"].includes(existingRequest.request_type) ||
      body.reward === null ||
      body.reward === undefined ||
      body.reward === ""
        ? null
        : Number(body.reward);

    const participationFee =
      body.participation_fee === null ||
      body.participation_fee === undefined ||
      body.participation_fee === ""
        ? null
        : Number(body.participation_fee);

    const rentalFee =
      body.rental_fee === null ||
      body.rental_fee === undefined ||
      body.rental_fee === ""
        ? null
        : Number(body.rental_fee);

    const requestType = existingRequest.request_type;
    const isGroupRequest = ["live", "festival", "session"].includes(requestType);
    const maxParticipants = isGroupRequest
      ? Number(body.max_participants ?? existingRequest.max_participants)
      : requestType === "rental" ? 1 : null;
    const minParticipants = isGroupRequest
      ? Number(body.min_participants ?? existingRequest.min_participants)
      : null;

    if (
      isGroupRequest &&
      (maxParticipants === null ||
        minParticipants === null ||
        !Number.isInteger(maxParticipants) ||
        maxParticipants < 1 ||
        !Number.isInteger(minParticipants) ||
        minParticipants < 1 ||
        minParticipants > maxParticipants)
    ) {
      return NextResponse.json(
        { error: "最低開催組数と最大募集組数を確認してください" },
        { status: 400 }
      );
    }

    if (
      participationFee !== null &&
      (
        !Number.isInteger(participationFee) ||
        participationFee < 0
      )
    ) {
      return NextResponse.json(
        { error: "参加費は0以上の整数で入力してください" },
        { status: 400 }
      );
    }

    if (
      rentalFee !== null &&
      (!Number.isInteger(rentalFee) || rentalFee < 0)
    ) {
      return NextResponse.json(
        { error: "レンタル利用料金は0以上の整数で入力してください" },
        { status: 400 }
      );
    }

    if (
      ["live", "festival", "session"].includes(requestType) &&
      rentalFee !== null
    ) {
      return NextResponse.json(
        { error: "この募集タイプではレンタル利用料金を設定できません" },
        { status: 400 }
      );
    }

    if (requestType === "rental" && participationFee !== null) {
      return NextResponse.json(
        { error: "レンタルでは参加費を設定できません" },
        { status: 400 }
      );
    }

    if (!title) {
      return NextResponse.json(
        { error: "案件タイトルを入力してください" },
        { status: 400 }
      );
    }

    if (!performanceDate) {
      return NextResponse.json(
        { error: "演奏日を入力してください" },
        { status: 400 }
      );
    }

    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    if (!applicationDeadline) {
      return NextResponse.json(
        { error: "募集期限を入力してください" },
        { status: 400 }
      );
    }

    if (performanceDate <= today) {
      return NextResponse.json(
        { error: "演奏日は明日以降の日付を指定してください" },
        { status: 400 }
      );
    }

    if (applicationDeadline < today) {
      return NextResponse.json(
        { error: "募集期限は今日以降の日付を指定してください" },
        { status: 400 }
      );
    }

    if (existingRequest.request_type === "session" ? applicationDeadline > performanceDate : applicationDeadline >= performanceDate) {
      return NextResponse.json(
        { error: existingRequest.request_type === "session" ? "セッションの募集期限は開催日当日までに設定してください" : "募集期限は演奏日の前日までに設定してください" },
        { status: 400 }
      );
    }

    if (!startTime || !endTime) {
      return NextResponse.json(
        { error: "開始時間と終了時間を入力してください" },
        { status: 400 }
      );
    }

    if (reward !== null && (!Number.isInteger(reward) || reward < 0)) {
      return NextResponse.json(
        { error: "報酬は0以上の整数で入力してください" },
        { status: 400 }
      );
    }

    if (reward !== null && reward > 0 && normalizedTargetLevels.includes("beginner")) {
      return NextResponse.json(
        { error: "謝礼ありの案件ではビギナーを募集対象にできません。アマチュア・プロから選択してください。" },
        { status: 400 }
      );
    }

    if (proxyContext) {
      const audit = await logProxyOperation(proxyContext, request, "performance_request_update", { requestId: id });
      if (!audit.success) {
        return NextResponse.json({ error: "操作記録に失敗したため更新を中止しました" }, { status: 500 });
      }
    }

    const { data, error } = await supabase
      .from("performance_requests")
      .update({
        title,
        description: description || null,
        performance_date: performanceDate,
        application_deadline: applicationDeadline,
        start_time: startTime,
        end_time: endTime,
        area: area || null,
        venue_address: venueAddress || null,
        instruments: requestType === "rental" ? [] : instruments,
        genres: requestType === "rental" ? [] : genres,
        reward,
        target_levels: normalizedTargetLevels,
        max_participants: maxParticipants,
        min_participants: minParticipants,
        participation_fee:
          ["live", "festival", "session"].includes(requestType)
            ? participationFee
            : null,
        rental_fee:
          requestType === "rental" ? rentalFee : null,
      })
      .eq("id", id)
      .eq("facility_id", facility.id)
      .eq("status", "open")
      .is("deleted_at", null)
      .select()
      .maybeSingle();

    if (error) {
      console.error("案件更新エラー:", error);

      return NextResponse.json(
        { error: "案件の更新に失敗しました" },
        { status: 500 }
      );
    }

    if (!data) {
      return NextResponse.json(
        {
          error:
            "この案件は編集できません。マッチング済み、または募集終了している可能性があります。",
        },
        { status: 409 }
      );
    }

    const { data: facilityOwner } = await supabase
      .from("facilities")
      .select("user_id")
      .eq("id", facility.id)
      .maybeSingle();
    if (facilityOwner?.user_id) {
      await notifyFavoriteAndConditionMatches(supabase, {
        ownerUserId: facilityOwner.user_id,
        itemId: data.id,
        itemKind: "performance_request",
        title: data.title,
        area: data.area,
        genres: Array.isArray(data.genres) ? data.genres : [],
        instruments: Array.isArray(data.instruments) ? data.instruments : [],
        requestType: data.request_type,
      });
    }

    return NextResponse.json({
      message: "案件を更新しました",
      request: data,
    });
  } catch (error) {
    console.error("案件更新APIエラー:", error);

    return NextResponse.json(
      { error: "案件の更新中にエラーが発生しました" },
      { status: 500 }
    );
  }
}

// 案件削除
export async function DELETE(
  request: NextRequest,
  context: Context
) {
  try {
    const proxyContext = await getProxyOperationContextOrThrow(request);
    const { id } = await context.params;

    if (!UUID_PATTERN.test(id)) {
      return NextResponse.json(
        { error: "案件IDが正しくありません" },
        { status: 400 }
      );
    }

    let facilityId: string;
    let lineUserId: string | null = null;
    let restrictionUserId: string | null = null;

    if (proxyContext) {
      if (proxyContext.targetRole !== "facility") {
        return NextResponse.json(
          { error: "施設アカウントでのみ操作できます" },
          { status: 403 }
        );
      }

      if (!isSameOriginRequest(request)) {
        return NextResponse.json(
          { error: "不正なリクエストです" },
          { status: 403 }
        );
      }

      const facility = await getFacilityByUserId(proxyContext.targetUserId);

      if (!facility) {
        return NextResponse.json(
          { error: "施設ユーザーとして認証できません" },
          { status: 403 }
        );
      }

      facilityId = facility.id;
      restrictionUserId = proxyContext.targetUserId;

      const audit = await logProxyOperation(
        proxyContext,
        request,
        "performance_request_delete",
        { request_id: id, facility_id: facility.id }
      );

      if (!audit.success) {
        return NextResponse.json(
          { error: "代理操作の監査記録に失敗したため、削除を中止しました" },
          { status: 500 }
        );
      }
    } else {
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";

      if (!idToken) {
        return NextResponse.json(
          {
            error: "LINEの本人確認情報がありません。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      const verified = await verifyLineIdToken(idToken);

      if (!verified) {
        return NextResponse.json(
          {
            error: "LINEの本人確認に失敗しました。再ログインしてください。",
          },
          { status: 401 }
        );
      }

      const facility = await getFacilityByLineUserId(request, verified.userId);

      if (!facility) {
        return NextResponse.json(
          { error: "施設ユーザーとして認証できません" },
          { status: 403 }
        );
      }

      facilityId = facility.id;
      lineUserId = verified.userId;
      restrictionUserId = await getRestrictionUserId(verified.userId);
    }

    if (!restrictionUserId) return NextResponse.json({ error: "ユーザー情報を確認できません" }, { status: 404 });
    const restriction = await enforceUserRestriction(restrictionUserId, "full");
    if (restriction) return restriction;

    const { data: deletion, error: deletionError } = await supabase.rpc(
      "delete_open_performance_request_atomic",
      {
        p_request_id: id,
        p_facility_id: facilityId,
        p_line_user_id: lineUserId,
      }
    );

    if (deletionError || !deletion?.success) {
      const errorCode = deletion?.errorCode;

      if (errorCode === "not_found") {
        return NextResponse.json(
          { error: "案件が見つかりません" },
          { status: 404 }
        );
      }

      if (errorCode === "already_deleted") {
        return NextResponse.json(
          { error: "この案件はすでに削除されています" },
          { status: 404 }
        );
      }
      if (errorCode === "not_owner") {
        return NextResponse.json(
          { error: "この案件を削除する権限がありません" },
          { status: 403 }
        );
      }

      if (errorCode === "facility_inactive") {
        return NextResponse.json(
          { error: "施設アカウントが現在利用できません" },
          { status: 403 }
        );
      }

      if (errorCode === "not_open") {
        return NextResponse.json(
          {
            error:
              "募集中の案件のみ削除できます。募集終了またはマッチング済みの案件は削除できません。",
          },
          { status: 409 }
        );
      }

      if (errorCode === "has_applications") {
        return NextResponse.json(
          {
            error:
              "応募履歴がある案件は、募集期限を過ぎてから削除できます。応募状況をご確認ください。",
          },
          { status: 409 }
        );
      }

      if (errorCode === "has_matches") {
        return NextResponse.json(
          { error: "マッチング履歴がある案件は削除できません。" },
          { status: 409 }
        );
      }

      if (errorCode === "has_application_attempts") {
        return NextResponse.json(
          {
            error:
              "応募試行履歴がある案件は、募集期限を過ぎてから削除できます。",
          },
          { status: 409 }
        );
      }

      if (errorCode === "has_band_trade_history") {
        return NextResponse.json(
          { error: "バンド応募・取引履歴がある案件は削除できません。" },
          { status: 409 }
        );
      }

      if (errorCode === "has_participant_claims") {
        return NextResponse.json(
          { error: "参加者確定履歴がある案件は削除できません。" },
          { status: 409 }
        );
      }

      if (errorCode === "has_coin_transactions") {
        return NextResponse.json(
          { error: "コイン取引履歴がある案件は削除できません。" },
          { status: 409 }
        );
      }

      if (errorCode === "has_fee_snapshots") {
        return NextResponse.json(
          { error: "手数料の記録がある案件は削除できません。" },
          { status: 409 }
        );
      }

      if (errorCode === "unreviewed_dependency") {
        console.error(
          "案件削除RPC: 未監査の依存関係またはDELETE triggerを検出しました"
        );

        return NextResponse.json(
          {
            error:
              "案件の関連データ構造が未確認のため、安全のため削除を中止しました",
          },
          { status: 409 }
        );
      }

      console.error(
        "案件削除RPCエラー:",
        deletionError?.message || errorCode
      );

      return NextResponse.json(
        { error: "案件の削除に失敗しました" },
        { status: 500 }
      );
    }

    return NextResponse.json({
      message: "削除しました",
    });
  } catch (error) {
    console.error("案件削除APIエラー:", error);

    return NextResponse.json(
      { error: "案件の削除中にエラーが発生しました" },
      { status: 500 }
    );
  }
}
