import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { logSafeServerError } from "@/lib/safe-server-log";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
import { enforceUserRestriction } from "@/lib/user-restrictions";

export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient({
  auth: { persistSession: false, autoRefreshToken: false },
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 50;
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate" };

type Params = { params: Promise<{ scopeType: string; scopeId: string }> };

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

async function authenticate(request: NextRequest) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
  if (!token) return { response: fail("LINEの本人確認情報がありません。再ログインしてください。", 401) };
  const verified = await verifyLineIdToken(token);
  if (!verified?.userId) return { response: fail("LINEの本人確認に失敗しました。", 401) };

  const { data: user, error } = await supabase
    .from("users").select("id, user_type, account_status")
    .eq("line_user_id", verified.userId).maybeSingle();
  if (error) throw error;
  if (!user || user.account_status !== "active") return { response: fail("有効なアカウントが必要です。", 403) };
  if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
    const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
    if (!role.ok || role.role !== "performer" || role.userId !== user.id) {
      return { response: role.ok ? fail("演奏者ロールを選択してください。", 403) : role.response };
    }
  } else if (user.user_type !== "performer") {
    return { response: fail("演奏者アカウントが必要です。", 403) };
  }

  const { data: performer, error: performerError } = await supabase
    .from("performers").select("id").eq("user_id", user.id).maybeSingle();
  if (performerError) throw performerError;
  if (!performer) return { response: fail("演奏者プロフィールが見つかりません。", 403) };
  return { user, performer };
}

async function ensureRoom(scopeType: "live_event" | "lesson_offer", scopeId: string) {
  const target = scopeType === "live_event" ? "live_event_id" : "lesson_offer_id";
  const { data: existing, error: readError } = await supabase
    .from("group_chat_rooms").select("id").eq(target, scopeId).maybeSingle();
  if (readError) throw readError;
  if (existing) return existing.id as string;

  const { data: created, error: insertError } = await supabase
    .from("group_chat_rooms").insert({
      scope_type: scopeType,
      live_event_id: scopeType === "live_event" ? scopeId : null,
      lesson_offer_id: scopeType === "lesson_offer" ? scopeId : null,
    }).select("id").single();
  if (!insertError && created) return created.id as string;

  // A concurrent first request may have created the unique room.
  const { data: raced, error: raceError } = await supabase
    .from("group_chat_rooms").select("id").eq(target, scopeId).maybeSingle();
  if (raceError || !raced) throw insertError ?? raceError;
  return raced.id as string;
}

async function saveMembership(
  roomId: string,
  userId: string,
  performerId: string,
  role: "host" | "participant" | "teacher" | "student",
  accessMode: "write" | "read_only" | "revoked",
) {
  const { data: existing, error: existingError } = await supabase
    .from("group_chat_members").select("id, access_mode, member_role")
    .eq("room_id", roomId).eq("user_id", userId).maybeSingle();
  if (existingError) throw existingError;
  if (existing && existing.access_mode === accessMode && existing.member_role === role) {
    return existing;
  }
  const { data, error } = await supabase
    .from("group_chat_members").upsert({
      room_id: roomId, user_id: userId, performer_id: performerId,
      member_role: role, access_mode: accessMode, updated_at: new Date().toISOString(),
    }, { onConflict: "room_id,user_id" })
    .select("id, access_mode, member_role").single();
  if (error) throw error;
  return data;
}

async function resolveMembership(scopeType: "live_event" | "lesson_offer", scopeId: string, userId: string, performerId: string) {
  let roomId: string;
  let role: "host" | "participant" | "teacher" | "student";
  let accessMode: "write" | "read_only" | "revoked" = "revoked";
  let authorized = false;

  if (scopeType === "live_event") {
    const { data: event, error } = await supabase
      .from("live_events").select("id, host_performer_id, status")
      .eq("id", scopeId).maybeSingle();
    if (error) throw error;
    if (!event) return null;
    const isHost = event.host_performer_id === performerId;
    const { data: participation, error: participationError } = await supabase
      .from("live_event_participants").select("status")
      .eq("live_event_id", scopeId).eq("performer_id", performerId).maybeSingle();
    if (participationError) throw participationError;

    role = isHost ? "host" : "participant";
    if (event.status === "cancelled") {
      // The host may always read the room after cancellation. Other users need
      // the DB snapshot created only for those confirmed at event cancellation.
      roomId = await ensureRoom(scopeType, scopeId);
      if (isHost) {
        role = "host";
        const hostMember = await saveMembership(roomId, userId, performerId, "host", "read_only");
        return { roomId, member: hostMember };
      }
      const { data: prior, error: priorError } = await supabase
        .from("group_chat_members").select("access_mode, member_role")
        .eq("room_id", roomId).eq("user_id", userId).maybeSingle();
      if (priorError) throw priorError;
      if (!prior || prior.access_mode !== "read_only") return null;
      authorized = true;
      accessMode = "read_only";
      role = prior.member_role;
      return { roomId, member: prior };
    } else if (event.status === "completed") {
      authorized = isHost || participation?.status === "confirmed";
      accessMode = "read_only";
    } else {
      authorized = isHost || participation?.status === "confirmed";
      accessMode = "write";
    }
  } else {
    const { data: offer, error } = await supabase
      .from("lesson_offers").select("id, performer_id")
      .eq("id", scopeId).maybeSingle();
    if (error) throw error;
    if (!offer) return null;
    const isTeacher = offer.performer_id === performerId;
    const { data: applications, error: applicationsError } = await supabase
      .from("lesson_applications")
      .select("id, applicant_performer_id, status, completed_at, completion_disputed_at")
      .eq("lesson_offer_id", scopeId).eq("status", "matched");
    if (applicationsError) throw applicationsError;

    const ownApplication = (applications ?? []).find(
      (application) => application.applicant_performer_id === performerId
    ) ?? null;

    // A lesson room is a group room, so register every active matched party
    // before returning it. Otherwise the first person to open the chat becomes
    // the only member and the teacher never receives LINE notifications.
    if ((applications ?? []).length > 0) {
      const participantPerformerIds = [...new Set([
        offer.performer_id,
        ...(applications ?? []).map((application) => application.applicant_performer_id),
      ])];
      const { data: participants, error: participantsError } = await supabase
        .from("performers")
        .select("id, user_id")
        .in("id", participantPerformerIds);
      if (participantsError) throw participantsError;

      const participantUserIds = [...new Set((participants ?? []).map((item) => item.user_id))];
      const { data: participantUsers, error: participantUsersError } = await supabase
        .from("users")
        .select("id, account_status")
        .in("id", participantUserIds);
      if (participantUsersError) throw participantUsersError;

      const activeUserIds = new Set(
        (participantUsers ?? []).filter((item) => item.account_status === "active").map((item) => item.id)
      );
      const lessonRoomId = await ensureRoom(scopeType, scopeId);
      const canTeacherPostForRoom = (applications ?? []).some(
        (application) => !application.completed_at || Boolean(application.completion_disputed_at)
      );

      for (const participant of participants ?? []) {
        if (!activeUserIds.has(participant.user_id)) continue;
        const application = (applications ?? []).find(
          (item) => item.applicant_performer_id === participant.id
        );
        const participantRole = participant.id === offer.performer_id ? "teacher" : "student";
        const participantCanPost = participantRole === "teacher"
          ? canTeacherPostForRoom
          : Boolean(application && (!application.completed_at || application.completion_disputed_at));
        await saveMembership(
          lessonRoomId,
          participant.user_id,
          participant.id,
          participantRole,
          participantCanPost ? "write" : "read_only"
        );
      }
    }

    const canTeacherPost = (applications ?? []).some(
      (application) => !application.completed_at || Boolean(application.completion_disputed_at)
    );
    const canStudentPost = Boolean(
      ownApplication && (!ownApplication.completed_at || ownApplication.completion_disputed_at)
    );

    authorized = isTeacher ? (applications ?? []).length > 0 : Boolean(ownApplication);
    role = isTeacher ? "teacher" : "student";
    accessMode = isTeacher
      ? (canTeacherPost ? "write" : "read_only")
      : (canStudentPost ? "write" : "read_only");
  }

  if (!authorized) return null;
  roomId = await ensureRoom(scopeType, scopeId);
  const member = await saveMembership(roomId, userId, performerId, role, accessMode);
  return { roomId, member };
}

export async function GET(request: NextRequest, context: Params) {
  try {
    const auth = await authenticate(request);
    if ("response" in auth) return auth.response;
    const { scopeType, scopeId } = await context.params;
    if (!["live_event", "lesson_offer"].includes(scopeType) || !UUID.test(scopeId)) return fail("チャットの指定が正しくありません。", 400);
    const access = await resolveMembership(scopeType as "live_event" | "lesson_offer", scopeId, auth.user.id, auth.performer.id);
    if (!access) return fail("このグループチャットを利用する権限がありません。", 403);

    const before = request.nextUrl.searchParams.get("before");
    const beforeId = request.nextUrl.searchParams.get("beforeId");
    let query = supabase.from("group_chat_messages")
      .select("id, sender_user_id, message, created_at, edited_at, deleted_at")
      .eq("room_id", access.roomId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PAGE_SIZE + 1);
    if (before || beforeId) {
      const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
      if (!before || !beforeId ||
          !timestampPattern.test(before) ||
          !Number.isFinite(Date.parse(before)) ||
          !UUID.test(beforeId)) {
        return fail("取得条件が正しくありません。", 400);
      }
      // Preserve database timestamp precision and use the ID as a stable
      // tie-breaker so messages sharing the same created_at are not skipped.
      query = query.or(
        `created_at.lt.${before},and(created_at.eq.${before},id.lt.${beforeId})`
      );
    }
    const { data: rows, error } = await query;
    if (error) throw error;
    const page = rows ?? [];
    const hasMore = page.length > PAGE_SIZE;
    const messages = page.slice(0, PAGE_SIZE).reverse();
    const senderIds = [...new Set(messages.map((row) => row.sender_user_id))];
    const { data: senders, error: senderError } = senderIds.length
      ? await supabase.from("users").select("id, display_name").in("id", senderIds)
      : { data: [], error: null };
    if (senderError) throw senderError;
    const senderMap = new Map((senders ?? []).map((sender) => [sender.id, sender.display_name]));
    return NextResponse.json({
      messages: messages.map((row) => ({
        id: row.id, message: row.deleted_at ? "このメッセージは削除されました" : row.message, created_at: row.created_at,
        edited_at: row.edited_at, deleted_at: row.deleted_at,
        sender_name: senderMap.get(row.sender_user_id) || "参加者",
        isMine: row.sender_user_id === auth.user.id,
      })),
      hasMore, canPost: access.member.access_mode === "write",
    }, { headers: NO_STORE });
  } catch (error) {
    logSafeServerError("グループチャット取得APIエラー:", error);
    return fail("チャット情報を取得できませんでした。", 500);
  }
}

export async function POST(request: NextRequest, context: Params) {
  try {
    const auth = await authenticate(request);
    if ("response" in auth) return auth.response;
    const restrictionResponse = await enforceUserRestriction(auth.user.id, "partial");
    if (restrictionResponse) return restrictionResponse;
    const { scopeType, scopeId } = await context.params;
    if (!["live_event", "lesson_offer"].includes(scopeType) || !UUID.test(scopeId)) return fail("チャットの指定が正しくありません。", 400);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail("送信内容が正しくありません。", 400);
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) return fail("メッセージを入力してください。", 400);
    if (message.length > 1000) return fail("メッセージは1000文字以内で入力してください。", 400);

    const access = await resolveMembership(scopeType as "live_event" | "lesson_offer", scopeId, auth.user.id, auth.performer.id);
    if (!access || access.member.access_mode !== "write") return fail("このチャットでは投稿できません。", 403);

    const { data, error } = await supabase.from("group_chat_messages")
      .insert({ room_id: access.roomId, sender_user_id: auth.user.id, message })
      .select("id, sender_user_id, message, created_at, edited_at, deleted_at").single();
    if (error?.code === "P0001") return fail("投稿資格が変更されたため送信できません。画面を更新してください。", 403);
    if (error) throw error;

    // The database trigger enqueues notifications for both live-event and
    // lesson-offer group chats in the same transaction as the message.
    await drainLineNotificationOutbox(supabase, 5, {
      maxBatches: 4,
      maxDurationMs: 20_000,
    });

    return NextResponse.json({
      message: { id: data.id, message: data.message, created_at: data.created_at, edited_at: data.edited_at, deleted_at: data.deleted_at, sender_name: "自分", isMine: true },
    }, { status: 201, headers: NO_STORE });
  } catch (error) {
    logSafeServerError("グループチャット送信APIエラー:", error);
    return fail("メッセージを送信できませんでした。", 500);
  }
}

export async function PATCH(request: NextRequest, context: Params) {
  try {
    const auth = await authenticate(request);
    if ("response" in auth) return auth.response;
    const restriction = await enforceUserRestriction(auth.user.id, "full");
    if (restriction) return restriction;
    const { scopeType, scopeId } = await context.params;
    if (!["live_event", "lesson_offer"].includes(scopeType) || !UUID.test(scopeId)) return fail("チャットの指定が正しくありません。", 400);

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail("変更内容が正しくありません。", 400);
    const messageId = typeof body.messageId === "string" ? body.messageId.trim() : "";
    const action = body.action === "delete" ? "delete" : body.action === "edit" ? "edit" : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!UUID.test(messageId) || !action) return fail("変更対象の指定が正しくありません。", 400);
    if (action === "edit" && (!message || message.length > 1000)) return fail("メッセージは1〜1000文字で入力してください。", 400);

    const access = await resolveMembership(scopeType as "live_event" | "lesson_offer", scopeId, auth.user.id, auth.performer.id);
    if (!access || access.member.access_mode !== "write") return fail("このチャットではメッセージを変更できません。", 403);

    const updates = action === "delete"
      ? { deleted_at: new Date().toISOString() }
      : { message, edited_at: new Date().toISOString() };
    const { data, error } = await supabase.from("group_chat_messages")
      .update(updates)
      .eq("id", messageId)
      .eq("room_id", access.roomId)
      .eq("sender_user_id", auth.user.id)
      .is("deleted_at", null)
      .select("id, message, created_at, edited_at, deleted_at")
      .maybeSingle();
    if (error) throw error;
    if (!data) return fail("自分のメッセージが見つからないか、すでに削除されています。", 404);

    return NextResponse.json({
      message: {
        id: data.id,
        message: data.deleted_at ? "このメッセージは削除されました" : data.message,
        created_at: data.created_at,
        edited_at: data.edited_at,
        deleted_at: data.deleted_at,
        sender_name: "自分",
        isMine: true,
      },
    }, { headers: NO_STORE });
  } catch (error) {
    logSafeServerError("グループチャット変更APIエラー:", error);
    return fail("メッセージを変更できませんでした。", 500);
  }
}
