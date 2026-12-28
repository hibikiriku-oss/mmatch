import { isAllowedDescription } from "@/lib/description-validation";
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";

const supabase = createLazySupabaseClient(undefined);
const levels = ["初心者", "アマ", "プロ"];

async function currentPerformer(request: NextRequest) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return { error: "LINEの本人確認情報がありません。再ログインしてください。", status: 401 as const };
  const verified = await verifyLineIdToken(token);
  if (!verified) return { error: "LINEの本人確認に失敗しました。", status: 401 as const };
  const { data: user, error: userError } = await supabase.from("users").select("id,user_type").eq("line_user_id", verified.userId).eq("account_status", "active").eq("user_type", "performer").maybeSingle();
  if (userError) throw userError;
  if (!user) return { error: "有効なアカウントが見つかりません。", status: 403 as const };
  const { data: performer, error } = await supabase.from("performers").select("id").eq("user_id", user.id).maybeSingle();
  if (error) throw error;
  if (!performer) return { error: "演奏者プロフィールが見つかりません。", status: 404 as const };
  return { performerId: performer.id, userId: user.id };
}

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function stringArray(value: unknown): string[] | null {
  if (value == null) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && v.trim().length > 0)) return null;
  return [...new Set(value.map((v: string) => v.trim()))];
}

export async function GET(request: NextRequest) {
  try {
    const auth = await currentPerformer(request);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { data, error } = await supabase.from("lesson_offer_series")
      .select("id,title,created_at,lesson_offer_series_items(id,lesson_date,lesson_offers(id,status,lesson_fee,capacity,start_time,end_time))")
      .eq("performer_id", auth.performerId).order("created_at", { ascending: false });
    if (error) throw error;
    return NextResponse.json({ success: true, series: data || [] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("定期レッスン一覧取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "定期レッスンの取得に失敗しました。" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await currentPerformer(request);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const restriction = await enforceUserRestriction(auth.userId, "partial");
    if (restriction) return restriction;
    const body = await request.json();
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    if (!isAllowedDescription(description)) return NextResponse.json({ error: "募集説明には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });
    const dates = Array.isArray(body.dates) ? body.dates : [];
    const instruments = stringArray(body.instruments);
    const genres = stringArray(body.genres);
    const targetLevels = stringArray(body.targetLevels);
    const fee = Number(body.lessonFee);
    const capacity = Number(body.capacity);
    const startTime = typeof body.startTime === "string" ? body.startTime : "";
    const endTime = typeof body.endTime === "string" ? body.endTime : "";
    const area = typeof body.area === "string" ? body.area.trim() : "";
    const address = typeof body.address === "string" ? body.address.trim() : "";
    if (!title || title.length > 120 || description.length > 3000 || address.length > 500) return NextResponse.json({ error: "タイトル・説明・住所の入力内容を確認してください。" }, { status: 400 });
    if (dates.length < 2 || dates.length > 16 || !dates.every(isDate) || new Set(dates).size !== dates.length) return NextResponse.json({ error: "開催日は重複のない2〜16日分を指定してください。" }, { status: 400 });
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) || startTime >= endTime) return NextResponse.json({ error: "開始・終了時刻を正しく指定してください。" }, { status: 400 });
    if (!Number.isSafeInteger(fee) || fee < 0 || !Number.isInteger(capacity) || capacity < 1 || capacity > 100) return NextResponse.json({ error: "レッスン料または定員が正しくありません。" }, { status: 400 });
    if (instruments === null || genres === null || !targetLevels || targetLevels.length === 0 || targetLevels.some((v) => !levels.includes(v))) return NextResponse.json({ error: "楽器・ジャンル・対象ランクの指定が正しくありません。" }, { status: 400 });
    const { data, error } = await supabase.rpc("create_recurring_lesson_series", {
      p_performer_id: auth.performerId, p_title: title, p_description: description || null,
      p_instruments: instruments, p_genres: genres, p_area: area || null, p_address: address || null,
      p_dates: dates, p_start_time: startTime, p_end_time: endTime, p_lesson_fee: fee,
      p_capacity: capacity, p_target_levels: targetLevels,
    });
    if (error) throw error;
    if (!data?.success) return NextResponse.json({ error: data?.error || "定期レッスンを登録できませんでした。" }, { status: 400 });
    return NextResponse.json({ success: true, seriesId: data.series_id, createdCount: data.created_count });
  } catch (error) {
    console.error("定期レッスン登録エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "定期レッスンの登録に失敗しました。入力内容と残高を確認してください。" }, { status: 500 });
  }
}
