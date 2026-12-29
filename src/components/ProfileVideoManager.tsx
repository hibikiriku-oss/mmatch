"use client";

import { useCallback, useEffect, useState } from "react";
import liff from "@line/liff";
import OperationResultModal from "@/components/OperationResultModal";

export default function ProfileVideoManager({ profileType, profileId }: { profileType: "performer" | "facility"; profileId: string }) {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [nextChargeAt, setNextChargeAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const token = useCallback(() => {
    const value = liff.getIDToken();
    if (!value) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
    return value;
  }, []);
  const load = useCallback(async () => {
    const response = await fetch(`/api/profile-video?profileType=${profileType}&profileId=${encodeURIComponent(profileId)}`, { headers: { Authorization: `Bearer ${token()}` }, cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "動画情報を取得できませんでした");
    setStatus(data.status ?? null);
    setUrl(data.videoUrl ?? "");
    setNextChargeAt(data.nextChargeAt ?? null);
  }, [profileId, profileType, token]);
  useEffect(() => { load().catch((e) => setError(e instanceof Error ? e.message : "動画情報を取得できませんでした")); }, [load]);
  const subscribe = async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/media-options", { method: "POST", headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "subscribe", optionKey: "profile_video" }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "オプションを開始できませんでした");
      setOperationResult({ kind: "success", title: "動画オプションを開始しました", message: "プロフィール動画オプションを利用できます。" });
      await load().catch(() => setOperationResult((current) => current ? { ...current, message: current.message + " ただし、画面の最新情報を再取得できませんでした。画面を更新して確認してください。" } : current));
    } catch (e) { const message = e instanceof Error ? e.message : "オプションを開始できませんでした"; setError(message); setOperationResult({ kind: "error", title: "動画オプションを開始できませんでした", message }); }
    finally { setBusy(false); }
  };
  const cancel = async () => {
    if (!window.confirm("プロフィール動画オプションを次回更新日で終了しますか？")) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/media-options", { method: "POST", headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel", optionKey: "profile_video" }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "解約を受け付けられませんでした");
      setOperationResult({ kind: "success", title: "解約を受け付けました", message: "次回更新日にプロフィール動画オプションが終了します。" });
      await load().catch(() => setOperationResult((current) => current ? { ...current, message: current.message + " ただし、画面の最新情報を再取得できませんでした。画面を更新して確認してください。" } : current));
    } catch (e) { const message = e instanceof Error ? e.message : "解約を受け付けられませんでした"; setError(message); setOperationResult({ kind: "error", title: "解約を受け付けられませんでした", message }); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/profile-video", { method: "POST", headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" }, body: JSON.stringify({ profileType, profileId, videoUrl: url }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "動画URLを保存できませんでした");
      setOperationResult({ kind: "success", title: "動画URLを保存しました", message: "プロフィール動画のURLを更新しました。" });
      await load().catch(() => setOperationResult((current) => current ? { ...current, message: current.message + " ただし、画面の最新情報を再取得できませんでした。画面を更新して確認してください。" } : current));
    } catch (e) { const message = e instanceof Error ? e.message : "動画URLを保存できませんでした"; setError(message); setOperationResult({ kind: "error", title: "動画URLを保存できませんでした", message }); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!window.confirm("登録した動画URLを削除しますか？")) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/profile-video", { method: "DELETE", headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" }, body: JSON.stringify({ profileType, profileId }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "動画URLを削除できませんでした");
      setUrl("");
      setOperationResult({ kind: "success", title: "動画URLを削除しました", message: "プロフィール動画の登録を解除しました。" });
    } catch (e) { const message = e instanceof Error ? e.message : "動画URLを削除できませんでした"; setError(message); setOperationResult({ kind: "error", title: "動画URLを削除できませんでした", message }); }
    finally { setBusy(false); }
  };
  const active = (status === "active" || status === "cancel_at_period_end") && Boolean(nextChargeAt && Date.parse(nextChargeAt) > Date.now());
  const renewalPending = (status === "active" || status === "cancel_at_period_end") && Boolean(nextChargeAt && Date.parse(nextChargeAt) <= Date.now());
  return <section className="mt-4 rounded-2xl border border-gray-200 bg-white p-4 space-y-3">
    <div><h3 className="font-bold text-gray-900">プロフィール動画</h3><p className="mt-1 text-xs leading-5 text-gray-500">YouTubeまたはVimeoのURLを登録できます。動画ファイルのアップロードには対応していません。</p></div>
    {!active ? <div className="rounded-xl bg-gray-50 p-3">{renewalPending ? <p className="text-sm text-amber-700">契約期間が終了し、更新処理を確認中です。処理完了まで動画は非表示になります。</p> : <><p className="text-sm">月額50コインで動画リンクを表示できます。開始時に50コインを引き落とします。</p>{status === "suspended_insufficient_balance" && <p className="mt-2 text-xs text-amber-700">残高不足で停止中です。再開時に50コインが必要です。</p>}<button type="button" disabled={busy} onClick={subscribe} className="mt-3 w-full rounded-xl bg-black py-3 text-sm font-bold text-white disabled:opacity-50">月額50コインで利用開始</button></>}</div> :
    <><p className="text-xs text-gray-600">{status === "cancel_at_period_end" ? "次回更新日に終了します。終了日までは動画が表示されます。" : `次回更新：${nextChargeAt ? new Date(nextChargeAt).toLocaleDateString("ja-JP") : "確認中"}`}</p><input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=..." className="w-full rounded-xl border border-gray-300 px-3 py-3 text-sm" disabled={busy}/><div className="grid grid-cols-2 gap-2"><button type="button" disabled={busy || !url.trim()} onClick={save} className="rounded-xl bg-black py-3 text-sm font-bold text-white disabled:opacity-50">URLを保存</button><button type="button" disabled={busy || !url} onClick={remove} className="rounded-xl border border-gray-300 py-3 text-sm font-bold disabled:opacity-50">URLを削除</button></div>{status === "active" && <button type="button" disabled={busy} onClick={cancel} className="w-full rounded-xl border border-gray-300 py-2 text-sm">次回更新日で解約</button>}</>}
    {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    {busy && <p className="text-xs text-gray-500">処理中...</p>}
    <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
  </section>;
}
