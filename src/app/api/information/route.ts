import { NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const BUCKET = "information-attachments";
const HEADERS = { "Cache-Control": "no-store, no-cache, must-revalidate" };
function db() {
  return createLazySupabaseClient({ auth: { autoRefreshToken: false, persistSession: false } });
}
export async function GET() {
  try {
    const supabase = db();
    const { data, error } = await supabase
      .from("information_posts")
      .select("id,title,body,image_paths,created_at,category")
      .eq("is_published", true)
      .order("created_at", { ascending: false, nullsFirst: true })
      .limit(100);
    if (error) return NextResponse.json({ error: "情報を取得できませんでした" }, { status: 500, headers: HEADERS });
    const items = await Promise.all((data ?? []).map(async (p) => {
      const images = await Promise.all((p.image_paths ?? []).map(async (path: string) => {
        const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrl(path, 3600);
        return signed?.signedUrl ? { url: signed.signedUrl } : null;
      }));
      return {
        id: p.id,
        title: p.title,
        body: p.body,
        created_at: p.created_at,
        category: p.category,
        images: images.filter(Boolean),
      };
    }));
    return NextResponse.json({ items }, { headers: HEADERS });
  } catch (e) {
    console.error("Public information API failed", { name: e instanceof Error ? e.name : "UnknownError" });
    return NextResponse.json({ error: "サーバーエラーが発生しました" }, { status: 500, headers: HEADERS });
  }
}
