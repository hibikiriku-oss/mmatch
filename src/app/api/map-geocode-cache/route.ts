import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { verifyLineIdToken } from "@/lib/line-auth";
import {
  PROXY_SESSION_COOKIE,
  getProxyOperationContext,
  proxyUnauthorizedResponse,
} from "@/lib/proxy-operation";

const supabase = createLazySupabaseClient();

function normalizeAddress(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("ja-JP").replace(/\s+/g, "").trim();
}

function hashAddress(value: string): string {
  return createHash("sha256").update(normalizeAddress(value), "utf8").digest("hex");
}

async function authorizePerformer(request: NextRequest): Promise<NextResponse | null> {
  const hasProxyCookie = request.cookies.has(PROXY_SESSION_COOKIE);
  const proxyContext = hasProxyCookie ? await getProxyOperationContext(request) : null;

  if (hasProxyCookie && !proxyContext) return proxyUnauthorizedResponse();

  if (proxyContext) {
    if (proxyContext.targetRole !== "performer") {
      return NextResponse.json({ success: false, error: "演奏者アカウントでのみ利用できます。" }, { status: 403 });
    }
    const { data: performer, error } = await supabase
      .from("performers")
      .select("id")
      .eq("user_id", proxyContext.targetUserId)
      .maybeSingle();
    if (error) throw error;
    return performer
      ? null
      : NextResponse.json({ success: false, error: "演奏者プロフィールが見つかりません。" }, { status: 404 });
  }

  const authorization = request.headers.get("authorization");
  const idToken = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";
  if (!idToken) {
    return NextResponse.json({ success: false, error: "LINEの本人確認情報がありません。再ログインしてください。" }, { status: 401 });
  }

  const verified = await verifyLineIdToken(idToken);
  if (!verified) {
    return NextResponse.json({ success: false, error: "LINEの本人確認に失敗しました。再ログインしてください。" }, { status: 401 });
  }

  const { data: user, error: userError } = await supabase
    .from("users")
    .select("id")
    .eq("line_user_id", verified.userId)
    .eq("account_status", "active")
    .maybeSingle();
  if (userError) throw userError;
  if (!user) {
    return NextResponse.json({ success: false, error: "有効なアカウントが見つかりません。" }, { status: 403 });
  }

  const { data: performer, error: performerError } = await supabase
    .from("performers")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (performerError) throw performerError;

  return performer
    ? null
    : NextResponse.json({ success: false, error: "演奏者プロフィールが見つかりません。" }, { status: 404 });
}

export async function POST(request: NextRequest) {
  try {
    const authorizationError = await authorizePerformer(request);
    if (authorizationError) return authorizationError;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "リクエストが正しくありません。" }, { status: 400 });
    }

    if (body.action === "lookup") {
      if (!Array.isArray(body.addresses) || body.addresses.length > 100) {
        return NextResponse.json({ success: false, error: "住所の指定件数が正しくありません。" }, { status: 400 });
      }

      const rawAddresses: unknown[] = body.addresses;
      const validAddresses = rawAddresses.filter(
        (value): value is string =>
          typeof value === "string" && value.trim().length > 0 && value.length <= 300
      );
      const addresses: string[] = [...new Set<string>(validAddresses)];
      if (addresses.length === 0) {
        return NextResponse.json({ success: true, results: [] });
      }

      const hashes = addresses.map(hashAddress);
      const { data, error } = await supabase
        .from("map_geocode_cache")
        .select("address_hash, latitude, longitude")
        .in("address_hash", hashes);
      if (error) throw error;

      const coordinatesByHash = new Map<string, { latitude: number; longitude: number }>();
      for (const entry of data || []) {
        coordinatesByHash.set(entry.address_hash, {
          latitude: Number(entry.latitude),
          longitude: Number(entry.longitude),
        });
      }

      return NextResponse.json({
        success: true,
        results: addresses.flatMap((address) => {
          const coordinates = coordinatesByHash.get(hashAddress(address));
          return coordinates ? [{ address, ...coordinates }] : [];
        }),
      }, { headers: { "Cache-Control": "private, no-store" } });
    }

    if (body.action === "save") {
      if (!Array.isArray(body.entries) || body.entries.length > 100) {
        return NextResponse.json({ success: false, error: "座標の指定件数が正しくありません。" }, { status: 400 });
      }

      const entries = new Map<string, {
        address_hash: string;
        latitude: number;
        longitude: number;
      }>();

      for (const entry of body.entries) {
        if (
          !entry ||
          typeof entry.address !== "string" ||
          entry.address.trim().length === 0 ||
          entry.address.length > 300 ||
          typeof entry.latitude !== "number" ||
          !Number.isFinite(entry.latitude) ||
          entry.latitude < -90 ||
          entry.latitude > 90 ||
          typeof entry.longitude !== "number" ||
          !Number.isFinite(entry.longitude) ||
          entry.longitude < -180 ||
          entry.longitude > 180
        ) {
          return NextResponse.json({ success: false, error: "座標データが正しくありません。" }, { status: 400 });
        }

        const address_hash = hashAddress(entry.address);
        if (!entries.has(address_hash)) {
          entries.set(address_hash, {
            address_hash,
            latitude: entry.latitude,
            longitude: entry.longitude,
          });
        }
      }

      if (entries.size > 0) {
        const { error } = await supabase
          .from("map_geocode_cache")
          .upsert([...entries.values()], {
            onConflict: "address_hash",
            ignoreDuplicates: true,
          });
        if (error) throw error;
      }

      return NextResponse.json({ success: true, saved: entries.size });
    }

    return NextResponse.json({ success: false, error: "操作が正しくありません。" }, { status: 400 });
  } catch (error) {
    console.error("地図座標キャッシュAPIエラー:", error instanceof Error ? error.name : "UnknownError");
    return NextResponse.json({ success: false, error: "地図座標キャッシュを処理できませんでした。" }, { status: 500 });
  }
}
