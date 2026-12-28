import { isAllowedDescription } from "@/lib/description-validation";
import { notifyFavoriteAndConditionMatches } from "@/lib/favorite-notifications";
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { notifyLiveEventParticipantThresholds } from "@/lib/live-event-participant-notifications";
import { enforceUserRestriction } from "@/lib/user-restrictions";

const supabase = createLazySupabaseClient(undefined);
type Context = { params: Promise<{ id: string }> };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

type AuthResult = { performerId: string; userId: string; genres: string[]; instruments: string[]; response?: never } | { performerId?: never; userId?: never; genres?: never; instruments?: never; response: NextResponse };

async function authenticate(request: NextRequest): Promise<AuthResult> {
  const authorization = request.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) return { response: NextResponse.json({ error: "ログインが必要です" }, { status: 401 }) };
  const verified = await verifyLineIdToken(token);
  if (!verified) return { response: NextResponse.json({ error: "LINE本人確認に失敗しました" }, { status: 401 }) };
  const { data: user, error } = await supabase.from("users").select("id,user_type,account_status").eq("line_user_id", verified.userId).maybeSingle();
  if (error) throw error;
  if (!user || user.account_status !== "active") return { response: NextResponse.json({ error: "有効な演奏者アカウントが必要です" }, { status: 403 }) };
  if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
    const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
    if (!role.ok || role.role !== "performer" || role.userId !== user.id) return { response: role.ok ? NextResponse.json({ error: "演奏者ロールを選択してください" }, { status: 403 }) : role.response };
  } else if (user.user_type !== "performer") return { response: NextResponse.json({ error: "有効な演奏者アカウントが必要です" }, { status: 403 }) };
  const { data: performer, error: performerError } = await supabase.from("performers").select("id,user_id,genres,instruments").eq("user_id", user.id).maybeSingle();
  if (performerError) throw performerError;
  if (!performer) return { response: NextResponse.json({ error: "演奏者プロフィールが見つかりません" }, { status: 404 }) };
  return { performerId: performer.id as string, userId: user.id as string, genres: Array.isArray(performer.genres) ? performer.genres : [], instruments: Array.isArray(performer.instruments) ? performer.instruments : [] };
}

export async function GET(request: NextRequest, context: Context) {
  try {
    const auth = await authenticate(request);
    if (auth.response) return auth.response;
    const { id } = await context.params;
    if (!uuidPattern.test(id)) return NextResponse.json({ error: "募集IDが正しくありません" }, { status: 400 });
    const { data, error } = await supabase.from("live_events").select(`id,host_performer_id,title,description,area,venue,event_date,start_time,end_time,spectator_fee_yen_per_person,capacity,min_participants,application_deadline,status,created_at,performers!live_events_host_performer_id_fkey(name,users!inner(display_name,picture_url)),live_event_participants(id,performer_id,status,joined_at,performers(name,users(display_name,picture_url)))`).eq("id", id).maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "募集が見つかりません" }, { status: 404 });
    // Do not return the raw participant relation: it contains internal IDs,
    // performer IDs, and join timestamps that the client does not need.
    const {
      live_event_participants: participantRows,
      performers: hostRelation,
      ...eventFields
    } = data;
    const participants = (participantRows || []).filter((p: any) => p.status === "confirmed");
    const host = Array.isArray(hostRelation) ? hostRelation[0] : hostRelation;
    const isMine = data.host_performer_id === auth.performerId;
    const hasJoined = participants.some((p: any) => p.performer_id === auth.performerId);
    let hasParticipated = isMine || hasJoined;
    if (data.status === "cancelled" && !isMine) {
      hasParticipated = false;
      const { data: room } = await supabase.from("group_chat_rooms").select("id").eq("live_event_id", id).maybeSingle();
      if (room) {
        const { data: member } = await supabase.from("group_chat_members").select("id").eq("room_id", room.id).eq("performer_id", auth.performerId).eq("access_mode", "read_only").maybeSingle();
        hasParticipated = Boolean(member);
      }
    }
    return NextResponse.json({ success: true, event: { ...eventFields, performers: host ? { name: host.name, users: Array.isArray(host.users) ? host.users[0] : host.users } : null,
      participant_count: participants.length, is_mine: isMine,
      has_joined: hasJoined,
      has_participated: hasParticipated,
      participants: participants.map((p: any) => { const performer = Array.isArray(p.performers) ? p.performers[0] : p.performers; const user = performer?.users; return { name: performer?.name || (Array.isArray(user) ? user[0]?.display_name : user?.display_name) || "参加者" }; }) } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("ライブ募集詳細APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "募集の取得に失敗しました" }, { status: 500 });
  }
}

export async function POST(request: NextRequest, context: Context) {
  try {
    const auth = await authenticate(request);
    if (auth.response) return auth.response;
    const { id } = await context.params;
    if (!uuidPattern.test(id)) return NextResponse.json({ error: "募集IDが正しくありません" }, { status: 400 });
    const body = await request.json().catch(() => ({}));
    const action = body.action;
    if (!["join", "cancel_participation", "cancel_event"].includes(action)) return NextResponse.json({ error: "操作内容が正しくありません" }, { status: 400 });
    const fullRestriction = await enforceUserRestriction(auth.userId, "full");
    if (fullRestriction) return fullRestriction;
    if (action === "join") {
      const partialRestriction = await enforceUserRestriction(auth.userId, "partial");
      if (partialRestriction) return partialRestriction;
    }
    const rpc = action === "join" ? "join_live_event" : action === "cancel_participation" ? "cancel_live_event_participation" : "cancel_live_event";
    const rpcArgs = action === "cancel_event" ? { p_event_id: id, p_host_performer_id: auth.performerId } : { p_event_id: id, p_performer_id: auth.performerId };
    const { data, error } = await supabase.rpc(rpc, rpcArgs);
    if (error) throw error;
    const result = Array.isArray(data) ? data[0] : data;
    if (!result?.success) {
      const messages: Record<string, string> = { not_found: "募集が見つかりません", not_open: "この募集は受付を終了しています", deadline_passed: "募集締切を過ぎています", event_passed: "開催日を過ぎています", host_cannot_join: "主催者は参加申込できません", already_joined: "すでに参加確定しています", full: "定員に達しています", not_joined: "参加申込がありません", forbidden: "主催者のみ中止できます", not_cancellable: "この募集は中止できません" };
      const code = result?.result_code || "unknown";
      return NextResponse.json({ error: messages[code] || "操作できませんでした", code }, { status: code === "not_found" ? 404 : code === "forbidden" ? 403 : 409 });
    }
    if (action === "join") {
      await notifyLiveEventParticipantThresholds(supabase, id);
    }
    return NextResponse.json({ success: true, result: result.result_code });
  } catch (error) {
    console.error("ライブ募集操作APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "操作に失敗しました" }, { status: 500 });
  }
}


export async function PUT(request: NextRequest, context: Context) {
  try {
    const auth = await authenticate(request);
    if (auth.response) return auth.response;
    const { id } = await context.params;
    if (!uuidPattern.test(id)) return NextResponse.json({ error: "募集IDが正しくありません" }, { status: 400 });
    const restriction = await enforceUserRestriction(auth.userId, "partial");
    if (restriction) return restriction;

    const body = await request.json().catch(() => ({}));
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : null;
    if (!isAllowedDescription(description)) return NextResponse.json({ error: "募集説明には日本語・英数字・空白・句読点（、。）のみ使用できます。記号や絵文字は使用できません。" }, { status: 400 });
    const area = typeof body.area === "string" ? body.area.trim() : "";
    const venue = typeof body.venue === "string" ? body.venue.trim() : null;
    const capacity = Number(body.capacity);
    const minParticipants = Number(body.min_participants);
    const spectatorFeeYenPerPerson = Number(body.spectator_fee_yen_per_person);

    if (!title) return NextResponse.json({ error: "募集タイトルを入力してください。", field: "title" }, { status: 400 });
    if (title.length > 100) return NextResponse.json({ error: "募集タイトルは100文字以内で入力してください。", field: "title" }, { status: 400 });
    if (!area) return NextResponse.json({ error: "開催エリアを入力してください。", field: "area" }, { status: 400 });
    if (area.length > 100) return NextResponse.json({ error: "開催エリアは100文字以内で入力してください。", field: "area" }, { status: 400 });
    if (description && description.length > 3000) return NextResponse.json({ error: "内容は3,000文字以内で入力してください。", field: "description" }, { status: 400 });
    if (venue && venue.length > 200) return NextResponse.json({ error: "会場名は200文字以内で入力してください。", field: "venue" }, { status: 400 });
    if (!isDate(body.event_date)) return NextResponse.json({ error: "開催日を正しい日付で入力してください。", field: "event_date" }, { status: 400 });
    if (!isTime(body.start_time)) return NextResponse.json({ error: "開始時刻を入力してください。", field: "start_time" }, { status: 400 });
    if (!isTime(body.end_time)) return NextResponse.json({ error: "終了時刻を入力してください。", field: "end_time" }, { status: 400 });
    if (!Number.isInteger(spectatorFeeYenPerPerson) || spectatorFeeYenPerPerson < 0 || spectatorFeeYenPerPerson > 1000000) return NextResponse.json({ error: "観客料金は0〜1,000,000円の整数で入力してください。", field: "spectator_fee_yen_per_person" }, { status: 400 });
    if (!Number.isInteger(minParticipants) || minParticipants < 1 || minParticipants > 500) return NextResponse.json({ error: "最低参加人数は1〜500人で入力してください。", field: "min_participants" }, { status: 400 });
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) return NextResponse.json({ error: "観客定員は1〜500人で入力してください。", field: "capacity" }, { status: 400 });
    if (minParticipants > capacity) return NextResponse.json({ error: "最低参加人数は観客定員以下にしてください。", field: "min_participants" }, { status: 400 });
    if (typeof body.application_deadline !== "string" || !Number.isFinite(Date.parse(body.application_deadline))) return NextResponse.json({ error: "募集締切を正しい日時で入力してください。", field: "application_deadline" }, { status: 400 });

    const deadline = new Date(body.application_deadline);
    const eventStart = new Date(`${body.event_date}T${body.start_time}:00+09:00`);
    if (eventStart.getTime() <= Date.now()) return NextResponse.json({ error: "開催日は未来の日付と時刻を指定してください。", field: "event_date" }, { status: 400 });
    if (deadline.getTime() <= Date.now()) return NextResponse.json({ error: "募集締切は現在より後の日時を指定してください。", field: "application_deadline" }, { status: 400 });
    if (deadline.getTime() >= eventStart.getTime()) return NextResponse.json({ error: "募集締切は開催開始時刻より前に設定してください。", field: "application_deadline" }, { status: 400 });
    if (body.end_time <= body.start_time) return NextResponse.json({ error: "終了時刻は開始時刻より後に設定してください。", field: "end_time" }, { status: 400 });

    const { data, error } = await supabase
      .from("live_events")
      .update({
        title,
        description,
        area,
        venue,
        event_date: body.event_date,
        start_time: body.start_time,
        end_time: body.end_time,
        spectator_fee_yen_per_person: spectatorFeeYenPerPerson,
        capacity,
        min_participants: minParticipants,
        application_deadline: deadline.toISOString(),
      })
      .eq("id", id)
      .eq("host_performer_id", auth.performerId)
      .in("status", ["open", "closed"])
      .select("id")
      .maybeSingle();

    if (error) throw error;
    if (!data) return NextResponse.json({ error: "編集できる主催ライブが見つかりません。中止済みのライブは編集できません。" }, { status: 404 });
    await notifyFavoriteAndConditionMatches(supabase, {
      ownerUserId: auth.userId,
      itemId: data.id,
      itemKind: "live_event",
      title,
      area,
      genres: auth.genres,
      instruments: auth.instruments,
    });
    return NextResponse.json({ success: true, id: data.id });
  } catch (error) {
    console.error("ライブ募集更新APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "ライブ募集を更新できませんでした" }, { status: 500 });
  }
}
