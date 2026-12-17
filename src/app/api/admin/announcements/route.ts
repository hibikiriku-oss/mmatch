import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const supabase = createLazySupabaseClient({
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

function jsonResponse(
  body: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(body, {
    status,
    headers: NO_STORE_HEADERS,
  });
}

function jsonError(message: string, status: number) {
  return jsonResponse({ error: message }, status);
}

function applyNoStore(response: NextResponse) {
  for (const [key, value] of Object.entries(NO_STORE_HEADERS)) {
    response.headers.set(key, value);
  }

  return response;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);

    if (!auth.authorized) {
      return applyNoStore(auth.response);
    }

    const { data, error } = await supabase
      .from("admin_announcements")
      .select("id, message, is_active, updated_at, updated_by_line_user_id")
      .eq("id", 1)
      .single();

    if (error) {
      console.error("Announcement GET error:", {
        code: error.code,
      });

      return jsonError("お知らせを取得できませんでした。", 500);
    }

    // 初回設定前は未公開のお知らせとして扱う
    return jsonResponse({
      announcement: data ?? {
        id: 1,
        message: "",
        is_active: false,
        updated_at: null,
        updated_by_line_user_id: null,
      },
    });
  } catch (error) {
    console.error("Announcement GET exception:", {
      name: error instanceof Error ? error.name : "UnknownError",
    });

    return jsonError("サーバーエラーが発生しました。", 500);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);

    if (!auth.authorized) {
      return applyNoStore(auth.response);
    }

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return jsonError("送信データを読み取れませんでした。", 400);
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonError("送信データの形式が正しくありません。", 400);
    }

    const input = body as Record<string, unknown>;

    if (typeof input.message !== "string") {
      return jsonError("お知らせ本文を入力してください。", 400);
    }

    const message = input.message.trim();

    if (message.length > 500) {
      return jsonError("お知らせは500文字以内で入力してください。", 400);
    }

    if (typeof input.isActive !== "boolean") {
      return jsonError("公開状態を指定してください。", 400);
    }

    // 空欄の場合は必ず非公開にする
    const isActive = input.isActive && message.length > 0;

    const { data, error } = await supabase
      .from("admin_announcements")
      .upsert(
        {
          id: 1,
          message,
          is_active: isActive,
          updated_at: new Date().toISOString(),
          updated_by_line_user_id: auth.userId,
        },
        { onConflict: "id" }
      )
      .select("id, message, is_active, updated_at, updated_by_line_user_id")
      .single();

    if (error || !data) {
      console.error("Announcement PUT error:", {
        code: error?.code ?? "NO_DATA",
      });

      return jsonError("お知らせを保存できませんでした。", 500);
    }

    return jsonResponse({
      success: true,
      announcement: data,
      message: isActive
        ? "お知らせを保存して公開しました。"
        : "お知らせを保存し、非公開にしました。",
    });
  } catch (error) {
    console.error("Announcement PUT exception:", {
      name: error instanceof Error ? error.name : "UnknownError",
    });

    return jsonError("サーバーエラーが発生しました。", 500);
  }
}