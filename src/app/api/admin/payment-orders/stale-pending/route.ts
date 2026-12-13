import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store, no-cache, must-revalidate" };

function dbAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration missing");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.authorized) return auth.response;

  try {
    const { data, error } = await dbAdmin()
      .from("payment_orders")
      .select("id,payer_user_id,amount_jpy,coin_amount,created_at,coin_purchase_generation")
      .eq("payment_type", "coin_purchase")
      .eq("status", "pending")
      .is("stripe_checkout_session_id", null)
      .order("created_at", { ascending: true })
      .limit(100);

    if (error) {
      return NextResponse.json(
        { error: "未完了注文一覧を取得できませんでした。" },
        { status: 500, headers: noStore }
      );
    }

    return NextResponse.json({ orders: data ?? [] }, { headers: noStore });
  } catch {
    return NextResponse.json(
      { error: "未完了注文一覧を取得できませんでした。" },
      { status: 500, headers: noStore }
    );
  }
}
