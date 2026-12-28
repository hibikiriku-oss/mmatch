import { isAllowedDescription } from "@/lib/description-validation";
import { notifyFavoriteAndConditionMatches } from "@/lib/favorite-notifications";

import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import Holidays from "date-holidays";
import { areaMatches } from "@/lib/area-matching";
import { verifyLineIdToken } from "@/lib/line-auth";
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

const PAGE_SIZE_MAX = 10;
const FETCH_BATCH_SIZE = 1000;

const VALID_TARGET_LEVELS = ["beginner", "amateur", "pro"] as const;

type TargetLevel = (typeof VALID_TARGET_LEVELS)[number];
type DateType = "weekday" | "weekendHoliday" | "";

function getAreaPrefecture(value: string): string {
  const normalized = value
    .normalize("NFKC")
    .replace(/[ 　\t]/g, "")
    .trim();

  return normalized.match(/^(北海道|東京都|大阪府|京都府|.{2,3}県)/)?.[0] ?? "";
}

// 日本時間で今日の日付を YYYY-MM-DD 形式で取得
function getJapanToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  return `${year}-${month}-${day}`;
}

// 実在する日付かどうかも検証
function isValidDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isValidTime(value: string) {
  if (!/^\d{2}:\d{2}$/.test(value)) return false;

  const [hours, minutes] = value.split(":").map(Number);

  return hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59;
}

function getJapanHolidayDates(years: number[]) {
  const holidayCalendar = new Holidays("JP");
  const holidayDates = new Set<string>();

  for (const year of Array.from(new Set(years))) {
    for (const holiday of holidayCalendar.getHolidays(year)) {
      if (holiday.type !== "public") continue;

      const date = String(holiday.date).slice(0, 10);
      if (isValidDate(date)) holidayDates.add(date);
    }
  }

  return holidayDates;
}

function matchesDateType(
  date: string,
  dateType: DateType,
  holidayDates: Set<string>
) {
  if (!dateType) return true;

  const day = new Date(`${date}T12:00:00+09:00`).getDay();
  const isWeekend = day === 0 || day === 6;
  const isHoliday = holidayDates.has(date);

  if (dateType === "weekday") return !isWeekend && !isHoliday;
  if (dateType === "weekendHoliday") return isWeekend || isHoliday;

  return true;
}

/**
 * DBユーザーIDから演奏者アカウントかどうかを確認します。
 */
async function isPerformerUser(userId: string): Promise<boolean> {
  const { data: user, error } = await supabase
    .from("users")
    .select("user_type")
    .eq("id", userId)
    .eq("account_status", "active")
    .maybeSingle();

  if (error) {
    throw new Error("閲覧ユーザーの確認に失敗しました");
  }

  return user?.user_type === "performer";
}

/**
 * DBユーザーIDから演奏者の活動エリアを取得します。
 * areas に有効な値があれば areas を優先し、
 * 空の場合のみ従来の area を使用します。
 */
async function getPerformerProfile(
  userId: string
): Promise<{ id: string; areas: string[] } | null> {
  // 呼び出し元で閲覧権限を確認済みのため、users の再取得は不要です。
  const { data: performer, error: performerError } = await supabase
    .from("performers")
    .select("id, area, areas")
    .eq("user_id", userId)
    .maybeSingle();

  if (performerError) {
    throw new Error(`演奏者プロフィール取得エラー: ${performerError.message}`);
  }

  if (!performer) return null;

  const savedAreas = Array.isArray(performer.areas)
    ? performer.areas
        .filter(
          (value): value is string =>
            typeof value === "string" && value.trim().length > 0
        )
        .map((value) => value.trim())
    : [];

  const areas = savedAreas.length > 0
    ? Array.from(new Set(savedAreas))
    : typeof performer.area === "string" && performer.area.trim()
      ? [performer.area.trim()]
      : [];

  return { id: performer.id, areas };
}

// 演奏依頼一覧取得
export async function GET(request: NextRequest) {
  try {
    // 代理セッションを確認。Cookieがあるのに無効な場合は通常認証へフォールバックしない。
    const hasProxyCookie = Boolean(
      request.cookies.get(PROXY_SESSION_COOKIE)?.value
    );
    const proxy = hasProxyCookie
      ? await getProxyOperationContext(request)
      : null;

    if (hasProxyCookie && !proxy) {
      return proxyUnauthorizedResponse();
    }

    if (proxy && proxy.targetRole !== "performer") {
      return NextResponse.json(
        { error: "この操作は演奏者アカウントの代理操作では利用できません" },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const today = getJapanToday();

    const page = Math.max(
      1,
      Number.parseInt(searchParams.get("page") || "1", 10) || 1
    );

    const limit = Math.min(
      PAGE_SIZE_MAX,
      Math.max(
        1,
        Number.parseInt(searchParams.get("limit") || "10", 10) || 10
      )
    );

    const keyword = (searchParams.get("keyword") || "").trim();
    const area = searchParams.get("area") || "";
    const instrument = searchParams.get("instrument") || "";
    const genre = searchParams.get("genre") || "";
    const date = searchParams.get("date") || "";
    const dateFrom = searchParams.get("dateFrom") || "";
    const dateTo = searchParams.get("dateTo") || "";
    const dateType = (searchParams.get("dateType") || "") as DateType;
    const timePreset = searchParams.get("timePreset") || "";
    const requestedTimeStart = searchParams.get("timeStart") || "";
    const requestedTimeEnd = searchParams.get("timeEnd") || "";
    const rewardOnly = searchParams.get("rewardOnly") === "true";
    const sort = searchParams.get("sort") || "newest";
    const requestType = searchParams.get("requestType") || "performance";
    const minParticipantsFilter = searchParams.get("minParticipants") || "";
    const maxParticipantsFilter = searchParams.get("maxParticipants") || "";

    if (
      (minParticipantsFilter && (!Number.isInteger(Number(minParticipantsFilter)) || Number(minParticipantsFilter) < 1)) ||
      (maxParticipantsFilter && (!Number.isInteger(Number(maxParticipantsFilter)) || Number(maxParticipantsFilter) < 0))
    ) {
      return NextResponse.json({ error: "参加組数の指定が正しくありません" }, { status: 400 });
    }

    if (!["performance", "events", "event", "rental"].includes(requestType)) {
      return NextResponse.json(
        { error: "募集タイプの指定が正しくありません" },
        { status: 400 }
      );
    }

    if (
      dateType &&
      dateType !== "weekday" &&
      dateType !== "weekendHoliday"
    ) {
      return NextResponse.json(
        { error: "開催日の指定が正しくありません" },
        { status: 400 }
      );
    }

    if (date && !isValidDate(date)) {
      return NextResponse.json(
        { error: "開催日の形式が正しくありません" },
        { status: 400 }
      );
    }

    if (
      (dateFrom && !isValidDate(dateFrom)) ||
      (dateTo && !isValidDate(dateTo))
    ) {
      return NextResponse.json(
        { error: "日付範囲の形式が正しくありません" },
        { status: 400 }
      );
    }

    if (dateFrom && dateTo && dateFrom > dateTo) {
      return NextResponse.json(
        { error: "開始日は終了日以前の日付にしてください" },
        { status: 400 }
      );
    }

    if (
      (requestedTimeStart && !isValidTime(requestedTimeStart)) ||
      (requestedTimeEnd && !isValidTime(requestedTimeEnd))
    ) {
      return NextResponse.json(
        { error: "時刻の形式が正しくありません" },
        { status: 400 }
      );
    }

    let timeStart = requestedTimeStart;
    let timeEnd = requestedTimeEnd;

    if (timePreset === "morning") {
      timeStart = "06:00";
      timeEnd = "12:00";
    } else if (timePreset === "afternoon") {
      timeStart = "12:00";
      timeEnd = "17:00";
    } else if (timePreset === "evening") {
      timeStart = "17:00";
      timeEnd = "23:59";
    }

    if (timeStart && timeEnd && timeStart >= timeEnd) {
      return NextResponse.json(
        { error: "終了時刻は開始時刻より後にしてください" },
        { status: 400 }
      );
    }

    // 代理操作では対象ユーザーIDを使用し、管理者のLINE IDは使用しません。
    // 通常ログインでは従来どおりLINE IDトークンで本人確認します。
    let userId: string | null = proxy?.targetUserId ?? null;
    let authenticatedLineUserId: string | null = null;

    if (!proxy) {
      const authorization = request.headers.get("authorization");
      const idToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";

      if (idToken) {
        const verified = await verifyLineIdToken(idToken);

        if (!verified) {
          return NextResponse.json(
            {
              error: "LINEの本人確認に失敗しました。再ログインしてください。",
            },
            { status: 401 }
          );
        }

        authenticatedLineUserId = verified.userId;
        const { data: user, error: userError } = await supabase
          .from("users")
          .select("id")
          .eq("line_user_id", verified.userId)
          .eq("account_status", "active")
          .maybeSingle();

        if (userError) {
          throw new Error(`ユーザー取得エラー: ${userError.message}`);
        }

        userId = user?.id ?? null;
      }
    }

    let canViewPerformerDetails = userId ? await isPerformerUser(userId) : false;
    if (authenticatedLineUserId === process.env.ADMIN_LINE_USER_ID?.trim()) {
      const role = await getAdminActiveRoleContextForIdentity(request, authenticatedLineUserId!, false);
      if (!role.ok) return role.response;
      canViewPerformerDetails = role.role === "performer";
    }

    const performerProfile =
      canViewPerformerDetails && userId
        ? await getPerformerProfile(userId)
        : null;
    const performerAreas =
      canViewPerformerDetails && userId
        ? performerProfile?.areas ?? []
        : null;

    const keywordGroups = keyword
      .split(/[,、]/)
      .map((group) => group.trim().split(/[ \t　]+/).filter(Boolean))
      .filter((group) => group.length > 0);
    const from = (page - 1) * limit;
    const matchingPageRequests: Record<string, any>[] = [];
    let totalMatchingRequests = 0;
    const holidayDates = new Set<string>();
    const loadedHolidayYears = new Set<number>();

    for (let offset = 0; ; offset += FETCH_BATCH_SIZE) {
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
            name,
            facility_type,
            users!inner(id)
          )
        `)
        .eq("facilities.users.account_status", "active")
        .eq("status", "open")
        .is("deleted_at", null)
        .gte("application_deadline", today);

      if (requestType === "performance") {
        query = query.eq("request_type", "performance");
      } else if (requestType === "event") {
        query = query.in("request_type", [
          "live",
          "festival",
          "session",
        ]);
      } else if (requestType === "rental") {
        query = query.eq("request_type", "rental");
      } else {
        query = query.in("request_type", [
          "live",
          "festival",
          "session",
          "rental",
        ]);
      }


      // 活動エリアの判定は階層関係を含むため、最終判定は既存の areaMatches で行います。
      // 先に同一都道府県とエリア未設定だけをDBで取得し、候補行数を減らします。
      if (performerAreas !== null && performerAreas.length > 0) {
        const prefectures = Array.from(
          new Set(
            performerAreas
              .map(getAreaPrefecture)
              .filter((value) => value.length > 0)
          )
        );
        const areaConditions = ["area.is.null", "area.eq."];
        for (const prefecture of prefectures) {
          // 空白の正規化差を考慮して文字間にワイルドカードを置き、候補を取りこぼさないようにします。
          const pattern = Array.from(prefecture).join("%");
          areaConditions.push(`area.ilike.%${pattern}%`);
        }
        query = query.or(areaConditions.join(","));
      }

      if (instrument) {
        query = query.contains("instruments", [instrument]);
      }

      if (genre) {
        query = query.contains("genres", [genre]);
      }

      if (date) {
        query = query.eq("performance_date", date);
      }

      if (dateFrom) {
        query = query.gte("performance_date", dateFrom);
      }

      if (dateTo) {
        query = query.lte("performance_date", dateTo);
      }

      if (rewardOnly) {
        query = query.gt("reward", 0);
      }

      // 時間帯条件はDB側で先に絞り込み、不要な行をアプリ側へ転送しません。
      // matchesTimeRange と同じく、募集時間と希望時間の重なりを判定します。
      if (timeStart && timeEnd) {
        query = query.lt("start_time", timeEnd).gt("end_time", timeStart);
      } else if (timeStart) {
        query = query.gt("end_time", timeStart);
      } else if (timeEnd) {
        query = query.lt("start_time", timeEnd);
      }

      // 並び替えもDB側に寄せ、全件取得後のJavaScriptソートを避けます。
      // 同時刻の順序を安定させるため、最後にIDをタイブレーカーとして使います。
      if (sort === "date") {
        query = query
          .order("performance_date", { ascending: true })
          .order("created_at", { ascending: false })
          .order("id", { ascending: false });
      } else {
        query = query
          .order("created_at", { ascending: false })
          .order("id", { ascending: false });
      }

      query = query.range(offset, offset + FETCH_BATCH_SIZE - 1);

      const { data, error } = await query;

      if (error) {
        logSafeServerError("演奏依頼一覧取得エラー:", error);
        return NextResponse.json(
          { error: "演奏依頼一覧の取得に失敗しました" },
          { status: 500, headers: { "Cache-Control": "no-store" } }
        );
      }

      const batch = data || [];
      let filteredBatch = batch;
      if (keywordGroups.length > 0) {
        filteredBatch = filteredBatch.filter((item) => {
          const searchable = [
            item.title,
            item.description,
            item.area,
            item.venue_address,
          ].filter((value) => typeof value === "string").join(" ").toLocaleLowerCase();
          return keywordGroups.some((group) =>
            group.every((token) => searchable.includes(token.toLocaleLowerCase()))
          );
        });
      }


      // 取得順はDB側で確定済みなので、後段の厳密な条件もバッチ単位で適用できます。
      // 全件をメモリに保持せず、要求ページ分だけを残します。
      if (requestType === "event" && (minParticipantsFilter || maxParticipantsFilter)) {
        filteredBatch = filteredBatch.filter((item) => {
          const maximum = Number(item.max_participants ?? 0);
          const minimum = Number(item.min_participants ?? 0);
          if (minParticipantsFilter && maximum < Number(minParticipantsFilter)) return false;
          if (maxParticipantsFilter && item.min_participants != null && minimum > Number(maxParticipantsFilter)) return false;
          return true;
        });
      }

      if (performerAreas !== null && performerAreas.length > 0) {
        filteredBatch = filteredBatch.filter((item) => {
          const requestArea =
            typeof item.area === "string" ? item.area.trim() : "";

          if (!requestArea) return true;

          return performerAreas.some((performerArea) =>
            areaMatches(performerArea, requestArea)
          );
        });
      }

      if (dateType && filteredBatch.length > 0) {
        const years = Array.from(
          new Set(
            filteredBatch.map((item) =>
              Number(String(item.performance_date).slice(0, 4))
            )
          )
        ).filter((year) => Number.isInteger(year) && year > 0);
        const missingYears = years.filter(
          (year) => !loadedHolidayYears.has(year)
        );

        if (missingYears.length > 0) {
          for (const holidayDate of getJapanHolidayDates(missingYears)) {
            holidayDates.add(holidayDate);
          }
          for (const year of missingYears) {
            loadedHolidayYears.add(year);
          }
        }

        filteredBatch = filteredBatch.filter((item) =>
          matchesDateType(
            String(item.performance_date).slice(0, 10),
            dateType,
            holidayDates
          )
        );
      }

      for (const item of filteredBatch) {
        if (
          totalMatchingRequests >= from &&
          totalMatchingRequests < from + limit
        ) {
          matchingPageRequests.push(item);
        }
        totalMatchingRequests += 1;
      }

      if (batch.length < FETCH_BATCH_SIZE) break;
    }

    // 時間帯の絞り込みと並び替えは、取得クエリ側で処理済みです。
    const total = totalMatchingRequests;
    const selectedRequests = matchingPageRequests;

    // 未ログイン利用者には施設プロフィール情報を返さない。
    const requests: typeof selectedRequests = selectedRequests.map((item) => {
      const facility = item.facilities;
      const safeFacility = facility && typeof facility === "object"
        ? (() => {
            const { users: _ownerJoin, ...publicFacility } = facility as any;
            return publicFacility;
          })()
        : facility;

      return canViewPerformerDetails
        ? { ...item, facilities: safeFacility }
        : {
            ...item,
            venue_address: null,
            facilities: null,
          };
    });

    // ログイン中の演奏者の応募状況を取得
    let requestsWithApplicationStatus: Array<
      (typeof requests)[number] & { application_status: string | null }
    > = requests.map((item) => ({
      ...item,
      application_status: null as string | null,
    }));

    if (
      canViewPerformerDetails &&
      performerProfile &&
      requests.length > 0
    ) {
      const requestIds = requests.map((item) => item.id);

      const { data: applications, error: applicationsError } =
        await supabase
          .from("applications")
          .select("request_id, status")
          .eq("performer_id", performerProfile.id)
          .in("request_id", requestIds);

      if (applicationsError) {
        throw new Error(
          `応募状況取得エラー: ${applicationsError.message}`
        );
      }

      const applicationStatusByRequestId = new Map(
        (applications || []).map((application) => [
          application.request_id,
          application.status,
        ])
      );

      requestsWithApplicationStatus = requests.map((item) => ({
        ...item,
        application_status:
          applicationStatusByRequestId.get(item.id) ?? null,
      }));
    }

    return NextResponse.json(
      {
        requests: requestsWithApplicationStatus.map((item) => ({
          ...item,
          request_type:
            item.request_type === "festival" ? "live" : item.request_type,
        })),
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (error) {
    logSafeServerError("演奏依頼一覧APIエラー:", error);

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}

// 演奏依頼登録
export async function POST(request: NextRequest) {
  try {
    // 代理セッションを確認。無効なCookieから通常認証へフォールバックしません。
    const hasProxyCookie = Boolean(
      request.cookies.get(PROXY_SESSION_COOKIE)?.value
    );
    const proxy = hasProxyCookie
      ? await getProxyOperationContext(request)
      : null;

    if (hasProxyCookie && !proxy) {
      return proxyUnauthorizedResponse();
    }

    if (proxy) {
      if (proxy.targetRole !== "facility") {
        return NextResponse.json(
          { error: "施設アカウントの代理操作でのみ登録できます" },
          { status: 403 }
        );
      }

      if (!isSameOriginRequest(request)) {
        return NextResponse.json(
          { error: "不正なリクエストです" },
          { status: 403 }
        );
      }
    }

    const body = await request.json();

    const {
      title,
      description,
      performanceDate,
      applicationDeadline,
      startTime,
      endTime,
      area,
      instruments,
      genres,
      reward,
      targetLevels,
      requestType = "performance",
      maxParticipants,
      minParticipants,
      participationFee,
      rentalFee,
      venue_address,
    } = body;

    const venueAddress =
      typeof venue_address === "string" ? venue_address.trim() : "";

    if (!isAllowedDescription(description)) return NextResponse.json({ error: "募集説明には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });

    if (venue_address != null && typeof venue_address !== "string") {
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

    if (
      !title ||
      !performanceDate ||
      !applicationDeadline ||
      !startTime ||
      !endTime ||
      !venueAddress
    ) {
      return NextResponse.json(
        { error: "必須項目が入力されていません" },
        { status: 400 }
      );
    }

    if (
      typeof performanceDate !== "string" ||
      !isValidDate(performanceDate) ||
      typeof applicationDeadline !== "string" ||
      !isValidDate(applicationDeadline)
    ) {
      return NextResponse.json(
        { error: "演奏日または応募期限の日付が正しくありません" },
        { status: 400 }
      );
    }

    const validRequestTypes = [
      "performance",
      "live",
      "festival",
      "session",
      "rental",
    ];

    if (
      typeof requestType !== "string" ||
      !validRequestTypes.includes(requestType)
    ) {
      return NextResponse.json(
        { error: "募集タイプが正しくありません" },
        { status: 400 }
      );
    }

    if (
      requestType !== "performance" && requestType !== "rental" &&
      (!Number.isInteger(Number(maxParticipants)) ||
        Number(maxParticipants) < 1)
    ) {
      return NextResponse.json(
        { error: "最大参加人数は1人以上で入力してください" },
        { status: 400 }
      );
    }

    const isGroupRequest = ["live", "festival", "session"].includes(requestType);
    if (
      isGroupRequest &&
      minParticipants != null && minParticipants !== "" &&
      (!Number.isInteger(Number(minParticipants)) ||
        Number(minParticipants) < 0 ||
        Number(minParticipants) > Number(maxParticipants))
    ) {
      return NextResponse.json(
        { error: "最低開催組数は0組以上で、最大募集組数以下にしてください" },
        { status: 400 }
      );
    }

    if (
      participationFee != null &&
      participationFee !== "" &&
      (!Number.isInteger(Number(participationFee)) ||
        Number(participationFee) < 0)
    ) {
      return NextResponse.json(
        { error: "参加費は0円以上の整数で入力してください" },
        { status: 400 }
      );
    }

    if (
      rentalFee != null &&
      rentalFee !== "" &&
      (!Number.isInteger(Number(rentalFee)) ||
        Number(rentalFee) < 0)
    ) {
      return NextResponse.json(
        { error: "レンタル利用料金は0円以上の整数で入力してください" },
        { status: 400 }
      );
    }

    if (
      !["rental", "session"].includes(requestType) &&
      reward != null &&
      reward !== "" &&
      (!Number.isInteger(Number(reward)) || Number(reward) < 0)
    ) {
      return NextResponse.json(
        { error: "謝礼は0円以上の整数で入力してください" },
        { status: 400 }
      );
    }

    if (
      ["performance", "live", "festival", "session"].includes(requestType) &&
      rentalFee != null &&
      rentalFee !== ""
    ) {
      return NextResponse.json(
        { error: "レンタル以外では利用料金を設定できません" },
        { status: 400 }
      );
    }

    if (
      requestType === "rental" &&
      participationFee != null &&
      participationFee !== ""
    ) {
      return NextResponse.json(
        { error: "参加費を設定できるのはライブ・フェス・セッションです" },
        { status: 400 }
      );
    }

    const today = getJapanToday();

    if (performanceDate <= today) {
      return NextResponse.json(
        { error: "演奏日は日本時間で明日以降の日付を選択してください" },
        { status: 400 }
      );
    }

    if (applicationDeadline < today) {
      return NextResponse.json(
        { error: "応募期限は日本時間で今日以降の日付を選択してください" },
        { status: 400 }
      );
    }

    if (
      requestType === "session"
        ? applicationDeadline > performanceDate
        : applicationDeadline >= performanceDate
    ) {
      return NextResponse.json(
        {
          error:
            requestType === "session"
              ? "セッションの応募期限は開催日当日までに設定してください"
              : "応募期限は演奏日の前日までに設定してください",
        },
        { status: 400 }
      );
    }

    if (
      typeof startTime !== "string" ||
      !isValidTime(startTime) ||
      typeof endTime !== "string" ||
      !isValidTime(endTime)
    ) {
      return NextResponse.json(
        { error: "演奏時間の形式が正しくありません" },
        { status: 400 }
      );
    }

    if (startTime >= endTime) {
      return NextResponse.json(
        { error: "終了時間は開始時間より後にしてください" },
        { status: 400 }
      );
    }

    if (
      requestType !== "rental" && (
        !Array.isArray(targetLevels) ||
        targetLevels.length === 0 ||
        !targetLevels.every(
          (level: unknown): level is TargetLevel =>
            typeof level === "string" &&
            VALID_TARGET_LEVELS.includes(level as TargetLevel)
        )
      )
    ) {
      return NextResponse.json(
        {
          error:
            "募集対象レベルを1つ以上選択してください。選択できるレベルはビギナー・アマチュア・プロです。",
        },
        { status: 400 }
      );
    }

    const normalizedTargetLevels = requestType === "rental"
      ? [...VALID_TARGET_LEVELS]
      : Array.from(new Set<TargetLevel>(targetLevels));

    if (
      reward != null &&
      reward !== "" &&
      Number(reward) > 0 &&
      normalizedTargetLevels.includes("beginner") &&
      !["session", "rental"].includes(requestType)
    ) {
      return NextResponse.json(
        {
          error:
            "謝礼ありの案件ではビギナーを募集対象にできません。アマチュア・プロから選択してください。",
        },
        { status: 400 }
      );
    }

    // 代理操作では対象ユーザーIDを使用します。
    // 通常ログインでは従来どおりLINE IDトークンで本人確認します。
    let userId: string | null = proxy?.targetUserId ?? null;
    let authenticatedLineUserId: string | null = null;

    if (!proxy) {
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

      authenticatedLineUserId = verified.userId;
      const { data: user, error: userError } = await supabase
        .from("users")
        .select("id")
        .eq("line_user_id", verified.userId)
        .eq("account_status", "active")
        .maybeSingle();

      if (userError) {
        logSafeServerError("ユーザー取得エラー:", userError);
        return NextResponse.json(
          { error: "ユーザー情報の取得に失敗しました" },
          { status: 500 }
        );
      }

      userId = user?.id ?? null;
    }

    if (!userId) {
      return NextResponse.json(
        { error: "ユーザー情報が見つかりません" },
        { status: 404 }
      );
    }

    // 対象ユーザーが有効な施設アカウントであることを再確認します。
    const { data: user, error: userError } = await supabase
      .from("users")
      .select("id, user_type, coin_balance")
      .eq("id", userId)
      .eq("account_status", "active")
      .maybeSingle();

    if (userError) {
      logSafeServerError("ユーザー取得エラー:", userError);
      return NextResponse.json(
        { error: "ユーザー情報の取得に失敗しました" },
        { status: 500 }
      );
    }

    if (!user) {
      return NextResponse.json({ error: "有効な施設アカウントが見つかりません" }, { status: 404 });
    }
    if (authenticatedLineUserId === process.env.ADMIN_LINE_USER_ID?.trim()) {
      const role = await getAdminActiveRoleContextForIdentity(request, authenticatedLineUserId!, false);
      if (!role.ok || role.role !== "facility" || role.userId !== user.id) return role.ok ? NextResponse.json({ error: "施設ロールを選択してください" }, { status: 403 }) : role.response;
    } else if (!proxy && user.user_type !== "facility") {
      return NextResponse.json({ error: "有効な施設アカウントが見つかりません" }, { status: 404 });
    }

    const { data: facility, error: facilityError } = await supabase
      .from("facilities")
      .select("id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (facilityError) {
      logSafeServerError("施設取得エラー:", facilityError);
      return NextResponse.json(
        { error: "施設情報の取得に失敗しました" },
        { status: 500 }
      );
    }

    if (!facility) {
      return NextResponse.json(
        { error: "施設プロフィールが見つかりません" },
        { status: 404 }
      );
    }

    const restriction = await enforceUserRestriction(user.id, "partial");
    if (restriction) return restriction;

    // ライブ（フェスを含む）で謝礼を設定する場合、募集登録時点で
    // 完了時に発生する報酬手数料1件分の残高を確認します。仮押さえ・引き落としはしません。
    if (["live", "festival"].includes(requestType) && reward != null && reward !== "" && Number(reward) > 0) {
      const { data: rates, error: ratesError } = await supabase
        .from("coin_rate_settings")
        .select("performance_reward_fee_percent, coin_purchase_yen_per_coin")
        .eq("id", 1)
        .maybeSingle();

      if (ratesError || !rates) {
        console.error("ライブ募集の手数料設定取得に失敗しました", { code: ratesError?.code });
        return NextResponse.json({ error: "手数料設定を確認できません。時間をおいて再度お試しください。" }, { status: 503 });
      }

      const balance = Number(user.coin_balance ?? 0);
      const feePercent = Number(rates.performance_reward_fee_percent);
      const yenPerCoin = Number(rates.coin_purchase_yen_per_coin);
      if (!Number.isFinite(balance) || !Number.isFinite(feePercent) || feePercent < 0 || feePercent > 100 || !Number.isFinite(yenPerCoin) || yenPerCoin <= 0) {
        return NextResponse.json({ error: "コイン残高または手数料設定を確認できません。" }, { status: 409 });
      }

      const feeYen = Math.ceil((Number(reward) * feePercent) / 100);
      const requiredCoins = Math.ceil(feeYen / yenPerCoin);
      if (balance < requiredCoins) {
        return NextResponse.json({
          error: `ライブの謝礼に対する手数料として少なくとも ${requiredCoins} コイン必要です。現在の残高は ${Math.max(0, balance)} コインです。コインを補充してから募集してください。`,
          required_coins: requiredCoins,
          available_coins: Math.max(0, balance),
        }, { status: 400 });
      }
    }

    const { data, error } = await supabase
      .from("performance_requests")
      .insert({
        facility_id: facility.id,
        title: title.trim(),
        description: description || null,
        performance_date: performanceDate,
        application_deadline: applicationDeadline,
        start_time: startTime,
        end_time: endTime,
        area: area || null,
        venue_address: venueAddress || null,
        instruments: requestType === "rental" ? [] : Array.isArray(instruments) ? instruments : [],
        genres: requestType === "rental" ? [] : Array.isArray(genres) ? genres : [],
        reward:
          ["rental", "session"].includes(requestType)
            ? null
            : reward !== "" && reward !== null && reward !== undefined
              ? Number(reward)
              : null,
        request_type: requestType === "festival" ? "live" : requestType,
        max_participants:
          requestType === "rental" ? 1 : requestType !== "performance" ? Number(maxParticipants) : null,
        min_participants:
          ["live", "festival", "session"].includes(requestType) && minParticipants != null && minParticipants !== "" && Number(minParticipants) > 0 ? Number(minParticipants) : null,
        participation_fee:
          ["live", "festival", "session"].includes(requestType) &&
          participationFee !== "" &&
          participationFee != null
            ? Number(participationFee)
            : null,
        rental_fee:
          requestType === "rental" &&
          rentalFee !== "" &&
          rentalFee != null
            ? Number(rentalFee)
            : null,
        target_levels: normalizedTargetLevels,
        status: "open",
      })
      .select()
      .single();

    if (error) {
      logSafeServerError("演奏依頼登録エラー:", error);
      return NextResponse.json(
        { error: "演奏依頼の登録に失敗しました" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    // 登録成功後にお気に入り・条件一致のLINE通知を予約します。通知失敗は募集登録に影響させません。
    await notifyFavoriteAndConditionMatches(supabase, {
      ownerUserId: user.id,
      itemId: data.id,
      itemKind: "performance_request",
      title: data.title,
      area: data.area,
      genres: data.genres,
      instruments: data.instruments,
      requestType: data.request_type,
    });

    // 登録成功後に代理操作ログを記録します。
    // ログ保存に失敗しても、登録済みの募集自体は取り消されません。
    if (proxy) {
      const auditResult = await logProxyOperation(
        proxy,
        request,
        "facility_performance_request_created",
        {
          requestId: data.id,
          facilityId: facility.id,
          requestType: data.request_type,
        }
      );

      if (!auditResult.success) {
        console.error(
          "代理操作ログ保存失敗: 募集は登録済みです",
          { requestId: data.id }
        );

        return NextResponse.json(
          {
            success: true,
            warning:
              "募集は登録されましたが、代理操作ログの保存に失敗しました。重複登録を避けるため、再登録せず管理者に確認してください。",
            request: data,
          },
          { status: 200, headers: { "Cache-Control": "no-store" } }
        );
      }
    }

    return NextResponse.json({
      success: true,
      request: data,
    });
  } catch (error) {
    logSafeServerError("演奏依頼APIエラー:", error);
    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}
