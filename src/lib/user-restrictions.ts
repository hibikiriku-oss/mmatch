import "server-only";

import { NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";

const supabase = createLazySupabaseClient();

export type RestrictionAction = "partial" | "full";

/**
 * Checks the target account's active moderation restriction.
 * Pass the resolved users.id (not the administrator's LINE ID) so admin role
 * contexts are evaluated against the account being operated.
 *
 * "partial" blocks partial and full restrictions.
 * "full" blocks only full restrictions.
 */
export async function enforceUserRestriction(
  targetUserId: string,
  action: RestrictionAction,
): Promise<NextResponse | null> {
  const { data, error } = await supabase.rpc("get_user_restriction_snapshot", {
    p_user_id: targetUserId,
  });

  if (error || !data || typeof data !== "object") {
    console.error("ユーザー利用制限の確認に失敗しました:", error?.code ?? "UNKNOWN");
    return NextResponse.json(
      { error: "利用状態を確認できませんでした。時間をおいて再度お試しください。" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const snapshot = data as {
    current?: {
      restriction_level?: string;
      reason?: string | null;
      expires_at?: string | null;
      is_active?: boolean;
    };
  };
  const current = snapshot.current;
  if (!current?.is_active) return null;

  const level = current.restriction_level;
  const blocked = action === "full"
    ? level === "full"
    : level === "partial" || level === "full";
  if (!blocked) return null;

  const message = level === "full"
    ? "管理者によりアカウントの利用が一時的に制限されています。お問い合わせから管理者へご連絡ください。"
    : "管理者により一部機能の利用が制限されています。お問い合わせから管理者へご連絡ください。";

  return NextResponse.json(
    {
      error: message,
      restriction: {
        level,
        reason: current.reason ?? null,
        expiresAt: current.expires_at ?? null,
      },
    },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
}
