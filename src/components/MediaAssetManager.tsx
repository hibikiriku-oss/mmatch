"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import liff from "@line/liff";
import { compressMediaImage } from "@/lib/media-image";
import OperationResultModal from "@/components/OperationResultModal";

type MediaScope = "performer_profile" | "facility_profile" | "performance_request" | "lesson_offer" | "live_event";
type MediaItem = { id: string; slotIndex: number; url: string; width: number; height: number; isAvatar?: boolean };

export default function MediaAssetManager({
  scopeType, scopeId, title = "紹介画像",
}: { scopeType: MediaScope; scopeId: string; title?: string }) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [canUseExtra, setCanUseExtra] = useState(false);
  const [extraStatus, setExtraStatus] = useState<string | null>(null);
  const [nextChargeAt, setNextChargeAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [error, setError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error" | "info"; title: string; message: string } | null>(null);
  const [reusedPrevious, setReusedPrevious] = useState(false);
  const didAttemptPreviousReuse = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const isProfile = scopeType === "performer_profile" || scopeType === "facility_profile";

  const token = useCallback(() => {
    const value = liff.getIDToken();
    if (!value) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
    return value;
  }, []);

  const load = useCallback(async () => {
    const response = await fetch(`/api/media-assets?scopeType=${encodeURIComponent(scopeType)}&scopeId=${encodeURIComponent(scopeId)}`, {
      headers: { Authorization: `Bearer ${token()}` }, cache: "no-store",
    });
    let data = await response.json();
    if (!response.ok) throw new Error(data.error || "画像を取得できませんでした");
    if (!didAttemptPreviousReuse.current) {
      didAttemptPreviousReuse.current = true;
      const previousMedia = Array.isArray(data.previousMedia) ? data.previousMedia : [];
      if (!(data.media ?? []).length && previousMedia.length) {
        for (const previous of previousMedia) {
          const form = new FormData();
          form.set("scopeType", scopeType);
          form.set("scopeId", scopeId);
          form.set("slotIndex", String(previous.slotIndex));
          form.set("sourceAssetId", previous.id);
          const reuseResponse = await fetch("/api/media-assets", { method: "POST", headers: { Authorization: "Bearer " + token() }, body: form });
          const reuseData = await reuseResponse.json();
          if (!reuseResponse.ok) throw new Error(reuseData.error || "前回の画像を引き継げませんでした");
        }
        setReusedPrevious(true);
        const refreshed = await fetch("/api/media-assets?scopeType=" + encodeURIComponent(scopeType) + "&scopeId=" + encodeURIComponent(scopeId), { headers: { Authorization: "Bearer " + token() }, cache: "no-store" });
        data = await refreshed.json();
        if (!refreshed.ok) throw new Error(data.error || "引き継いだ画像を取得できませんでした");
      }
    }
    setItems(data.media ?? []);
    setCanUseExtra(Boolean(data.canUseExtraImages));
    if (scopeType !== "performer_profile" && scopeType !== "facility_profile") {
      const optionsResponse = await fetch("/api/media-options", { headers: { Authorization: `Bearer ${token()}` }, cache: "no-store" });
      const optionsData = await optionsResponse.json();
      if (optionsResponse.ok) {
        const option = (optionsData.subscriptions ?? []).find((entry: { option_key: string }) => entry.option_key === "listing_extra_images");
        setExtraStatus(option?.status ?? null);
        setNextChargeAt(option?.next_charge_at ?? null);
      }
    }
  }, [scopeId, scopeType, token]);

  useEffect(() => { load().catch((e) => setError(e instanceof Error ? e.message : "画像を取得できませんでした")); }, [load]);

  const upload = async (file: File, slotIndex: number) => {
    setBusy(true); setBusyLabel("画像を圧縮・登録中です…"); setError("");
    try {
      const compressed = await compressMediaImage(file);
      const form = new FormData();
      form.set("scopeType", scopeType);
      form.set("scopeId", scopeId);
      form.set("slotIndex", String(slotIndex));
      form.set("file", compressed);
      const response = await fetch("/api/media-assets", {
        method: "POST", headers: { Authorization: `Bearer ${token()}` }, body: form,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "画像を保存できませんでした");
      let message = "画像を保存しました。";
      try { await load(); } catch { message += "\\n画像一覧の更新に失敗しました。画面を再読み込みして確認してください。"; }
      setOperationResult({ kind: "success", title: "画像を保存しました", message });
    } catch (e) { const message = e instanceof Error ? e.message : "画像を保存できませんでした"; setError(message); setOperationResult({ kind: "error", title: "画像を保存できませんでした", message }); }
    finally { setBusy(false); setBusyLabel(""); if (fileRef.current) fileRef.current.value = ""; }
  };

  const remove = async (assetId: string) => {
    if (!window.confirm("この画像を削除しますか？")) return;
    const wasAvatar = items.some((item) => item.id === assetId && item.isAvatar);
    setBusy(true); setBusyLabel("画像を削除中です…"); setError("");
    try {
      const response = await fetch("/api/media-assets", {
        method: "DELETE", headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ assetId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "画像を削除できませんでした");
      let message = "画像を削除しました。";
      if (wasAvatar) window.dispatchEvent(new CustomEvent("profile-avatar-updated", { detail: { avatarType: "line" } }));
      try { await load(); } catch { message += "\\n画像一覧の更新に失敗しました。画面を再読み込みして確認してください。"; }
      setOperationResult({ kind: "success", title: "画像を削除しました", message });
    } catch (e) { const message = e instanceof Error ? e.message : "画像を削除できませんでした"; setError(message); setOperationResult({ kind: "error", title: "画像を削除できませんでした", message }); }
    finally { setBusy(false); setBusyLabel(""); }
  };

  const setAvatar = async (action: "set-avatar" | "use-line-avatar", assetId?: string) => {
    setBusy(true); setBusyLabel("プロフィール画像を更新中です…"); setError("");
    try {
      const response = await fetch("/api/media-assets", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(assetId ? { assetId } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "プロフィールアイコンを変更できませんでした");
      window.dispatchEvent(new CustomEvent("profile-avatar-updated", { detail: { avatarType: data.avatarType } }));
      let message = action === "use-line-avatar" ? "LINEプロフィール画像に戻しました。" : "プロフィールアイコンを変更しました。";
      try { await load(); } catch { message += "\\n画像一覧の更新に失敗しました。画面を再読み込みして確認してください。"; }
      setOperationResult({ kind: "success", title: "プロフィール画像を更新しました", message });
    } catch (e) { const message = e instanceof Error ? e.message : "プロフィールアイコンを変更できませんでした"; setError(message); setOperationResult({ kind: "error", title: "プロフィール画像を変更できませんでした", message }); }
    finally { setBusy(false); setBusyLabel(""); }
  };

  const subscribe = async () => {
    setBusy(true); setBusyLabel("追加画像オプションを更新中です…"); setError("");
    try {
      const response = await fetch("/api/media-options", {
        method: "POST", headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "subscribe", optionKey: "listing_extra_images" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "オプションを開始できませんでした");
      let message = "追加画像オプションを開始しました。";
      try { await load(); } catch { message += "\\n契約情報の画面更新に失敗しました。再読み込みして状態を確認してください。"; }
      setOperationResult({ kind: "success", title: "オプションを開始しました", message });
    } catch (e) { const message = e instanceof Error ? e.message : "オプションを開始できませんでした"; setError(message); setOperationResult({ kind: "error", title: "オプションを開始できませんでした", message }); }
    finally { setBusy(false); setBusyLabel(""); }
  };

  const cancel = async () => {
    if (!window.confirm("追加画像オプションを次回更新日で終了しますか？")) return;
    setBusy(true); setBusyLabel("解約手続きを処理中です…"); setError("");
    try {
      const response = await fetch("/api/media-options", {
        method: "POST", headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", optionKey: "listing_extra_images" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "解約を受け付けられませんでした");
      let message = "追加画像オプションの解約を受け付けました。次回更新日までは利用できます。";
      try { await load(); } catch { message += "\\n契約情報の画面更新に失敗しました。再読み込みして状態を確認してください。"; }
      setOperationResult({ kind: "success", title: "解約を受け付けました", message });
    } catch (e) { const message = e instanceof Error ? e.message : "解約を受け付けられませんでした"; setError(message); setOperationResult({ kind: "error", title: "解約できませんでした", message }); }
    finally { setBusy(false); setBusyLabel(""); }
  };

  const renewalPending = !canUseExtra && (extraStatus === "active" || extraStatus === "cancel_at_period_end") && Boolean(nextChargeAt && Date.parse(nextChargeAt) <= Date.now());
  const slots = isProfile ? [0] : canUseExtra ? [0, 1, 2, 3, 4] : [0];
  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 space-y-3">
      <div>
        <h3 className="font-bold text-gray-900">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-gray-500">画像は自動でWebP形式に圧縮し、長辺1600px以内・1MB以内で保存します。</p>
        {reusedPrevious && <p className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800">前回の募集画像を引き継ぎました。不要な画像は削除・変更できます。</p>}
      </div>
      {isProfile && <button type="button" disabled={busy} onClick={() => setAvatar("use-line-avatar")} className="w-full rounded-lg border border-gray-300 py-2 text-xs font-bold text-gray-700 disabled:opacity-50">LINEプロフィール画像に戻す</button>}
      <div className="grid grid-cols-2 gap-3">
        {slots.map((slot) => {
          const item = items.find((entry) => entry.slotIndex === slot);
          return <div key={slot} className="space-y-2">
            <div className="aspect-square overflow-hidden rounded-xl bg-gray-100">
              {item ? <img src={item.url} alt={`${title} ${slot + 1}`} className="h-full w-full object-cover" /> :
                <div className="flex h-full items-center justify-center text-xs text-gray-400">{slot === 0 ? "無料画像" : `追加画像 ${slot + 1}`}</div>}
            </div>
            {item ? <div className="space-y-2">
              {isProfile && <button type="button" disabled={busy || item.isAvatar} onClick={() => setAvatar("set-avatar", item.id)} className={`w-full rounded-lg border py-2 text-xs font-bold disabled:opacity-50 ${item.isAvatar ? "border-green-300 bg-green-50 text-green-700" : "border-gray-300 text-gray-700"}`}>{item.isAvatar ? "現在のプロフィールアイコン" : "この画像をアイコンに設定"}</button>}
              <button type="button" disabled={busy} onClick={() => remove(item.id)} className="w-full rounded-lg border border-red-200 py-2 text-xs font-bold text-red-600 disabled:opacity-50">削除</button>
            </div> :
              <button type="button" disabled={busy} onClick={() => { if (fileRef.current) { fileRef.current.dataset.slot = String(slot); fileRef.current.click(); } }} className="w-full rounded-lg border border-gray-300 py-2 text-xs font-bold text-gray-700 disabled:opacity-50">画像を追加</button>}
          </div>;
        })}
      </div>
      {!isProfile && !canUseExtra && <div className="rounded-xl bg-gray-50 p-3">
        <p className="text-sm font-bold">追加画像オプション</p>
        <p className="mt-1 text-xs leading-5 text-gray-600">月額50コインで、このアカウントの募集に最大5枚まで掲載できます。開始時に50コインを引き落とします。</p>
        {extraStatus === "suspended_insufficient_balance" ? <p className="mt-2 text-xs text-amber-700">残高不足で停止中です。再開時に50コインが引き落とされます。</p> : null}
        {renewalPending ? <p className="mt-2 text-xs text-amber-700">契約期間が終了し、更新処理を確認中です。処理完了まで追加画像は非表示になります。</p> :
          <button type="button" disabled={busy} onClick={subscribe} className="mt-3 w-full rounded-xl bg-black py-3 text-sm font-bold text-white disabled:opacity-50">月額50コインで利用開始</button>}
      </div>}
      {!isProfile && canUseExtra && <div className="rounded-xl bg-gray-50 p-3">
        <p className="text-sm font-bold">追加画像オプション：利用中</p>
        {extraStatus === "cancel_at_period_end" ? <p className="mt-1 text-xs text-gray-600">次回更新日に終了します。</p> :
          <><p className="mt-1 text-xs text-gray-600">次回更新：{nextChargeAt ? new Date(nextChargeAt).toLocaleDateString("ja-JP") : "確認中"}</p>
          <button type="button" disabled={busy} onClick={cancel} className="mt-3 w-full rounded-xl border border-gray-300 py-2 text-sm font-bold text-gray-700 disabled:opacity-50">次回更新日で解約</button></>}
      </div>}
      <input ref={fileRef} type="file" accept="image/*" className="hidden" disabled={busy} onChange={(e) => {
        const file = e.target.files?.[0]; const slot = Number(e.target.dataset.slot ?? "0");
        if (file) void upload(file, slot);
      }} />
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {busy && <p role="status" aria-live="polite" className="rounded-lg bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800">{busyLabel || "処理中です…"} この画面を閉じずにお待ちください。</p>}
      <OperationResultModal open={Boolean(operationResult)} kind={operationResult?.kind ?? "info"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </section>
  );
}
