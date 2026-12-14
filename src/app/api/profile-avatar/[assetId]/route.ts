import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUCKET = "hakotohito-media";

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function GET(_request: NextRequest, context: { params: Promise<{ assetId: string }> }) {
  try {
    const { assetId } = await context.params;
    if (!UUID.test(assetId)) return new NextResponse(null, { status: 404 });
    const db = serviceClient();
    const { data: asset, error } = await db.from("media_assets")
      .select("id,owner_user_id,scope_type,scope_id,storage_path,users!inner(account_status,picture_url)")
      .eq("id", assetId).eq("is_deleted", false)
      .in("scope_type", ["performer_profile", "facility_profile"])
      .maybeSingle();
    if (error || !asset) return new NextResponse(null, { status: 404 });
    const owner = Array.isArray(asset.users) ? asset.users[0] : asset.users;
    if (owner?.account_status !== "active" || owner.picture_url !== `/api/profile-avatar/${assetId}`) {
      return new NextResponse(null, { status: 404 });
    }

    if (asset.scope_type === "performer_profile") {
      const { data } = await db.from("performers").select("id")
        .eq("id", asset.scope_id).eq("user_id", asset.owner_user_id).maybeSingle();
      if (!data) return new NextResponse(null, { status: 404 });
    } else {
      const { data } = await db.from("facilities").select("id")
        .eq("id", asset.scope_id).eq("user_id", asset.owner_user_id).maybeSingle();
      if (!data) return new NextResponse(null, { status: 404 });
    }

    const { data: signed, error: signError } = await db.storage.from(BUCKET).createSignedUrl(asset.storage_path, 60);
    if (signError || !signed?.signedUrl) return new NextResponse(null, { status: 404 });
    return NextResponse.redirect(signed.signedUrl, {
      status: 302,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    });
  } catch (error) {
    console.error("Profile avatar resolution failed:", error instanceof Error ? error.name : "UNKNOWN");
    return new NextResponse(null, { status: 404 });
  }
}
