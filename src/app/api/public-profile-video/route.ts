import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const profileType = searchParams.get("profileType") ?? "";
    const profileId = searchParams.get("profileId") ?? "";
    if (!["performer", "facility"].includes(profileType) || !/^[0-9a-f-]{36}$/i.test(profileId)) {
      return NextResponse.json({ embedUrl: null }, { status: 400 });
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("Database configuration missing");
    const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const table = profileType === "performer" ? "performers" : "facilities";
    const { data: profile, error: profileError } = await supabase
      .from(table)
      .select("user_id,users!inner(account_status)")
      .eq("id", profileId)
      .eq("users.account_status", "active")
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.user_id) return NextResponse.json({ embedUrl: null }, { headers: { "Cache-Control": "public, max-age=60" } });
    const [{ data: subscription, error: subError }, { data: link, error: linkError }] = await Promise.all([
      supabase.from("media_option_subscriptions").select("id").eq("user_id", profile.user_id).eq("option_key", "profile_video").in("status", ["active", "cancel_at_period_end"])
        .gt("current_period_end", new Date().toISOString()).maybeSingle(),
      supabase.from("profile_video_links").select("video_url").eq("owner_user_id", profile.user_id).eq("profile_type", profileType).eq("profile_id", profileId).maybeSingle(),
    ]);
    if (subError || linkError) throw subError || linkError;
    if (!subscription || !link?.video_url) return NextResponse.json({ embedUrl: null }, { headers: { "Cache-Control": "public, max-age=60" } });
    const parsed = new URL(link.video_url);
    let embedUrl: string | null = null;
    if (parsed.protocol === "https:" && ["youtube.com", "www.youtube.com", "youtu.be", "m.youtube.com"].includes(parsed.hostname)) {
      const id = parsed.hostname === "youtu.be" ? parsed.pathname.split("/").filter(Boolean)[0] : parsed.pathname === "/watch" ? parsed.searchParams.get("v") : parsed.pathname.match(/^\/(?:embed|shorts)\/([A-Za-z0-9_-]{6,20})/)?.[1];
      if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) embedUrl = `https://www.youtube-nocookie.com/embed/${id}`;
    } else if (parsed.protocol === "https:" && ["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(parsed.hostname)) {
      const id = parsed.pathname.match(/^\/(?:video\/)?(\d+)/)?.[1];
      if (id) embedUrl = `https://player.vimeo.com/video/${id}`;
    }
    return NextResponse.json({ embedUrl }, { headers: { "Cache-Control": "public, max-age=60" } });
  } catch (error) {
    console.error("公開プロフィール動画取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ embedUrl: null }, { status: 200, headers: { "Cache-Control": "no-store" } });
  }
}
