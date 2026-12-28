import { NextRequest, NextResponse } from "next/server";
import { logSafeServerError } from "@/lib/safe-server-log";
import { createClient } from "@supabase/supabase-js";
import { verifyLineIdToken } from "@/lib/line-auth";
import { getAdminActiveRoleContextForIdentity } from "@/lib/admin-role-context";
import { enforceUserRestriction } from "@/lib/user-restrictions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUCKET = "hakotohito-media";
const MAX_BYTES = 1024 * 1024;

type Scope = "performer_profile" | "facility_profile" | "performance_request" | "lesson_offer" | "live_event";

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function readU24(bytes: Uint8Array, offset: number) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

// Accept only WebP bitstreams and read their real dimensions from the container header.
function webpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 30 ||
      String.fromCharCode(...bytes.slice(0, 4)) !== "RIFF" ||
      String.fromCharCode(...bytes.slice(8, 12)) !== "WEBP") return null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = String.fromCharCode(...bytes.slice(offset, offset + 4));
    const size = bytes[offset + 4] | (bytes[offset + 5] << 8) | (bytes[offset + 6] << 16) | (bytes[offset + 7] << 24);
    const data = offset + 8;
    if (size < 0 || data + size > bytes.length) return null;
    if (type === "VP8X" && size >= 10) {
      return { width: readU24(bytes, data + 4) + 1, height: readU24(bytes, data + 7) + 1 };
    }
    if (type === "VP8 " && size >= 10 && bytes[data + 3] === 0x9d && bytes[data + 4] === 0x01 && bytes[data + 5] === 0x2a) {
      return { width: (bytes[data + 6] | (bytes[data + 7] << 8)) & 0x3fff, height: (bytes[data + 8] | (bytes[data + 9] << 8)) & 0x3fff };
    }
    if (type === "VP8L" && size >= 5 && bytes[data] === 0x2f) {
      const b1 = bytes[data + 1], b2 = bytes[data + 2], b3 = bytes[data + 3], b4 = bytes[data + 4];
      return { width: 1 + (((b2 & 0x3f) << 8) | b1), height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)) };
    }
    offset = data + size + (size % 2);
  }
  return null;
}

async function authenticate(request: NextRequest, db: ReturnType<typeof serviceClient>) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) return null;
  const identity = await verifyLineIdToken(token);
  if (!identity?.userId) return null;
  const { data, error } = await db.from("users").select("id,user_type").eq("line_user_id", identity.userId).eq("account_status", "active").maybeSingle();
  if (error || !data) return null;

  // Admin business-role switching is represented by a signed, server-validated role cookie.
  // Use that effective role for media scope checks instead of the admin account's stored user_type.
  if (identity.userId === process.env.ADMIN_LINE_USER_ID?.trim()) {
    const roleContext = await getAdminActiveRoleContextForIdentity(request, identity.userId, true);
    if (!roleContext.ok || roleContext.userId !== data.id) return null;
    return { ...data, user_type: roleContext.role };
  }

  return data;
}
async function ownsScope(db: ReturnType<typeof serviceClient>, userId: string, scope: Scope, scopeId: string) {
  if (scope === "performer_profile") {
    const { data } = await db.from("performers").select("id").eq("id", scopeId).eq("user_id", userId).maybeSingle();
    return Boolean(data);
  }
  if (scope === "facility_profile") {
    const { data } = await db.from("facilities").select("id").eq("id", scopeId).eq("user_id", userId).maybeSingle();
    return Boolean(data);
  }
  if (scope === "performance_request") {
    const { data } = await db.from("performance_requests").select("id,facilities!inner(user_id)").eq("id", scopeId).maybeSingle();
    const facility = data?.facilities as unknown as { user_id?: string } | null;
    return facility?.user_id === userId;
  }
  if (scope === "live_event") {
    const { data } = await db.from("live_events")
      .select("id,performers!live_events_host_performer_id_fkey(user_id)")
      .eq("id", scopeId).maybeSingle();
    const relation = data?.performers as unknown as { user_id?: string } | { user_id?: string }[] | null;
    const performer = Array.isArray(relation) ? relation[0] : relation;
    return performer?.user_id === userId;
  }
  const { data } = await db.from("lesson_offers").select("id,performers!inner(user_id)").eq("id", scopeId).maybeSingle();
  const performer = data?.performers as unknown as { user_id?: string } | null;
  return performer?.user_id === userId;
}

export async function POST(request: NextRequest) {
  try {
    const db = serviceClient();
    const user = await authenticate(request, db);
    if (!user) return NextResponse.json({ error: "ログイン状態を確認できません" }, { status: 401 });
    const restriction = await enforceUserRestriction(user.id, "partial");
    if (restriction) return restriction;

    const form = await request.formData();
    const scope = String(form.get("scopeType") ?? "") as Scope;
    const scopeId = String(form.get("scopeId") ?? "");
    const slot = Number(form.get("slotIndex"));
    const file = form.get("file");
    const sourceAssetId = String(form.get("sourceAssetId") ?? "");
    const isReuseRequest = sourceAssetId.length > 0;

    if (!["performer_profile", "facility_profile", "performance_request", "lesson_offer", "live_event"].includes(scope) ||
        !UUID.test(scopeId) || !Number.isInteger(slot) || slot < 0 || slot > 4 ||
        (isReuseRequest ? !UUID.test(sourceAssetId) : !(file instanceof File))) {
      return NextResponse.json({ error: "画像情報が正しくありません" }, { status: 400 });
    }
    if (!isReuseRequest && file instanceof File && (file.size < 1 || file.size > MAX_BYTES || file.type !== "image/webp")) {
      return NextResponse.json({ error: "WebP画像は1MB以内にしてください" }, { status: 400 });
    }

    const isPerformerScope = scope === "performer_profile" || scope === "lesson_offer" || scope === "live_event";
    if (isPerformerScope && user.user_type !== "performer") return NextResponse.json({ error: "演奏者アカウントで操作してください" }, { status: 403 });
    if (!isPerformerScope && user.user_type !== "facility") return NextResponse.json({ error: "施設アカウントで操作してください" }, { status: 403 });
    if (!await ownsScope(db, user.id, scope, scopeId)) return NextResponse.json({ error: "対象データを編集する権限がありません" }, { status: 403 });
    const { data: subscription } = await db.from("media_option_subscriptions").select("id")
      .eq("user_id", user.id).eq("option_key", "listing_extra_images").in("status", ["active", "cancel_at_period_end"])
      .gt("current_period_end", new Date().toISOString()).maybeSingle();
    const isProfile = scope === "performer_profile" || scope === "facility_profile";
    if (slot > 0 && (isProfile || !subscription)) {
      return NextResponse.json({ error: "2枚目以降の画像には追加画像オプションが必要です" }, { status: 403 });
    }
    const { data: previousAsset } = await db.from("media_assets").select("storage_path")
      .eq("scope_type", scope).eq("scope_id", scopeId).eq("slot_index", slot)
      .eq("owner_user_id", user.id).eq("is_deleted", false).maybeSingle();

    if (isReuseRequest) {
      const { data: sourceAsset } = await db.from("media_assets")
        .select("id,scope_type,scope_id,storage_path,byte_size,width,height")
        .eq("id", sourceAssetId).eq("owner_user_id", user.id)
        .eq("scope_type", scope).eq("is_deleted", false).maybeSingle();
      if (!sourceAsset || !await ownsScope(db, user.id, scope, sourceAsset.scope_id)) {
        return NextResponse.json({ error: "引き継ぐ画像が見つからないか、利用権限がありません" }, { status: 404 });
      }
      const { error: reuseError } = await db.from("media_assets").upsert({
        owner_user_id: user.id, scope_type: scope, scope_id: scopeId, slot_index: slot,
        storage_path: sourceAsset.storage_path, mime_type: "image/webp",
        byte_size: sourceAsset.byte_size, width: sourceAsset.width, height: sourceAsset.height,
        is_deleted: false,
      }, { onConflict: "scope_type,scope_id,slot_index" });
      if (reuseError) {
        console.error("Media reference save failed:", reuseError.code ?? "UNKNOWN");
        return NextResponse.json({ error: "前回の画像を引き継げませんでした" }, { status: 500 });
      }
      if (previousAsset?.storage_path && previousAsset.storage_path !== sourceAsset.storage_path) {
        const { count, error: referenceCountError } = await db.from("media_assets").select("id", { count: "exact", head: true })
          .eq("storage_path", previousAsset.storage_path).eq("is_deleted", false);
        if (!referenceCountError && count === 0) {
          const { error: cleanupError } = await db.storage.from(BUCKET).remove([previousAsset.storage_path]);
          if (cleanupError) logSafeServerError("Previous media object cleanup deferred:", cleanupError);
        }
      }
      const { data: signed, error: signedError } = await db.storage.from(BUCKET).createSignedUrl(sourceAsset.storage_path, 300);
      if (signedError || !signed?.signedUrl) {
        logSafeServerError("Reused media preview URL signing failed:", signedError);
        return NextResponse.json({ error: "画像URLを発行できませんでした" }, { status: 500 });
      }
      return NextResponse.json({ success: true, slotIndex: slot, url: signed.signedUrl, reused: true }, { headers: { "Cache-Control": "no-store" } });
    }

    if (!(file instanceof File)) return NextResponse.json({ error: "画像ファイルがありません" }, { status: 400 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const dimensions = webpDimensions(bytes);
    if (!dimensions || dimensions.width < 1 || dimensions.height < 1 || dimensions.width > 1600 || dimensions.height > 1600) {
      return NextResponse.json({ error: "画像はWebP形式・長辺1600px以内にしてください" }, { status: 400 });
    }


    const path = `${user.id}/${scope}/${scopeId}/${slot}-${crypto.randomUUID()}.webp`;
    const { error: uploadError } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: "image/webp", upsert: true, cacheControl: "3600" });
    if (uploadError) {
      logSafeServerError("Media storage upload failed:", uploadError);
      return NextResponse.json({ error: "画像を保存できませんでした" }, { status: 500 });
    }
    const { error: assetError } = await db.from("media_assets").upsert({
      owner_user_id: user.id, scope_type: scope, scope_id: scopeId, slot_index: slot,
      storage_path: path, mime_type: "image/webp", byte_size: bytes.length,
      width: dimensions.width, height: dimensions.height, is_deleted: false,
    }, { onConflict: "scope_type,scope_id,slot_index" });
    if (assetError) {
      await db.storage.from(BUCKET).remove([path]);
      console.error("Media metadata save failed:", assetError.code ?? "UNKNOWN");
      return NextResponse.json({ error: "画像情報を保存できませんでした" }, { status: 500 });
    }
    if (previousAsset?.storage_path && previousAsset.storage_path !== path) {
      const { count, error: referenceCountError } = await db.from("media_assets").select("id", { count: "exact", head: true })
        .eq("storage_path", previousAsset.storage_path).eq("is_deleted", false);
      if (!referenceCountError && count === 0) {
        const { error: cleanupError } = await db.storage.from(BUCKET).remove([previousAsset.storage_path]);
        if (cleanupError) logSafeServerError("Previous media object cleanup deferred:", cleanupError);
      }
    }
    const { data: signed, error: signedError } = await db.storage.from(BUCKET).createSignedUrl(path, 300);
    if (signedError || !signed?.signedUrl) {
      logSafeServerError("Media preview URL signing failed:", signedError);
      return NextResponse.json({ error: "画像URLを発行できませんでした" }, { status: 500 });
    }
    return NextResponse.json({ success: true, slotIndex: slot, url: signed.signedUrl }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Media upload API failed:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "サーバーエラーが発生しました" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const db = serviceClient();
    const user = await authenticate(request, db);
    if (!user) return NextResponse.json({ error: "ログイン状態を確認できません" }, { status: 401 });
    const restriction = await enforceUserRestriction(user.id, "partial");
    if (restriction) return restriction;
    const body = await request.json().catch(() => ({}));
    const action = body?.action;
    if (action === "set-avatar") {
      const assetId = body?.assetId;
      if (typeof assetId !== "string" || !UUID.test(assetId)) return NextResponse.json({ error: "画像指定が正しくありません" }, { status: 400 });
      const { data: asset } = await db.from("media_assets")
        .select("id,scope_type,scope_id,slot_index").eq("id", assetId)
        .eq("owner_user_id", user.id).eq("is_deleted", false).maybeSingle();
      if (!asset || !["performer_profile", "facility_profile"].includes(asset.scope_type) || asset.slot_index > 0) {
        return NextResponse.json({ error: "プロフィール画像が見つかりません" }, { status: 404 });
      }
      const expectedRole = asset.scope_type === "performer_profile" ? "performer" : "facility";
      if (user.user_type !== expectedRole || !await ownsScope(db, user.id, asset.scope_type as Scope, asset.scope_id)) {
        return NextResponse.json({ error: "この画像をアイコンに設定する権限がありません" }, { status: 403 });
      }
      const { error } = await db.from("users").update({
        picture_url: `/api/profile-avatar/${asset.id}`,
        avatar_type: "media",
        avatar_emoji: null,
      }).eq("id", user.id).eq("account_status", "active");
      if (error) return NextResponse.json({ error: "プロフィールアイコンを設定できませんでした" }, { status: 500 });
      return NextResponse.json({ success: true, avatarType: "media" }, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "use-line-avatar") {
      const { data: current } = await db.from("users").select("line_picture_url")
        .eq("id", user.id).eq("account_status", "active").maybeSingle();
      const { error } = await db.from("users").update({
        picture_url: current?.line_picture_url ?? null,
        avatar_type: "line",
        avatar_emoji: null,
      }).eq("id", user.id).eq("account_status", "active");
      if (error) return NextResponse.json({ error: "LINE画像に戻せませんでした" }, { status: 500 });
      return NextResponse.json({ success: true, avatarType: "line" }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: "操作指定が正しくありません" }, { status: 400 });
  } catch (error) {
    console.error("Media avatar API failed:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "サーバーエラーが発生しました" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const db = serviceClient();
    const user = await authenticate(request, db);
    if (!user) return NextResponse.json({ error: "ログイン状態を確認できません" }, { status: 401 });
    const restriction = await enforceUserRestriction(user.id, "partial");
    if (restriction) return restriction;
    const { assetId } = await request.json().catch(() => ({}));
    if (typeof assetId !== "string" || !UUID.test(assetId)) return NextResponse.json({ error: "画像指定が正しくありません" }, { status: 400 });
    const { data: asset } = await db.from("media_assets").select("id,storage_path,owner_user_id").eq("id", assetId).eq("owner_user_id", user.id).eq("is_deleted", false).maybeSingle();
    if (!asset) return NextResponse.json({ error: "画像が見つかりません" }, { status: 404 });
    const selectedUrl = `/api/profile-avatar/${asset.id}`;
    const { data: owner } = await db.from("users").select("picture_url,line_picture_url")
      .eq("id", user.id).eq("account_status", "active").maybeSingle();
    if (owner?.picture_url === selectedUrl) {
      const { error: avatarError } = await db.from("users").update({
        picture_url: owner.line_picture_url ?? null,
        avatar_type: "line",
        avatar_emoji: null,
      }).eq("id", user.id).eq("account_status", "active");
      if (avatarError) return NextResponse.json({ error: "アイコンをLINE画像に戻せませんでした" }, { status: 500 });
    }
    const { error } = await db.from("media_assets").update({ is_deleted: true, updated_at: new Date().toISOString() })
      .eq("id", asset.id).eq("owner_user_id", user.id).eq("storage_path", asset.storage_path);
    if (error) return NextResponse.json({ error: "画像情報を更新できませんでした" }, { status: 500 });
    const { count, error: referenceCountError } = await db.from("media_assets").select("id", { count: "exact", head: true })
      .eq("storage_path", asset.storage_path).eq("is_deleted", false);
    if (!referenceCountError && count === 0) {
      const { error: removeError } = await db.storage.from(BUCKET).remove([asset.storage_path]);
      if (removeError) logSafeServerError("Media object cleanup deferred:", removeError);
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Media delete API failed:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "サーバーエラーが発生しました" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const db = serviceClient();
    const user = await authenticate(request, db);
    if (!user) return NextResponse.json({ error: "ログイン状態を確認できません" }, { status: 401 });
    const scope = request.nextUrl.searchParams.get("scopeType") as Scope | null;
    const scopeId = request.nextUrl.searchParams.get("scopeId") ?? "";
    const isPreviousRequest = request.nextUrl.searchParams.get("previous") === "true";
    if (isPreviousRequest) {
      if (!["lesson_offer", "live_event"].includes(scope ?? "")) return NextResponse.json({ error: "対象指定が正しくありません" }, { status: 400 });
      if (user.user_type !== "performer") return NextResponse.json({ error: "演奏者アカウントで操作してください" }, { status: 403 });
      const { data: latestAsset } = await db.from("media_assets")
        .select("scope_id").eq("owner_user_id", user.id).eq("scope_type", scope!)
        .eq("is_deleted", false).order("created_at", { ascending: false }).limit(1).maybeSingle();
      let previousMedia: Array<{ id: string; slotIndex: number; url: string; width: number; height: number }> = [];
      let canUseExtraImages = false;
      if (latestAsset?.scope_id && await ownsScope(db, user.id, scope!, latestAsset.scope_id)) {
        const { data: subscription } = await db.from("media_option_subscriptions").select("id")
          .eq("user_id", user.id).eq("option_key", "listing_extra_images")
          .in("status", ["active", "cancel_at_period_end"]).gt("current_period_end", new Date().toISOString()).maybeSingle();
        canUseExtraImages = Boolean(subscription);
        const { data: assets, error: assetsError } = await db.from("media_assets")
          .select("id,slot_index,storage_path,width,height").eq("owner_user_id", user.id)
          .eq("scope_type", scope!).eq("scope_id", latestAsset.scope_id).eq("is_deleted", false)
          .order("slot_index", { ascending: true });
        if (assetsError) return NextResponse.json({ error: "前回の画像を取得できませんでした" }, { status: 500 });
        const eligible = (assets ?? []).filter((asset) => asset.slot_index === 0 || canUseExtraImages);
        previousMedia = await Promise.all(eligible.map(async (asset) => {
          const { data: signed, error: signedError } = await db.storage.from(BUCKET).createSignedUrl(asset.storage_path, 300);
          if (signedError || !signed?.signedUrl) throw signedError ?? new Error("Previous media URL signing failed");
          return { id: asset.id, slotIndex: asset.slot_index, url: signed.signedUrl, width: asset.width, height: asset.height };
        }));
      }
      return NextResponse.json({ success: true, previousMedia, canUseExtraImages }, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
    }
    if (!scope || !["performer_profile", "facility_profile", "performance_request", "lesson_offer", "live_event"].includes(scope) || !UUID.test(scopeId)) {
      return NextResponse.json({ error: "対象指定が正しくありません" }, { status: 400 });
    }
    const isPerformerScope = scope === "performer_profile" || scope === "lesson_offer" || scope === "live_event";
    if ((isPerformerScope && user.user_type !== "performer") || (!isPerformerScope && user.user_type !== "facility")) {
      return NextResponse.json({ error: "アカウント種別が一致しません" }, { status: 403 });
    }
    if (!await ownsScope(db, user.id, scope, scopeId)) {
      return NextResponse.json({ error: "対象データを閲覧する権限がありません" }, { status: 403 });
    }
    const isProfile = scope === "performer_profile" || scope === "facility_profile";
    let canViewExtra = false;
    if (!isProfile) {
      const { data: subscription } = await db.from("media_option_subscriptions").select("id")
        .eq("user_id", user.id).eq("option_key", "listing_extra_images").in("status", ["active", "cancel_at_period_end"])
      .gt("current_period_end", new Date().toISOString()).maybeSingle();
      canViewExtra = Boolean(subscription);
    }
    const { data: assets, error } = await db.from("media_assets")
      .select("id,slot_index,storage_path,byte_size,width,height,created_at")
      .eq("owner_user_id", user.id).eq("scope_type", scope).eq("scope_id", scopeId)
      .eq("is_deleted", false).order("slot_index", { ascending: true });
    if (error) return NextResponse.json({ error: "画像を取得できませんでした" }, { status: 500 });
    const { data: avatarUser } = await db.from("users").select("picture_url")
      .eq("id", user.id).eq("account_status", "active").maybeSingle();
    const visibleAssets = (assets ?? []).filter((asset) => asset.slot_index === 0 || (!isProfile && canViewExtra));
    const media = await Promise.all(visibleAssets.map(async (asset) => {
      const { data: signed, error: signedError } = await db.storage.from(BUCKET).createSignedUrl(asset.storage_path, 300);
      if (signedError || !signed?.signedUrl) throw signedError ?? new Error("Signed URL unavailable");
      return {
        id: asset.id, slotIndex: asset.slot_index,
        url: signed.signedUrl,
        isAvatar: avatarUser?.picture_url === `/api/profile-avatar/${asset.id}`,
        width: asset.width, height: asset.height, createdAt: asset.created_at,
      };
    }));
    // Reuse images from the most recent still-owned listing when this is a new empty listing.
    let previousMedia: Array<{ id: string; slotIndex: number; url: string; width: number; height: number }> = [];
    if (!isProfile && visibleAssets.length === 0) {
      const { data: recent } = await db.from("media_assets")
        .select("scope_id").eq("owner_user_id", user.id).eq("scope_type", scope)
        .eq("is_deleted", false).neq("scope_id", scopeId)
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (recent?.scope_id && await ownsScope(db, user.id, scope, recent.scope_id)) {
        const { data: recentAssets } = await db.from("media_assets")
          .select("id,slot_index,storage_path,width,height")
          .eq("owner_user_id", user.id).eq("scope_type", scope).eq("scope_id", recent.scope_id)
          .eq("is_deleted", false).order("slot_index", { ascending: true });
        const eligible = (recentAssets ?? []).filter((asset) => asset.slot_index === 0 || canViewExtra);
        previousMedia = await Promise.all(eligible.map(async (asset) => {
          const { data: signed, error: signedError } = await db.storage.from(BUCKET).createSignedUrl(asset.storage_path, 300);
          if (signedError || !signed?.signedUrl) throw signedError ?? new Error("Previous media URL signing failed");
          return { id: asset.id, slotIndex: asset.slot_index, url: signed.signedUrl, width: asset.width, height: asset.height };
        }));
      }
    }
    return NextResponse.json({ success: true, media, previousMedia, canUseExtraImages: isProfile ? false : canViewExtra }, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch (error) {
    console.error("Media list API failed:", error instanceof Error ? error.name : "UNKNOWN");
    return NextResponse.json({ error: "サーバーエラーが発生しました" }, { status: 500 });
  }
}
