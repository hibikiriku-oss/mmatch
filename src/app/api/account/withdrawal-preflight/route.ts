import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import { PROXY_SESSION_COOKIE, getProxyOperationContext, logProxyOperation, proxyUnauthorizedResponse } from "@/lib/proxy-operation";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";

export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient(undefined);
const json = (body: unknown, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache" },
});

type Item = { id: string; title: string; description: string; href: string; category: string };

export async function GET(request: NextRequest) {
  try {
    const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
    const proxy = await getProxyOperationContext(request);
    if (hasProxyCookie && !proxy) return proxyUnauthorizedResponse();

    let userId: string;
    let role: "performer" | "facility";
    if (proxy) {
      role = proxy.targetRole;
      if (role !== "performer" && role !== "facility") return json({ error: "対象アカウントを確認できません" }, 403);
      userId = proxy.targetUserId;
    } else {
      const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
      if (!token) return json({ error: "LINEの本人確認情報がありません。再ログインしてください。" }, 401);
      const verified = await verifyLineIdToken(token);
      if (!verified?.userId) return json({ error: "LINEの本人確認に失敗しました。再ログインしてください。" }, 401);
      if (verified.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
        const activeRole = await getAdminActiveRoleContextForIdentity(request, verified.userId, true);
        if (!activeRole.ok) return activeRole.response;
        role = activeRole.role;
        userId = activeRole.userId;
      } else {
        const { data: user, error } = await supabase.from("users").select("id,user_type").eq("line_user_id", verified.userId).eq("account_status", "active").maybeSingle();
        if (error) throw error;
        if (!user) return json({ error: "有効なアカウントが見つかりません" }, 404);
        role = user.user_type === "facility" ? "facility" : "performer";
        userId = user.id;
      }
    }

    const blockers: Item[] = [];
    if (role === "performer") {
      const { data: performer, error: performerError } = await supabase.from("performers").select("id").eq("user_id", userId).maybeSingle();
      if (performerError) throw performerError;
      if (!performer) return json({ error: "演奏者プロフィールが見つかりません" }, 404);
      const performerId = performer.id;

      const { data: ownMatches, error: matchesError } = await supabase.from("matches")
        .select("id,request_id,performance_status,completed_at,performance_requests!inner(id,title)")
        .eq("performer_id", performerId).eq("status", "active").is("completed_at", null);
      if (matchesError) throw matchesError;
      for (const m of ownMatches ?? []) {
        const req = Array.isArray(m.performance_requests) ? m.performance_requests[0] : m.performance_requests;
        if (m.performance_status !== "completed" && m.performance_status !== "cancelled") blockers.push({ id: m.id, title: req?.title || "演奏案件", description: "成立済みのマッチングを終了してください", href: "/performer/matches/" + m.id, category: "マッチング" });
      }

      const { data: participantMatches, error: participantMatchError } = await supabase.from("matches")
        .select("id,request_id,performance_status,completed_at,performance_requests!inner(id,title)")
        .contains("participant_performer_ids", [performerId]).eq("status", "active").is("completed_at", null);
      if (participantMatchError) throw participantMatchError;
      for (const m of participantMatches ?? []) {
        const req = Array.isArray(m.performance_requests) ? m.performance_requests[0] : m.performance_requests;
        if (m.performance_status !== "completed" && m.performance_status !== "cancelled" && !blockers.some(x => x.id === m.id)) blockers.push({ id: m.id, title: req?.title || "参加中の案件", description: "参加者として成立しているマッチングを終了してください", href: "/performer/matches/" + m.id, category: "マッチング" });
      }

      const { data: memberships, error: membershipError } = await supabase.from("band_members").select("band_id").eq("performer_id", performerId).eq("status", "active");
      if (membershipError) throw membershipError;
      const bandIds = (memberships ?? []).map((x: any) => x.band_id);
      if (bandIds.length) {
        const { data: bandMatches, error } = await supabase.from("matches").select("id,request_id,performance_status,completed_at,performance_requests!inner(id,title)").in("band_id", bandIds).eq("status", "active").is("completed_at", null);
        if (error) throw error;
        for (const m of bandMatches ?? []) {
          const req = Array.isArray(m.performance_requests) ? m.performance_requests[0] : m.performance_requests;
          if (m.performance_status !== "completed" && m.performance_status !== "cancelled" && !blockers.some(x => x.id === m.id)) blockers.push({ id: m.id, title: req?.title || "バンド案件", description: "バンドの成立済みマッチングを終了してください", href: "/performer/matches/" + m.id, category: "バンドマッチング" });
        }
      }

      const { data: apps, error: appsError } = await supabase.from("applications").select("id,request_id,status,source,performance_requests(title)").eq("performer_id", performerId).eq("status", "pending");
      if (appsError) throw appsError;
      for (const a of apps ?? []) blockers.push({ id: a.id, title: (a as any).performance_requests?.title || "演奏応募", description: a.source === "facility_invite" ? "未回答の直接依頼に回答してください" : "応募を取り下げてください", href: a.source === "facility_invite" ? "/performer/invitations" : "/performer/matches", category: a.source === "facility_invite" ? "直接依頼" : "応募" });

      const { data: pendingAttempts, error: attemptsError } = await supabase.from("application_attempts").select("application_id,performer_id,band_id,status").eq("status", "pending").or("performer_id.eq." + performerId + (bandIds.length ? ",band_id.in.(" + bandIds.join(",") + ")" : ""));
      if (attemptsError) throw attemptsError;
      for (const attempt of pendingAttempts ?? []) {
        if (!blockers.some(x => x.id === attempt.application_id)) blockers.push({ id: attempt.application_id || performerId, title: "応募手続き", description: "未完了の応募手続きがあります。応募一覧を確認してください", href: "/performer/matches", category: "応募" });
      }

      const { data: bandApps, error: bandAppsError } = bandIds.length
        ? await supabase.from("applications").select("id,request_id,source,performance_requests(title)").in("band_id", bandIds).eq("status", "pending")
        : { data: [], error: null };
      if (bandAppsError) throw bandAppsError;
      for (const a of bandApps ?? []) {
        const req = Array.isArray(a.performance_requests) ? a.performance_requests[0] : a.performance_requests;
        if (!blockers.some(x => x.id === a.id)) blockers.push({ id: a.id, title: req?.title || "バンド応募", description: "バンドの未処理応募を取り下げてください", href: "/performer/matches", category: "バンド応募" });
      }

      const { data: lessons, error: lessonError } = await supabase.from("lesson_applications").select("id,status,lesson_offer_id,lesson_offers(title)").eq("applicant_performer_id", performerId).in("status", ["pending", "matched"]);
      if (lessonError) throw lessonError;
      for (const l of lessons ?? []) blockers.push({ id: l.id, title: (l as any).lesson_offers?.title || "レッスン", description: l.status === "matched" ? "成立済みレッスンを完了してください" : "レッスン応募を取り下げてください", href: "/performer/lesson/" + l.lesson_offer_id, category: "レッスン" });

      const { data: teachingOffers, error: teachingOfferError } = await supabase.from("lesson_offers").select("id,title").eq("performer_id", performerId);
      if (teachingOfferError) throw teachingOfferError;
      const teachingOfferIds = (teachingOffers ?? []).map((x: any) => x.id);
      if (teachingOfferIds.length) {
        const { data: teachingLessons, error: teachingLessonError } = await supabase.from("lesson_applications").select("id,status,lesson_offer_id").in("lesson_offer_id", teachingOfferIds).in("status", ["pending", "matched"]);
        if (teachingLessonError) throw teachingLessonError;
        for (const l of teachingLessons ?? []) blockers.push({ id: l.id, title: "自分が講師のレッスン", description: l.status === "matched" ? "成立済みレッスンを完了してください" : "未処理のレッスン応募に回答してください", href: "/performer/lesson/" + l.lesson_offer_id, category: "レッスン" });
      }

      const { data: offers, error: offerError } = await supabase.from("lesson_offers").select("id,title").eq("performer_id", performerId).eq("status", "open");
      if (offerError) throw offerError;
      for (const o of offers ?? []) blockers.push({ id: o.id, title: o.title || "レッスン募集", description: "公開中のレッスン募集を取り下げてください", href: "/performer/lesson", category: "レッスン募集" });

      const { data: leaderMemberships, error: leaderMembershipError } = await supabase.from("band_members").select("band_id").eq("performer_id", performerId).eq("status", "active").eq("role", "leader");
      if (leaderMembershipError) throw leaderMembershipError;
      const leaderBandIds = (leaderMemberships ?? []).map((x: any) => x.band_id);
      const { data: directInvitations, error: invitationError } = await supabase.from("band_invitations").select("id,band_id,status").or("inviter_performer_id.eq." + performerId + ",invitee_performer_id.eq." + performerId).eq("status", "pending");
      if (invitationError) throw invitationError;
      const { data: leaderInvitations, error: leaderInvitationError } = leaderBandIds.length
        ? await supabase.from("band_invitations").select("id,band_id,status").in("band_id", leaderBandIds).eq("status", "pending")
        : { data: [], error: null };
      if (leaderInvitationError) throw leaderInvitationError;
      const invitations = [...(directInvitations ?? []), ...(leaderInvitations ?? [])];
      for (const i of invitations) blockers.push({ id: i.id, title: "バンド招待", description: "未回答のバンド招待に回答してください", href: "/performer/bands", category: "バンド招待" });

      const { data: hostedEvents, error: eventError } = await supabase.from("live_events").select("id,title,event_date").eq("host_performer_id", performerId).neq("status", "cancelled").gte("event_date", new Date().toISOString().slice(0,10));
      if (eventError) throw eventError;
      for (const e of hostedEvents ?? []) blockers.push({ id: e.id, title: e.title || "ライブ募集", description: "主催中のライブ募集を中止してください", href: "/performer/my-events", category: "ライブ主催" });

      const { data: participants, error: participantError } = await supabase.from("live_event_participants").select("id,live_event_id,live_events!inner(id,title,event_date,status)").eq("performer_id", performerId).eq("status", "confirmed");
      if (participantError) throw participantError;
      for (const p of participants ?? []) {
        const e = Array.isArray(p.live_events) ? p.live_events[0] : p.live_events;
        if (e && e.status !== "cancelled" && e.event_date >= new Date().toISOString().slice(0,10)) blockers.push({ id: p.id, title: e.title || "ライブ参加", description: "参加確定中のライブを取り消してください", href: "/performer/my-events", category: "ライブ参加" });
      }
    } else {
      const { data: facility, error: facilityError } = await supabase.from("facilities").select("id").eq("user_id", userId).maybeSingle();
      if (facilityError) throw facilityError;
      if (!facility) return json({ error: "施設プロフィールが見つかりません" }, 404);
      const { data: facilityMatches, error: facilityMatchError } = await supabase.from("matches").select("id,request_id,performance_status,completed_at,performance_requests!inner(id,title,facility_id)").eq("performance_requests.facility_id", facility.id).eq("status", "active").is("completed_at", null);
      if (facilityMatchError) throw facilityMatchError;
      for (const m of facilityMatches ?? []) {
        const req = Array.isArray(m.performance_requests) ? m.performance_requests[0] : m.performance_requests;
        if (m.performance_status !== "completed" && m.performance_status !== "cancelled") blockers.push({ id: m.id, title: req?.title || "成立済み案件", description: "成立済みのマッチングをキャンセルまたは完了してください", href: "/facility/matches/" + m.id, category: "マッチング" });
      }

      const { data: requests, error: requestError } = await supabase.from("performance_requests").select("id,title,status").eq("facility_id", facility.id).in("status", ["open", "matched"]);
      if (requestError) throw requestError;
      for (const r of requests ?? []) blockers.push({ id: r.id, title: r.title || "演奏案件", description: r.status === "open" ? "募集中の案件を終了してください" : "成立済み案件をキャンセルまたは完了してください", href: "/facility/requests/" + r.id, category: "募集案件" });

      const { data: apps, error: appsError } = await supabase.from("applications").select("id,request_id,status,source,performance_requests!inner(title)").eq("status", "pending").eq("performance_requests.facility_id", facility.id);
      if (appsError) throw appsError;
      for (const a of apps ?? []) {
        const req = Array.isArray(a.performance_requests) ? a.performance_requests[0] : a.performance_requests;
        blockers.push({ id: a.id, title: req?.title || "応募", description: a.source === "facility_invite" ? "未成立の直接依頼を取り下げてください" : "未処理の応募に回答してください", href: "/facility/requests/" + a.request_id, category: a.source === "facility_invite" ? "直接依頼" : "応募" });
      }
    }

    if (proxy) {
      const audit = await logProxyOperation(proxy, request, "account_withdrawal_preflight_view", { blocker_count: blockers.length, role });
      if (!audit.success) return json({ error: "操作記録に失敗したため確認を中止しました" }, 500);
    }
    return json({ success: true, role, blockers });
  } catch (error) {
    console.error("退会前確認APIエラー:", error instanceof Error ? error.name : "UNKNOWN");
    return json({ error: "退会前の未処理項目を確認できませんでした。時間をおいて再度お試しください。" }, 500);
  }
}
