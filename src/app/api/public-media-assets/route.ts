import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const scopes = new Set(["performer_profile", "facility_profile", "performance_request", "lesson_offer", "live_event"]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const scopeType = searchParams.get("scopeType") ?? "";
    const scopeId = searchParams.get("scopeId") ?? "";
    if (!scopes.has(scopeType) || !uuidPattern.test(scopeId)) {
      return NextResponse.json({ error: "画像の指定が正しくありません" }, { status: 400 });
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("データベース設定がありません");
    const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

    // Do not expose media for unpublished, withdrawn, deleted, or inactive-owner records.
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
    if (scopeType === "performer_profile" || scopeType === "facility_profile") {
      const table = scopeType === "performer_profile" ? "performers" : "facilities";
      const { data: profile, error: profileError } = await supabase
        .from(table).select("id,users!inner(account_status)")
        .eq("id", scopeId).eq("users.account_status", "active").maybeSingle();
      if (profileError) throw profileError;
      if (!profile) return NextResponse.json({ media: [] }, { headers: { "Cache-Control": "no-store" } });
    } else if (scopeType === "performance_request") {
      const { data: listing, error: listingError } = await supabase
        .from("performance_requests")
        .select("id,application_deadline,status,deleted_at,facilities!inner(users!inner(account_status))")
        .eq("id", scopeId).eq("status", "open").is("deleted_at", null)
        .gte("application_deadline", today).eq("facilities.users.account_status", "active").maybeSingle();
      if (listingError) throw listingError;
      if (!listing) return NextResponse.json({ media: [] }, { headers: { "Cache-Control": "no-store" } });
    } else if (scopeType === "lesson_offer") {
      const { data: listing, error: listingError } = await supabase
        .from("lesson_offers")
        .select("id,status,performers!inner(users!inner(account_status))")
        .eq("id", scopeId).eq("status", "open")
        .eq("performers.users.account_status", "active").maybeSingle();
      if (listingError) throw listingError;
      if (!listing) return NextResponse.json({ media: [] }, { headers: { "Cache-Control": "no-store" } });
    } else {
      const { data: listing, error: listingError } = await supabase
        .from("live_events")
        .select("id,status,performers!live_events_host_performer_id_fkey(users!inner(account_status))")
        .eq("id", scopeId).in("status", ["open", "closed"])
        .eq("performers.users.account_status", "active").maybeSingle();
      if (listingError) throw listingError;
      if (!listing) return NextResponse.json({ media: [] }, { headers: { "Cache-Control": "no-store" } });
    }

    const { data: assets, error } = await supabase
      .from("media_assets")
      .select("id,owner_user_id,slot_index,storage_path,width,height")
      .eq("scope_type", scopeType)
      .eq("scope_id", scopeId)
      .eq("is_deleted", false)
      .order("slot_index", { ascending: true });
    if (error) throw error;
    if (!assets?.length) return NextResponse.json({ media: [] }, { headers: { "Cache-Control": "no-store" } });

    const isProfile = scopeType === "performer_profile" || scopeType === "facility_profile";
    let visibleAssets = assets.filter((asset) => asset.slot_index === 0);
    if (!isProfile && assets.some((asset) => asset.slot_index > 0)) {
      const ownerId = assets[0].owner_user_id;
      const { data: subscription, error: subscriptionError } = await supabase
        .from("media_option_subscriptions")
        .select("id")
        .eq("user_id", ownerId)
        .eq("option_key", "listing_extra_images")
        .in("status", ["active", "cancel_at_period_end"])
        .gt("current_period_end", new Date().toISOString())
        .maybeSingle();
      if (subscriptionError) throw subscriptionError;
      if (subscription) visibleAssets = assets;
    }
    const media = await Promise.all(visibleAssets.map(async (asset) => {
      const { data: signed, error: signedError } = await supabase.storage
        .from("hakotohito-media").createSignedUrl(asset.storage_path, 300);
      if (signedError || !signed?.signedUrl) throw signedError ?? new Error("Signed URL unavailable");
      return {
        id: asset.id,
        slotIndex: asset.slot_index,
        width: asset.width,
        height: asset.height,
        url: signed.signedUrl,
      };
    }));
    return NextResponse.json({ media }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("公開画像取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "画像を取得できませんでした" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
