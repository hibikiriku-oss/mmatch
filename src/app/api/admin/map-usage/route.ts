import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const supabase = createLazySupabaseClient({
  auth: { persistSession: false, autoRefreshToken: false },
});
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache", Expires: "0" };

function response(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

function currentJstWeekStart(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  const date = new Date(Date.UTC(Number(part("year")), Number(part("month")) - 1, Number(part("day"))));
  const day = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() - ((day + 6) % 7));
  return date.toISOString().slice(0, 10);
}

async function readUsage() {
  const weekStart = currentJstWeekStart();
  const [{ data: settings, error: settingsError }, { data: usage, error: usageError }] = await Promise.all([
    supabase.from("map_usage_settings").select("weekly_limit, is_enabled, updated_at").eq("id", 1).single(),
    supabase.from("map_usage_weekly").select("view_count").eq("week_start", weekStart).maybeSingle(),
  ]);
  if (settingsError) throw settingsError;
  if (usageError) throw usageError;
  return {
    weeklyLimit: settings.weekly_limit,
    enabled: settings.is_enabled,
    currentViews: usage?.view_count ?? 0,
    weekStart,
    updatedAt: settings.updated_at,
  };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (!auth.authorized) {
      Object.entries(NO_STORE).forEach(([key, value]) => auth.response.headers.set(key, value));
      return auth.response;
    }
    return response({ success: true, usage: await readUsage() });
  } catch (error) {
    console.error("Admin map usage GET failed:", error instanceof Error ? error.name : "UnknownError");
    return response({ success: false, error: "地図利用状況を取得できませんでした。" }, 500);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (!auth.authorized) {
      Object.entries(NO_STORE).forEach(([key, value]) => auth.response.headers.set(key, value));
      return auth.response;
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return response({ success: false, error: "入力内容が正しくありません。" }, 400);
    }
    const weeklyLimit = (body as Record<string, unknown>).weeklyLimit;
    const enabled = (body as Record<string, unknown>).enabled;
    if (!Number.isSafeInteger(weeklyLimit) || Number(weeklyLimit) < 1 || Number(weeklyLimit) > 100000) {
      return response({ success: false, error: "週次上限は1〜100,000回の整数で指定してください。" }, 400);
    }
    if (typeof enabled !== "boolean") {
      return response({ success: false, error: "地図の有効・停止状態を指定してください。" }, 400);
    }

    const { error } = await supabase.from("map_usage_settings").update({
      weekly_limit: Number(weeklyLimit),
      is_enabled: enabled,
      updated_at: new Date().toISOString(),
      updated_by_line_user_id: auth.userId,
    }).eq("id", 1);
    if (error) throw error;

    return response({ success: true, usage: await readUsage(), message: "地図利用設定を保存しました。" });
  } catch (error) {
    console.error("Admin map usage PUT failed:", error instanceof Error ? error.name : "UnknownError");
    return response({ success: false, error: "地図利用設定を保存できませんでした。" }, 500);
  }
}
