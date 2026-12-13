import { NextRequest, NextResponse } from "next/server";
import { PROXY_SESSION_COOKIE, clearProxySessionCookie } from "@/lib/proxy-operation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
  Vary: "Cookie",
};

export async function GET(_request: NextRequest) {
  const response = NextResponse.json({ active: false }, { headers: noStore });
  clearProxySessionCookie(response);
  return response;
}
