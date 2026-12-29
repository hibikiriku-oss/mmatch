import { isAllowedDescription } from "@/lib/description-validation";
import { notifyFavoriteAndConditionMatches } from "@/lib/favorite-notifications";
import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";

const supabase = createLazySupabaseClient(undefined);

const VALID_TARGET_LEVELS = ["初心者", "アマ", "プロ"];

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

function normalizeStringArray(value: unknown): string[] | null {
  if (value == null) return [];

  if (
    !Array.isArray(value) ||
    !value.every(
      (item) => typeof item === "string" && item.trim().length > 0
    )
  ) {
    return null;
  }

  return Array.from(new Set(value.map((item: string) => item.trim())));
}

function normalizeTargetLevels(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }

  if (
    !value.every(
      (item) =>
        typeof item === "string" &&
        VALID_TARGET_LEVELS.includes(item)
    )
  ) {
    return null;
  }

  return Array.from(new Set(value));
}

async function getCurrentPerformer(lineUserId: string) {
  const { data: user, error: userError } = await supabase
    .from("users")
    .select("id")
    .eq("line_user_id", lineUserId)
    .eq("account_status", "active")
    .maybeSingle();

  if (userError) {
    throw new Error(`ユーザー取得エラー: ${userError.message}`);
  }

  if (!user) return null;

  const { data: performer, error: performerError } = await supabase
    .from("performers")
    .select(
      "id, user_id, name, area, areas, instruments, genres, bio, status_level"
    )
    .eq("user_id", user.id)
    .maybeSingle();

  if (performerError) {
    throw new Error(
      `演奏者プロフィール取得エラー: ${performerError.message}`
    );
  }

  return performer;
}

// レッスン募集一覧。自分の募集も含めて返します。
export async function GET(request: NextRequest) {
  try {
    let currentPerformerId: string | null = null;

const authorization = request.headers.get("authorization");
const idToken = authorization?.startsWith("Bearer ")
  ? authorization.slice("Bearer ".length)
  : "";

if (!idToken) {
  return NextResponse.json(
    {
      error: "ログインが必要です。再ログインしてください。",
    },
    { status: 401 }
  );
}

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

  const performer = await getCurrentPerformer(verified.userId);
  currentPerformerId = performer?.id ?? null;
}

    const { searchParams } = new URL(request.url);
    const keyword = (searchParams.get("keyword") || "").trim();
    const instrument = (searchParams.get("instrument") || "").trim();
    const genre = (searchParams.get("genre") || "").trim();
    const ownScope = searchParams.get("scope") === "mine";
    if (ownScope && !currentPerformerId) return NextResponse.json({ error: "演奏者プロフィールが見つかりません" }, { status: 403 });

    const myApplicationMap = new Map<string, { id: string; status: string }>();
    let appliedOfferIds: string[] = [];
    if (currentPerformerId) {
      const { data: myApplications, error: myApplicationsError } = await supabase
        .from("lesson_applications")
        .select("id, lesson_offer_id, status")
        .eq("applicant_performer_id", currentPerformerId);
      if (myApplicationsError) throw myApplicationsError;
      for (const application of myApplications ?? []) {
        myApplicationMap.set(application.lesson_offer_id, { id: application.id, status: application.status });
        appliedOfferIds.push(application.lesson_offer_id);
      }
      appliedOfferIds = [...new Set(appliedOfferIds)];
    }

    let query = supabase
      .from("lesson_offers")
      .select(`
        id,
        performer_id,
        title,
        description,
        instruments,
        genres,
        area,
        address,
        lesson_date,
        start_time,
        end_time,
        lesson_fee,
        capacity,
        target_levels,
        status,
        created_at,
        performers!inner (
          id,
          user_id,
          name,
          area,
          areas,
          instruments,
          genres,
          bio,
          status_level,
          users!inner (
            display_name,
            picture_url
          )
        )
      `)
      .eq("performers.users.account_status", "active")
      .order("created_at", { ascending: false });
    if (ownScope) {
      query = query.eq("performer_id", currentPerformerId!);
    } else if (appliedOfferIds.length > 0) {
      query = query.or(`status.eq.open,id.in.(${appliedOfferIds.join(",")})`);
    } else {
      query = query.eq("status", "open");
    }

    if (instrument) {
      query = query.contains("instruments", [instrument]);
    }

    if (genre) {
      query = query.contains("genres", [genre]);
    }

    const { data, error } = await query;

    if (error) {
      logSafeServerError("レッスン募集一覧取得エラー:", error);

      return NextResponse.json(
        { error: "レッスン募集の取得に失敗しました" },
        { status: 500 }
      );
    }

    const keywordGroups = keyword
      .split(/[,、]/)
      .map((group) => group.trim().split(/[ 	　]+/).filter(Boolean))
      .filter((group) => group.length > 0);
    const matchedOffers = (data || []).filter((offer: any) => {
      const searchable = [offer.title, offer.description, offer.area, offer.address]
        .filter((value) => typeof value === "string")
        .join(" ")
        .toLocaleLowerCase();
      return keywordGroups.length === 0 || keywordGroups.some((group) =>
        group.every((token) => searchable.includes(token.toLocaleLowerCase()))
      );
    });
    const offers = matchedOffers.map((offer: any) => ({
      ...offer,
      performers: offer.performers
        ? {
            ...offer.performers,
            users: offer.performers.users
              ? {
                  display_name: offer.performers.users.display_name,
                  picture_url: offer.performers.users.picture_url,
                }
              : null,
          }
        : null,
      is_mine: Boolean(
        currentPerformerId &&
          offer.performer_id === currentPerformerId
      ),
      my_application_id: myApplicationMap.get(offer.id)?.id ?? null,
      my_application_status: myApplicationMap.get(offer.id)?.status ?? null,
    }));

    return NextResponse.json(
      {
        success: true,
        offers,
        total: offers.length,
      },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (error) {
    logSafeServerError("レッスン募集一覧APIエラー:", error);

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}

// レッスン募集登録。対象ランクを保存し、定員分の必要残高を確認します（仮押さえなし）。
export async function POST(request: NextRequest) {
  try {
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

const performer = await getCurrentPerformer(verified.userId);

    if (!performer) {
      return NextResponse.json(
        {
          error:
            "演奏者プロフィールが見つかりません。先に演奏者登録をしてください。",
        },
        { status: 404 }
      );
    }

    const restriction = await enforceUserRestriction(performer.user_id, "partial");
    if (restriction) return restriction;

    const body = await request.json();

    const title =
      typeof body.title === "string" ? body.title.trim() : "";

    const description =
      typeof body.description === "string"
        ? body.description.trim()
        : "";
    if (!isAllowedDescription(description)) return NextResponse.json({ error: "募集説明には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });

    const area =
      typeof body.area === "string" ? body.area.trim() : "";

    const address =
      typeof body.address === "string" ? body.address.trim() : "";

    if (address.length > 500) {
      return NextResponse.json(
        { error: "住所は500文字以内で入力してください" },
        { status: 400 }
      );
    }

    const instruments = normalizeStringArray(body.instruments);
    const genres = normalizeStringArray(body.genres);
    const targetLevels = normalizeTargetLevels(body.targetLevels);

    const lessonDate =
      body.lessonDate === "" || body.lessonDate == null
        ? null
        : body.lessonDate;

    const startTime =
      body.startTime === "" || body.startTime == null
        ? null
        : body.startTime;

    const endTime =
      body.endTime === "" || body.endTime == null
        ? null
        : body.endTime;

    const lessonFee =
      body.lessonFee === "" || body.lessonFee == null
        ? 0
        : Number(body.lessonFee);

    const capacity =
      body.capacity === "" || body.capacity == null
        ? 5
        : Number(body.capacity);

    if (!title) {
      return NextResponse.json(
        { error: "レッスンタイトルを入力してください" },
        { status: 400 }
      );
    }

    if (title.length > 120) {
      return NextResponse.json(
        { error: "タイトルは120文字以内で入力してください" },
        { status: 400 }
      );
    }

    if (instruments === null || genres === null) {
      return NextResponse.json(
        { error: "楽器・ジャンルの指定が正しくありません" },
        { status: 400 }
      );
    }

    if (targetLevels === null) {
      return NextResponse.json(
        {
          error:
            "対象ランクを1つ以上選択してください（ビギナー・アマ・プロ）",
        },
        { status: 400 }
      );
    }

    if (!Number.isSafeInteger(lessonFee) || lessonFee < 0) {
      return NextResponse.json(
        { error: "レッスン料は0円以上の整数で入力してください" },
        { status: 400 }
      );
    }

    if (
      !Number.isInteger(capacity) ||
      capacity < 1 ||
      capacity > 100
    ) {
      return NextResponse.json(
        { error: "定員は1〜100人で入力してください" },
        { status: 400 }
      );
    }

    const hasAnyDateTime =
      lessonDate !== null ||
      startTime !== null ||
      endTime !== null;

    if (hasAnyDateTime) {
      if (
        typeof lessonDate !== "string" ||
        !isValidDate(lessonDate) ||
        typeof startTime !== "string" ||
        !isValidTime(startTime) ||
        typeof endTime !== "string" ||
        !isValidTime(endTime)
      ) {
        return NextResponse.json(
          {
            error:
              "日時を設定する場合は、日付・開始時間・終了時間をすべて正しく入力してください",
          },
          { status: 400 }
        );
      }

      if (startTime >= endTime) {
        return NextResponse.json(
          { error: "終了時間は開始時間より後にしてください" },
          { status: 400 }
        );
      }
    }

    // 募集登録時にも、設定されたレッスン料金に対する成立手数料を
    // 1件分支払える残高があることを確認します。予約・事前引き落としは行いません。
    if (lessonFee > 0) {
      const [{ data: account, error: accountError }, { data: rates, error: ratesError }] = await Promise.all([
        supabase.from("users").select("coin_balance, account_status").eq("id", performer.user_id).maybeSingle(),
        supabase.from("coin_rate_settings").select("lesson_match_fee_percent, coin_purchase_yen_per_coin").eq("id", 1).maybeSingle(),
      ]);

      if (accountError || ratesError || !account || !rates) {
        console.error("レッスン募集の残高確認に失敗しました", {
          accountCode: accountError?.code,
          ratesCode: ratesError?.code,
        });
        return NextResponse.json({ error: "コイン残高を確認できません。時間をおいて再度お試しください。" }, { status: 503 });
      }

      const balance = Number(account.coin_balance ?? 0);
      const feePercent = Number(rates.lesson_match_fee_percent);
      const yenPerCoin = Number(rates.coin_purchase_yen_per_coin);
      if (account.account_status !== "active" || !Number.isFinite(balance) || !Number.isFinite(feePercent) || feePercent < 0 || feePercent > 100 || !Number.isFinite(yenPerCoin) || yenPerCoin <= 0) {
        return NextResponse.json({ error: "アカウントまたは手数料設定を確認できません。" }, { status: 409 });
      }

      const feeYen = Math.ceil((lessonFee * feePercent) / 100);
      const requiredCoins = Math.ceil(feeYen / yenPerCoin);
      if (balance < requiredCoins) {
        return NextResponse.json({
          success: false,
          error: `レッスン成立手数料として少なくとも ${requiredCoins} コイン必要です。現在の残高は ${Math.max(0, balance)} コインです。コインを補充してから募集してください。`,
          required_coins: requiredCoins,
          available_coins: Math.max(0, balance),
        }, { status: 400 });
      }
    }

    // 対象ランク・住所を保存します。コインの予約・事前引き落としは行いません。
    const { data: result, error } = await supabase.rpc(
      "create_lesson_offer_with_levels_and_address",
      {
        p_performer_id: performer.id,
        p_title: title,
        p_description: description || null,
        p_instruments: instruments,
        p_genres: genres,
        p_area: area || null,
        p_lesson_date: lessonDate,
        p_start_time: startTime,
        p_end_time: endTime,
        p_lesson_fee: lessonFee,
        p_capacity: capacity,
        p_target_levels: targetLevels,
        p_address: address || null,
      }
    );

    if (error) {
      logSafeServerError("レッスン募集登録RPCエラー:", error);

      return NextResponse.json(
        {
          error:
            "レッスン募集の登録に失敗しました。時間をおいて再度お試しください。",
        },
        { status: 500 }
      );
    }

    if (!result || result.success !== true) {
      const errorMessage =
        typeof result?.error === "string"
          ? result.error
          : "レッスン募集を登録できませんでした";

      return NextResponse.json(
        {
          success: false,
          error: errorMessage,
          required_coins: result?.required_coins,
          available_coins: result?.available_coins,
        },
        { status: 400 }
      );
    }

    // 登録は確定済み。詳細の再取得に失敗しても通知処理は実行します。
    await notifyFavoriteAndConditionMatches(supabase, {
      ownerUserId: performer.user_id,
      itemId: result.offer_id,
      itemKind: "lesson_offer",
      title,
      area,
      genres,
      instruments,
    });

    // 登録された募集の詳細を取得して返す
    const { data: offer, error: offerError } = await supabase
      .from("lesson_offers")
      .select(`
        id,
        performer_id,
        title,
        description,
        instruments,
        genres,
        area,
        address,
        lesson_date,
        start_time,
        end_time,
        lesson_fee,
        capacity,
        target_levels,
        status,
        created_at
      `)
      .eq("id", result.offer_id)
      .single();

    if (offerError || !offer) {
      logSafeServerError("登録済みレッスン募集の再取得エラー:", offerError);

      // 登録自体は成功しているため、RPC結果から最低限の情報を返します。
      return NextResponse.json({
        success: true,
        offer: {
          id: result.offer_id,
          area: area || null,
          address: address || null,
          target_levels: targetLevels,
          required_coins: result.required_coins,
        },
        required_coins: result.required_coins,
        message: result.message,
      });
    }

    return NextResponse.json({
      success: true,
      offer,
      required_coins: result.required_coins,
      message: result.message,
    });
  } catch (error) {
    logSafeServerError("レッスン募集登録APIエラー:", error);

    return NextResponse.json(
      { error: "サーバーエラーが発生しました" },
      { status: 500 }
    );
  }
}