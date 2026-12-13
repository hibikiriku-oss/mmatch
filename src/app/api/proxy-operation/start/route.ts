import { NextResponse } from "next/server";
import { clearProxySessionCookie } from "@/lib/proxy-operation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const response = NextResponse.json(
    { error: "代理操作機能は廃止されました。管理画面から利用するロールを選択してください。" },
    { status: 410, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
  );
  clearProxySessionCookie(response);
  return response;
}
