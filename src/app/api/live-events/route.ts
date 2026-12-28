import { isAllowedDescription } from "@/lib/description-validation";
import { notifyFavoriteAndConditionMatches } from "@/lib/favorite-notifications";
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";

const supabase = createLazySupabaseClient(undefined);

type AuthResult = { performerId: string; userId: string; genres: string[]; instruments: string[]; response?: never } | { performerId?: never; userId?: never; genres?: never; instruments?: never; response: NextResponse };

async function authenticate(request: NextRequest): Promise<AuthResult> {
  const authorization = request.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) return { response: NextResponse.json({ error: "ログインが必要です" }, { status: 401 }) };
  const verified = await verifyLineIdToken(token);
  if (!verified) return { response: NextResponse.json({ error: "LINE本人確認に失敗しました" }, { status: 401 }) };
  const { data: user, error } = await supabase.from("users").select("id,user_type,account_status").eq("line_user_id", verified.userId).maybeSingle();
  if (error) throw error;
  if (!user || user.account_status !== "active") {
    return { response: NextResponse.json({ error: "有効な演奏者アカウントが必要です" }, { status: 403 }) };
  }
  if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
    const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
    if (!role.ok || role.role !== "performer" || role.userId !== user.id) return { response: role.ok ? NextResponse.json({ error: "演奏者ロールを選択してください" }, { status: 403 }) : role.response };
  } else if (user.user_type !== "performer") {
    return { response: NextResponse.json({ error: "有効な演奏者アカウントが必要です" }, { status: 403 }) };
  }
  const { data: performer, error: performerError } = await supabase.from("performers").select("id,user_id,genres,instruments").eq("user_id", user.id).maybeSingle();
  if (performerError) throw performerError;
  if (!performer) return { response: NextResponse.json({ error: "演奏者プロフィールが見つかりません" }, { status: 404 }) };
  return { performerId: performer.id as string, userId: user.id as string, genres: Array.isArray(performer.genres) ? performer.genres : [], instruments: Array.isArray(performer.instruments) ? performer.instruments : [] };
}

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function isTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticate(request);
    if (auth.response) return auth.response;
    const status = new URL(request.url).searchParams.get("status");
    const scope = new URL(request.url).searchParams.get("scope");
    let query = supabase.from("live_events").select(`id,host_performer_id,title,description,area,venue,event_date,start_time,end_time,spectator_fee_yen_per_person,capacity,min_participants,application_deadline,status,created_at,performers!live_events_host_performer_id_fkey(name,users!inner(display_name,picture_url)),live_event_participants(id,performer_id,status)`)
      .order("event_date", { ascending: true }).order("start_time", { ascending: true }).limit(200);
    if (status === "mine") query = query.eq("host_performer_id", auth.performerId);
    else if (scope !== "personal") query = query.in("status", ["open", "closed"]);
    const { data, error } = await query;
    if (error) throw error;
    const events = (data || []).map((event: any) => {
      const participants = Array.isArray(event.live_event_participants) ? event.live_event_participants : [];
      const host = Array.isArray(event.performers) ? event.performers[0] : event.performers;
      const effectiveStatus = event.status === "open" && Date.parse(event.application_deadline) <= Date.now() ? "closed" : event.status;
      return { ...event, status: effectiveStatus, performers: host ? { name: host.name, users: Array.isArray(host.users) ? host.users[0] : host.users } : null,
        participant_count: participants.filter((p: any) => p.status === "confirmed").length,
        is_mine: event.host_performer_id === auth.performerId,
        has_joined: participants.some((p: any) => p.performer_id === auth.performerId && p.status === "confirmed"),
        has_participated: participants.some((p: any) => p.performer_id === auth.performerId),
        participation_status: participants.find((p: any) => p.performer_id === auth.performerId)?.status || null,
        live_event_participants: undefined };
    }).filter((event: any) => scope !== "personal" || event.is_mine || event.has_participated);
    return NextResponse.json({ success: true, events }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("ライブ募集一覧APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "ライブ募集の取得に失敗しました" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authenticate(request);
    if (auth.response) return auth.response;
    const restriction = await enforceUserRestriction(auth.userId, "partial");
    if (restriction) return restriction;
    const body = await request.json();
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : null;
    if (!isAllowedDescription(description)) return NextResponse.json({ error: "募集説明には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });
    const area = typeof body.area === "string" ? body.area.trim() : "";
    const venue = typeof body.venue === "string" ? body.venue.trim() : null;
    const capacity = Number(body.capacity);
    const minParticipants = Number(body.min_participants);
    const spectatorFeeYenPerPerson = Number(body.spectator_fee_yen_per_person);
    if (!title || title.length > 100 || !area || area.length > 100 || (description && description.length > 3000) || (venue && venue.length > 200) || !isDate(body.event_date) || !isTime(body.start_time) || !isTime(body.end_time) || !Number.isInteger(spectatorFeeYenPerPerson) || spectatorFeeYenPerPerson < 0 || spectatorFeeYenPerPerson > 1000000 || !Number.isInteger(capacity) || capacity < 1 || capacity > 500 || !Number.isInteger(minParticipants) || minParticipants < 1 || minParticipants > capacity || typeof body.application_deadline !== "string" || !Number.isFinite(Date.parse(body.application_deadline))) {
      return NextResponse.json({ error: "入力内容を確認してください" }, { status: 400 });
    }
    const deadline = new Date(body.application_deadline);
    const eventStart = new Date(`${body.event_date}T${body.start_time}:00+09:00`);
    if (eventStart.getTime() <= Date.now() || deadline.getTime() <= Date.now() || deadline.getTime() >= eventStart.getTime()) {
      return NextResponse.json({ error: "開催日時は未来に設定し、募集締切は開催開始時刻より前に設定してください" }, { status: 400 });
    }
    if (body.end_time <= body.start_time) {
      return NextResponse.json({ error: "終了時刻は開始時刻より後に設定してください" }, { status: 400 });
    }
    const { data, error } = await supabase.from("live_events").insert({ host_performer_id: auth.performerId, title, description, area, venue, event_date: body.event_date, start_time: body.start_time, end_time: body.end_time, spectator_fee_yen_per_person: spectatorFeeYenPerPerson, capacity, min_participants: minParticipants, application_deadline: deadline.toISOString() }).select("id").single();
    if (error) throw error;
    await notifyFavoriteAndConditionMatches(supabase, {
      ownerUserId: auth.userId,
      itemId: data.id,
      itemKind: "live_event",
      title,
      area,
      genres: auth.genres,
      instruments: auth.instruments,
    });
    return NextResponse.json({ success: true, id: data.id }, { status: 201 });
  } catch (error) {
    console.error("ライブ募集登録APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "ライブ募集を登録できませんでした" }, { status: 500 });
  }
}
