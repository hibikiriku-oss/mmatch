import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const scopes = new Set(["performer_profile", "facility_profile", "performance_request", "lesson_offer", "live_event"]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SCOPE_IDS = 100;

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const scopeType = searchParams.get("scopeType") ?? "";
    const scopeIds = [...new Set((searchParams.get("scopeIds") ?? "").split(",").filter(Boolean))];
    if (!scopes.has(scopeType) || scopeIds.length === 0 || scopeIds.length > MAX_SCOPE_IDS || !scopeIds.every((id) => uuidPattern.test(id))) {
      return NextResponse.json({ error: "画像の指定が正しくありません" }, { status: 400 });
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error("データベース設定がありません");
    const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());

    let visibleIds: string[] = [];
    if (scopeType === "performer_profile" || scopeType === "facility_profile") {
      const table = scopeType === "performer_profile" ? "performers" : "facilities";
      const { data, error } = await supabase.from(table)
        .select("id,users!inner(account_status)")
        .in("id", scopeIds)
        .eq("users.account_status", "active");
      if (error) throw error;
      visibleIds = (data ?? []).map((item: { id: string }) => item.id);
    } else if (scopeType === "performance_request") {
      const { data, error } = await supabase.from("performance_requests")
        .select("id,facilities!inner(users!inner(account_status))")
        .in("id", scopeIds).eq("status", "open").is("deleted_at", null)
        .gte("application_deadline", today).eq("facilities.users.account_status", "active");
      if (error) throw error;
      visibleIds = (data ?? []).map((item: { id: string }) => item.id);
    } else if (scopeType === "lesson_offer") {
      const { data, error } = await supabase.from("lesson_offers")
        .select("id,performers!inner(users!inner(account_status))")
        .in("id", scopeIds).eq("status", "open")
        .eq("performers.users.account_status", "active");
      if (error) throw error;
      visibleIds = (data ?? []).map((item: { id: string }) => item.id);
    } else {
      const { data, error } = await supabase.from("live_events")
        .select("id,performers!live_events_host_performer_id_fkey(users!inner(account_status))")
        .in("id", scopeIds).in("status", ["open", "closed"])
        .eq("performers.users.account_status", "active");
      if (error) throw error;
      visibleIds = (data ?? []).map((item: { id: string }) => item.id);
    }

    const mediaByScopeId: Record<string, { id: string; url: string; width: number; height: number }[]> = {};
    if (visibleIds.length) {
      const { data: assets, error } = await supabase.from("media_assets")
        .select("id,scope_id,storage_path,width,height")
        .eq("scope_type", scopeType).in("scope_id", visibleIds)
        .eq("slot_index", 0).eq("is_deleted", false);
      if (error) throw error;

      await Promise.all((assets ?? []).map(async (asset: { id: string; scope_id: string; storage_path: string; width: number; height: number }) => {
        const { data: signed, error: signedError } = await supabase.storage
          .from("hakotohito-media").createSignedUrl(asset.storage_path, 300);
        if (signedError || !signed?.signedUrl) throw signedError ?? new Error("Signed URL unavailable");
        (mediaByScopeId[asset.scope_id] ??= []).push({
          id: asset.id, url: signed.signedUrl, width: asset.width, height: asset.height,
        });
      }));
    }

    return NextResponse.json({ mediaByScopeId }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("公開画像一括取得エラー:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "画像を取得できませんでした" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
