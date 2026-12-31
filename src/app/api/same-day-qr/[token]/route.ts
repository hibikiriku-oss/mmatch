import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
import { notifyLiveEventParticipantThresholds } from "@/lib/live-event-participant-notifications";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const supabase = createLazySupabaseClient(undefined);
const tokenPattern = /^[0-9a-f]{48}$/i;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
}
function hashToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
function tokyoToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
}

async function authenticatePerformer(request: NextRequest) {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  if (!token) return { response: json({ error: "LINEログインが必要です。" }, 401) } as const;
  const verified = await verifyLineIdToken(token);
  if (!verified) return { response: json({ error: "LINE本人確認に失敗しました。再ログインしてください。" }, 401) } as const;
  const { data: user, error } = await supabase.from("users")
    .select("id,user_type,account_status").eq("line_user_id", verified.userId).maybeSingle();
  if (error) throw error;
  if (!user || user.account_status !== "active") return { response: json({ error: "有効な演奏者アカウントが必要です。" }, 403) } as const;

  if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
    const role = await getAdminActiveRoleContextForIdentity(request, verified.userId, false);
    if (!role.ok || role.role !== "performer" || role.userId !== user.id) {
      return { response: role.ok ? json({ error: "演奏者ロールを選択してください。" }, 403) : role.response } as const;
    }
  } else if (user.user_type !== "performer") {
    return { response: json({ error: "有効な演奏者アカウントが必要です。" }, 403) } as const;
  }

  const restriction = await enforceUserRestriction(user.id, "partial");
  if (restriction) return { response: restriction } as const;
  const { data: performer, error: performerError } = await supabase.from("performers")
    .select("id").eq("user_id", user.id).maybeSingle();
  if (performerError) throw performerError;
  if (!performer) return { response: json({ error: "演奏者プロフィールが見つかりません。" }, 404) } as const;
  return { userId: user.id as string, performerId: performer.id as string } as const;
}

async function resolveQr(token: string) {
  if (!tokenPattern.test(token)) return null;
  const tokenHash = hashToken(token);
  const { data: qr, error } = await supabase.from("same_day_qr_tokens")
    .select("case_type,case_id,status").eq("token_hash", tokenHash).eq("status", "active").maybeSingle();
  if (error) throw error;
  if (!qr) return null;
  return { qr, tokenHash };
}

export async function GET(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  try {
    const auth = await authenticatePerformer(request);
    if ("response" in auth) return auth.response;
    const { token } = await context.params;
    const resolved = await resolveQr(token);
    if (!resolved) return json({ error: "このQRは無効か、すでに失効しています。" }, 404);
    const { qr } = resolved;
    const today = tokyoToday();

    if (qr.case_type === "performance_request") {
      const { data: row, error } = await supabase.from("performance_requests")
        .select("id,title,request_type,performance_date,start_time,end_time,area,venue_address,status,deleted_at")
        .eq("id", qr.case_id).maybeSingle();
      if (error) throw error;
      if (!row || row.deleted_at || !["open","matched","closed"].includes(row.status) ||
          !["live","festival","session","rental"].includes(row.request_type) || row.performance_date < today) {
        return json({ error: "この募集は現在参加できません。" }, 410);
      }
      const { data: feeSettings, error: feeError } = await supabase.from("coin_rate_settings")
        .select("application_fee_coins").eq("id", 1).maybeSingle();
      if (feeError) throw feeError;
      const applicantFeeCoins = Number(feeSettings?.application_fee_coins ?? 10);
      let eligibleBands: Array<{ id: string; name: string }> = [];
      const bandAllowed = ["live","festival"].includes(row.request_type);
      if (bandAllowed) {
        const { data: memberships, error: membershipError } = await supabase.from("band_members")
          .select("band_id,bands!inner(id,name,status)")
          .eq("performer_id", auth.performerId).eq("role", "leader").eq("status", "active")
          .eq("bands.status", "active");
        if (membershipError) throw membershipError;
        eligibleBands = (memberships ?? []).map((item: any) => {
          const band = Array.isArray(item.bands) ? item.bands[0] : item.bands;
          return band ? { id: band.id, name: band.name } : null;
        }).filter(Boolean) as Array<{ id: string; name: string }>;
      }
      return json({
        success: true, caseType: qr.case_type, caseId: qr.case_id,
        title: row.title, category: row.request_type,
        details: { date: row.performance_date, startTime: row.start_time, endTime: row.end_time, area: row.area, address: row.venue_address },
        bandAllowed, eligibleBands,
        applicantFee: `応募手数料：${applicantFeeCoins}コイン。バンド参加はリーダーが1回支払います。`,
      });
    }

    if (qr.case_type === "live_event") {
      const { data: row, error } = await supabase.from("live_events")
        .select("id,title,event_date,start_time,end_time,area,venue,status,host_performer_id")
        .eq("id", qr.case_id).maybeSingle();
      if (error) throw error;
      if (!row || !["open","closed"].includes(row.status) || row.event_date < today) {
        return json({ error: "このライブは現在参加できません。" }, 410);
      }
      return json({
        success: true, caseType: qr.case_type, caseId: qr.case_id,
        title: row.title, category: "performer_live_event",
        details: { date: row.event_date, startTime: row.start_time, endTime: row.end_time, area: row.area, venue: row.venue },
        bandAllowed: false, eligibleBands: [],
        applicantFee: "参加者側の応募手数料はかかりません。",
      });
    }

    const { data: row, error } = await supabase.from("lesson_offers")
      .select("id,title,lesson_date,start_time,end_time,area,address,status,lesson_fee")
      .eq("id", qr.case_id).maybeSingle();
    if (error) throw error;
    if (!row || !["open","closed"].includes(row.status) || (row.lesson_date && row.lesson_date < today)) {
      return json({ error: "このレッスンは現在参加できません。" }, 410);
    }
    return json({
      success: true, caseType: qr.case_type, caseId: qr.case_id,
      title: row.title, category: "lesson",
      details: { date: row.lesson_date, startTime: row.start_time, endTime: row.end_time, area: row.area, address: row.address, lessonFee: row.lesson_fee },
      bandAllowed: false, eligibleBands: [],
      applicantFee: "参加者側の応募手数料はかかりません。",
    });
  } catch (error) {
    console.error("同日QR情報取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "QRの参加情報を取得できませんでした。" }, 500);
  }
}

export async function POST(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  try {
    const auth = await authenticatePerformer(request);
    if ("response" in auth) return auth.response;
    const { token } = await context.params;
    const resolved = await resolveQr(token);
    if (!resolved) return json({ error: "このQRは無効か、すでに失効しています。" }, 404);
    const body = await request.json().catch(() => ({}));
    const bandId = body?.bandId == null || body.bandId === "" ? null : String(body.bandId);
    if (bandId && !uuidPattern.test(bandId)) return json({ error: "バンドの指定が正しくありません。" }, 400);

    const { data, error } = await supabase.rpc("join_same_day_qr", {
      p_token_hash: resolved.tokenHash,
      p_user_id: auth.userId,
      p_performer_id: auth.performerId,
      p_band_id: bandId,
    });
    if (error) {
      console.error("同日QR参加RPCエラー:", error.code ?? "UNKNOWN");
      return json({ error: "参加処理を完了できませんでした。" }, 500);
    }
    if (!data?.success) {
      const messages: Record<string, string> = {
        invalid_qr: "このQRは無効か、すでに失効しています。",
        performer_required: "有効な演奏者アカウントが必要です。",
        case_unavailable: "この募集はキャンセル済み、終了済み、または削除されています。",
        already_joined: "この募集にはすでに参加履歴があります。再参加はできません。",
        already_applied: "この募集にはすでに応募・参加履歴があります。",
        band_not_allowed: "この募集ではバンド参加できません。",
        band_leader_required: "参加するバンドのリーダーアカウントで操作してください。",
        host_cannot_join: "主催者本人は参加できません。",
        invalid_fee_setting: "応募手数料の設定を確認できません。",
        join_failed: data?.error || "参加処理に失敗しました。",
      };
      return json({ error: messages[data?.result_code] || "参加できませんでした。" }, 409);
    }

    if (data.case_type === "live_event") {
      try {
        await notifyLiveEventParticipantThresholds(supabase, resolved.qr.case_id);
      } catch (notificationError) {
        console.error("同日QR参加後の参加人数通知エラー:", notificationError instanceof Error ? notificationError.name : "UNKNOWN");
      }
    }
    try {
      await drainLineNotificationOutbox(supabase, 20);
    } catch (notificationError) {
      console.error("同日QR参加後の通知送信エラー:", notificationError instanceof Error ? notificationError.name : "UNKNOWN");
    }
    return json({ success: true, message: "参加が確定しました。", result: data });
  } catch (error) {
    console.error("同日QR参加エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "参加処理を完了できませんでした。" }, 500);
  }
}
