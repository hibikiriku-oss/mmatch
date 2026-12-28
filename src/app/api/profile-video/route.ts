import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyLineIdToken } from "@/lib/line-auth";
import { enforceUserRestriction } from "@/lib/user-restrictions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ProfileType = "performer" | "facility";
const allowedHosts = new Set(["youtube.com", "www.youtube.com", "youtu.be", "m.youtube.com", "vimeo.com", "www.vimeo.com", "player.vimeo.com"]);
function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("データベース設定がありません");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
function parseVideoUrl(value: unknown): { url: string; embedUrl: string } | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "https:" || !allowedHosts.has(parsed.hostname.toLowerCase()) || parsed.username || parsed.password || parsed.port) return null;
    let embedUrl = "";
    if (parsed.hostname === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0];
      if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
      embedUrl = `https://www.youtube-nocookie.com/embed/${id}`;
    } else if (parsed.hostname.includes("youtube.com")) {
      const id = parsed.pathname === "/watch" ? parsed.searchParams.get("v") : parsed.pathname.match(/^\/(?:embed|shorts)\/([A-Za-z0-9_-]{6,20})/)?.[1];
      if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
      embedUrl = `https://www.youtube-nocookie.com/embed/${id}`;
    } else {
      const id = parsed.pathname.match(/^\/(?:video\/)?(\d+)/)?.[1];
      if (!id) return null;
      embedUrl = `https://player.vimeo.com/video/${id}`;
    }
    return { url: parsed.toString(), embedUrl };
  } catch { return null; }
}
async function authenticate(request: NextRequest) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) return null;
  const verified = await verifyLineIdToken(token);
  if (!verified?.userId) return null;
  const supabase = serviceClient();
  const { data: user, error } = await supabase.from("users").select("id").eq("line_user_id", verified.userId).eq("account_status", "active").maybeSingle();
  if (error || !user) return null;
  return { supabase, userId: user.id };
}
async function ownedProfile(supabase: ReturnType<typeof serviceClient>, userId: string, profileType: ProfileType, profileId: string) {
  const table = profileType === "performer" ? "performers" : "facilities";
  const { data, error } = await supabase.from(table).select("id").eq("id", profileId).eq("user_id", userId).maybeSingle();
  return !error && Boolean(data);
}

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  Expires: "0",
};

function jsonNoStore(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  for (const [key, value] of Object.entries(NO_STORE_HEADERS)) {
    headers.set(key, value);
  }
  return NextResponse.json(body, { ...init, headers });
}
export async function GET(request: NextRequest) {
  try {
    const auth = await authenticate(request);
    if (!auth) return jsonNoStore({ error: "ログインが必要です" }, { status: 401 });
    const { searchParams } = new URL(request.url);
    const profileType = searchParams.get("profileType") as ProfileType;
    const profileId = searchParams.get("profileId") ?? "";
    if (!["performer", "facility"].includes(profileType) || !/^[0-9a-f-]{36}$/i.test(profileId)) return jsonNoStore({ error: "プロフィール指定が正しくありません" }, { status: 400 });
    if (!await ownedProfile(auth.supabase, auth.userId, profileType, profileId)) return jsonNoStore({ error: "プロフィールが見つかりません" }, { status: 404 });
    const [{ data: subscription, error: subError }, { data: link, error: linkError }] = await Promise.all([
      auth.supabase.from("media_option_subscriptions").select("status,current_period_end,next_charge_at").eq("user_id", auth.userId).eq("option_key", "profile_video").in("status", ["active","cancel_at_period_end","suspended_insufficient_balance"]).maybeSingle(),
      auth.supabase.from("profile_video_links").select("video_url").eq("owner_user_id", auth.userId).eq("profile_type", profileType).eq("profile_id", profileId).maybeSingle(),
    ]);
    if (subError || linkError) throw subError || linkError;
    const periodIsCurrent = Boolean(subscription?.current_period_end && new Date(subscription.current_period_end).getTime() > Date.now());
    const enabled = periodIsCurrent && (subscription?.status === "active" || subscription?.status === "cancel_at_period_end");
    const parsed = enabled && link?.video_url ? parseVideoUrl(link.video_url) : null;
    return jsonNoStore({ enabled, status: subscription?.status ?? null, nextChargeAt: subscription?.next_charge_at ?? null, videoUrl: parsed?.url ?? null, embedUrl: parsed?.embedUrl ?? null });
  } catch (error) {
    console.error("プロフィール動画取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return jsonNoStore({ error: "動画情報を取得できませんでした" }, { status: 500 });
  }
}
export async function POST(request: NextRequest) {
  try {
    const auth = await authenticate(request);
    if (!auth) return jsonNoStore({ error: "ログインが必要です" }, { status: 401 });
    const restriction = await enforceUserRestriction(auth.userId, "partial");
    if (restriction) return restriction;
    const body = await request.json().catch(() => null);
    const profileType = body?.profileType as ProfileType;
    const profileId = typeof body?.profileId === "string" ? body.profileId : "";
    const parsed = parseVideoUrl(body?.videoUrl);
    if (!["performer", "facility"].includes(profileType) || !/^[0-9a-f-]{36}$/i.test(profileId) || !parsed) return jsonNoStore({ error: "YouTubeまたはVimeoの有効なURLを入力してください" }, { status: 400 });
    if (!await ownedProfile(auth.supabase, auth.userId, profileType, profileId)) return jsonNoStore({ error: "プロフィールが見つかりません" }, { status: 404 });
    const { data: subscription, error: subError } = await auth.supabase.from("media_option_subscriptions").select("status").eq("user_id", auth.userId).eq("option_key", "profile_video").in("status", ["active","cancel_at_period_end"])
      .gt("current_period_end", new Date().toISOString()).maybeSingle();
    if (subError) throw subError;
    if (!subscription) return jsonNoStore({ error: "プロフィール動画オプションの契約が必要です" }, { status: 403 });
    const { error } = await auth.supabase.from("profile_video_links").upsert({ owner_user_id: auth.userId, profile_type: profileType, profile_id: profileId, video_url: parsed.url, updated_at: new Date().toISOString() }, { onConflict: "profile_type,profile_id" });
    if (error) throw error;
    return jsonNoStore({ success: true });
  } catch (error) {
    console.error("プロフィール動画保存エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return jsonNoStore({ error: "動画URLを保存できませんでした" }, { status: 500 });
  }
}
export async function DELETE(request: NextRequest) {
  try {
    const auth = await authenticate(request);
    if (!auth) return jsonNoStore({ error: "ログインが必要です" }, { status: 401 });
    const restriction = await enforceUserRestriction(auth.userId, "partial");
    if (restriction) return restriction;
    const body = await request.json().catch(() => null);
    const profileType = body?.profileType as ProfileType;
    const profileId = typeof body?.profileId === "string" ? body.profileId : "";
    if (!["performer", "facility"].includes(profileType) || !/^[0-9a-f-]{36}$/i.test(profileId)) return jsonNoStore({ error: "プロフィール指定が正しくありません" }, { status: 400 });
    if (!await ownedProfile(auth.supabase, auth.userId, profileType, profileId)) return jsonNoStore({ error: "プロフィールが見つかりません" }, { status: 404 });
    const { error } = await auth.supabase.from("profile_video_links").delete().eq("owner_user_id", auth.userId).eq("profile_type", profileType).eq("profile_id", profileId);
    if (error) throw error;
    return jsonNoStore({ success: true });
  } catch (error) {
    console.error("プロフィール動画削除エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return jsonNoStore({ error: "動画URLを削除できませんでした" }, { status: 500 });
  }
}
