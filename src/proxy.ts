import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";

const supabase = createLazySupabaseClient();

function isAlwaysAllowed(pathname: string) {
  return (
    pathname === "/" ||
    pathname === "/maintenance" ||
    pathname === "/withdrawal" ||
    pathname.startsWith("/admin") ||
    pathname === "/api/maintenance/status" ||
    pathname.startsWith("/api/admin/") ||
    pathname.startsWith("/api/cron/") ||
    pathname === "/api/stripe/webhook" ||
    pathname === "/api/account/withdraw" ||
    pathname === "/api/account/withdrawal-preflight"
  );
}

async function isAdministratorApiRequest(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  const adminLineUserId = process.env.ADMIN_LINE_USER_ID?.trim();
  if (!token || !adminLineUserId) return false;
  const verified = await verifyLineIdToken(token);
  return verified?.userId === adminLineUserId;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isAlwaysAllowed(pathname)) return NextResponse.next();

  let enabled: boolean;
  try {
    const { data, error } = await supabase
      .from("app_maintenance_settings")
      .select("is_enabled")
      .eq("id", 1)
      .single();

    if (error) {
      // During rollout, the migration may not yet have been applied.
      if (error.code === "42P01" || error.code === "PGRST205") {
        return NextResponse.next();
      }
      console.error("Maintenance gate settings read failed:", error.code ?? "UNKNOWN");
      enabled = true;
    } else {
      enabled = data?.is_enabled === true;
    }
  } catch {
    enabled = true;
  }

  if (!enabled) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    if (await isAdministratorApiRequest(request)) return NextResponse.next();
    return NextResponse.json(
      {
        error: "MAINTENANCE",
        message: "現在、MMatchはメンテナンス中です。",
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "300",
        },
      }
    );
  }

  const maintenanceUrl = new URL("/maintenance", request.url);

  // Preview環境のみ、メンテナンス画面へ転送された元のパスを調査用に付与する。
  // Productionの画面・遷移・メンテナンス制御には影響させない。
  if (process.env.VERCEL_ENV === "preview") {
    maintenanceUrl.searchParams.set("gate_from", pathname);
    console.info("[Maintenance診断] メンテナンス画面へ転送", {
      from: pathname,
      host: request.nextUrl.host,
    });
  }

  return NextResponse.redirect(maintenanceUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)"],
};
