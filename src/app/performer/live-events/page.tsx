"use client";

import FloatingFormError from "@/components/FloatingFormError";
import OperationResultModal from "@/components/OperationResultModal";
import MediaAssetManager from "@/components/MediaAssetManager";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import { requireLineIdToken } from "@/lib/require-line-id-token";
import { compressMediaImage } from "@/lib/media-image";

type LiveEvent = {
  id: string; host_performer_id: string; title: string; description: string | null;
  area: string; venue: string | null; event_date: string; start_time: string; end_time: string;
  spectator_fee_yen_per_person: number; capacity: number; min_participants: number; application_deadline: string; status: string; participant_count: number;
  is_mine: boolean; has_joined: boolean; performers: { name: string | null; users?: { display_name: string | null; picture_url?: string | null } | null } | null;
};
const field = "w-full rounded-xl border border-gray-300 bg-white px-3 py-3 text-gray-900";
const tokyoDateKey = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
const dateLabel = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric", weekday: "short" });

export default function LiveEventsPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [hostMediaByPerformerId, setHostMediaByPerformerId] = useState<Record<string, string>>({});
  const [mediaByEventId, setMediaByEventId] = useState<Record<string, string>>({});
  const [selectedImages, setSelectedImages] = useState<File[]>([]);
  const [previousMedia, setPreviousMedia] = useState<{ id: string; slotIndex: number; url: string; width: number; height: number }[]>([]);
  const [selectedPreviousIds, setSelectedPreviousIds] = useState<string[]>([]);
  const [imageUploadError, setImageUploadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const [navigateAfterResult, setNavigateAfterResult] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingEventId, setEditingEventId] = useState("");
  const [mode, setMode] = useState<"" | "discover" | "host">("");
  const [periodTab, setPeriodTab] = useState<"upcoming" | "past">("upcoming");
  const [modeInitialized, setModeInitialized] = useState(false);
  const [returnToMyEvents, setReturnToMyEvents] = useState(false);
  const [form, setForm] = useState({ title: "", description: "", area: "", venue: "", event_date: "", start_time: "19:00", end_time: "", spectator_fee_yen_per_person: "", capacity: "5", min_participants: "1", application_deadline: "" });

  const [formError, setFormError] = useState("");


  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const value = params.get("mode");
    setReturnToMyEvents(params.get("returnTo") === "/performer/my-events");
    if (value === "discover" || value === "host") setMode(value);
    setModeInitialized(true);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const id = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!id) throw new Error("LINEログインの設定がありません");
        await liff.init({ liffId: id, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) { liff.login(); return; }
        const value = requireLineIdToken(liff.getIDToken());
        if (active) setToken(value);
      } catch (e) { if (active) { setError(e instanceof Error ? e.message : "認証に失敗しました"); setLoading(false); } }
    })();
    return () => { active = false; };
  }, []);

  const load = useCallback(async () => {
    if (!token || !modeInitialized) return;
    setLoading(true); setError("");
    try {
      const listUrl = mode === "host" ? "/api/live-events?status=mine" : "/api/live-events";
      const response = await fetch(listUrl, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "募集一覧を取得できません");
      setEvents(data.events || []);
    } catch (e) { setError(e instanceof Error ? e.message : "募集一覧を取得できません"); }
    finally { setLoading(false); }
  }, [token, mode, modeInitialized]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!events.length || !modeInitialized) return;
    const editId = new URLSearchParams(window.location.search).get("edit");
    if (!editId || editingEventId) return;
    const target = events.find((event) => event.id === editId && event.is_mine);
    if (!target) return;
    const deadline = new Date(target.application_deadline);
    const localDeadline = Number.isNaN(deadline.getTime())
      ? ""
      : new Date(deadline.getTime() - deadline.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    setForm({
      title: target.title,
      description: target.description || "",
      area: target.area,
      venue: target.venue || "",
      event_date: target.event_date,
      start_time: target.start_time?.slice(0, 5) || "19:00",
      end_time: target.end_time?.slice(0, 5) || "",
      spectator_fee_yen_per_person: String(target.spectator_fee_yen_per_person),
      capacity: String(target.capacity),
      min_participants: String(target.min_participants),
      application_deadline: localDeadline,
    });
    setEditingEventId(target.id);
    setShowForm(true);
  }, [events, modeInitialized, editingEventId]);

  useEffect(() => {
    const ids = [...new Set(events.map((event) => event.host_performer_id).filter(Boolean))].slice(0, 100);
    if (!ids.length) { setHostMediaByPerformerId({}); return; }
    let active = true;
    fetch(`/api/public-media-assets/batch?scopeType=performer_profile&scopeIds=${encodeURIComponent(ids.join(","))}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : { mediaByScopeId: {} })
      .then((data) => {
        if (!active) return;
        const next: Record<string, string> = {};
        for (const [id, items] of Object.entries(data.mediaByScopeId ?? {}) as [string, { url: string }[]][]) {
          if (items[0]?.url) next[id] = items[0].url;
        }
        setHostMediaByPerformerId(next);
      })
      .catch(() => { if (active) setHostMediaByPerformerId({}); });
    return () => { active = false; };
  }, [events]);

  useEffect(() => {
    const ids = [...new Set(events.map((event) => event.id).filter(Boolean))].slice(0, 100);
    if (!ids.length) { setMediaByEventId({}); return; }
    let active = true;
    fetch(`/api/public-media-assets/batch?scopeType=live_event&scopeIds=${encodeURIComponent(ids.join(","))}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : { mediaByScopeId: {} })
      .then((data) => {
        if (!active) return;
        const next: Record<string, string> = {};
        for (const [id, items] of Object.entries(data.mediaByScopeId ?? {}) as [string, { url: string }[]][]) {
          if (items[0]?.url) next[id] = items[0].url;
        }
        setMediaByEventId(next);
      })
      .catch(() => { if (active) setMediaByEventId({}); });
    return () => { active = false; };
  }, [events]);

  useEffect(() => {
    if (!token || !modeInitialized || mode === "discover" || !showForm || editingEventId) return;
    let active = true;
    fetch("/api/media-assets?scopeType=live_event&previous=true", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "前回の画像を取得できません");
        if (active) {
          setPreviousMedia(data.previousMedia ?? []);
          setSelectedPreviousIds((data.previousMedia ?? []).map((item: { id: string }) => item.id));
        }
      })
      .catch(() => { if (active) { setPreviousMedia([]); setSelectedPreviousIds([]); } });
    return () => { active = false; };
  }, [token, modeInitialized, mode, showForm, editingEventId]);

  const visibleEvents = events.filter((event) => {
    if (event.status === "cancelled" || event.status === "canceled") return false;
    if (mode === "discover" && (event.is_mine || event.status !== "open")) return false;
    if (mode === "host" && !event.is_mine) return false;
    if (mode === "host") return periodTab === "upcoming" ? event.event_date >= tokyoDateKey() : event.event_date < tokyoDateKey();
    return true;
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const wasEditing = Boolean(editingEventId);
    const deadlineValue = new Date(form.application_deadline);
    if (!form.application_deadline || !Number.isFinite(deadlineValue.getTime())) {
      setFormError("募集締切を正しい日時で入力してください。募集締切欄をご確認ください。");
      setImageUploadError("");
      return;
    }
    setBusy("create"); setError(""); setFormError(""); setImageUploadError(""); setNotice("");
    let savedEvent = false;
    let savedEventId = "";
    try {
      const response = await fetch(wasEditing ? `/api/live-events/${editingEventId}` : "/api/live-events", {
        method: wasEditing ? "PUT" : "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, capacity: Number(form.capacity), min_participants: Number(form.min_participants), end_time: form.end_time, spectator_fee_yen_per_person: Number(form.spectator_fee_yen_per_person), application_deadline: deadlineValue.toISOString() })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "登録できませんでした");
      savedEventId = wasEditing ? editingEventId : data.id;
      if (typeof savedEventId !== "string" || !savedEventId) throw new Error("募集IDを取得できませんでした");
      savedEvent = true;
      if (!wasEditing) setEditingEventId(savedEventId);
      for (let index = 0; index < selectedPreviousIds.length; index++) {
        const imageForm = new FormData();
        imageForm.set("scopeType", "live_event");
        imageForm.set("scopeId", savedEventId);
        imageForm.set("slotIndex", String(index));
        imageForm.set("sourceAssetId", selectedPreviousIds[index]);
        const imageResponse = await fetch("/api/media-assets", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: imageForm });
        const imageData = await imageResponse.json();
        if (!imageResponse.ok) throw new Error(imageData.error || "前回の画像を引き継げませんでした");
      }
      for (let index = 0; index < selectedImages.length; index++) {
        const slotIndex = selectedPreviousIds.length + index;
        const compressed = await compressMediaImage(selectedImages[index]);
        const imageForm = new FormData();
        imageForm.set("scopeType", "live_event");
        imageForm.set("scopeId", savedEventId);
        imageForm.set("slotIndex", String(slotIndex));
        imageForm.set("file", compressed);
        const imageResponse = await fetch("/api/media-assets", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: imageForm });
        const imageData = await imageResponse.json();
        if (!imageResponse.ok) throw new Error(imageData.error || "画像を保存できませんでした");
      }
      setShowForm(false); setEditingEventId(""); setSelectedImages([]); setSelectedPreviousIds([]); setPreviousMedia([]);
      setForm({ title: "", description: "", area: "", venue: "", event_date: "", start_time: "19:00", end_time: "", spectator_fee_yen_per_person: "", capacity: "5", min_participants: "1", application_deadline: "" });
      const successMessage = wasEditing ? "ライブ募集を更新しました。" : "ライブ募集を登録しました。";
      let finalMessage = successMessage;
      try { await load(); } catch { finalMessage += "\n募集一覧の更新に失敗しました。画面を再読み込みして確認してください。"; }
      setNotice(finalMessage);
      setNavigateAfterResult(wasEditing);
      setOperationResult({ kind: "success", title: wasEditing ? "ライブ募集を更新しました" : "ライブ募集を登録しました", message: finalMessage });
    } catch (e) {
      const detail = e instanceof Error ? e.message : "登録できませんでした";
      const message = savedEvent ? `募集情報は保存されましたが、画像などの追加処理に失敗しました。募集ID：${savedEventId}。詳細：${detail}` : detail;
      setImageUploadError(""); setFormError(savedEvent ? "" : message);
      setOperationResult({ kind: savedEvent ? "success" : "error", title: savedEvent ? "募集情報は保存されました" : "ライブ募集を保存できませんでした", message });
    } finally { setBusy(""); }
  }

  async function act(id: string, action: "join" | "cancel_participation" | "cancel_event") {
    if (busy) return;
    setBusy(id); setError(""); setNotice("");
    let operationCompleted = false;
    try {
      const response = await fetch(`/api/live-events/${id}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "操作できませんでした");
      operationCompleted = true;
      let message = action === "join" ? "観覧申込が確定しました。" : action === "cancel_event" ? "募集を中止し、観覧申込者をキャンセルしました。" : "観覧申込をキャンセルしました。";
      try { await load(); } catch { message += "\n一覧の更新に失敗しました。画面を再読み込みして状態を確認してください。"; }
      setNotice(message);
      setOperationResult({ kind: "success", title: action === "join" ? "観覧を申し込みました" : action === "cancel_event" ? "ライブ募集を中止しました" : "観覧申込をキャンセルしました", message });
    } catch (e) {
      const message = e instanceof Error ? e.message : "操作できませんでした";
      setError(operationCompleted ? "" : message);
      setOperationResult({ kind: operationCompleted ? "success" : "error", title: operationCompleted ? "操作は完了しました" : "操作できませんでした", message });
    }
    finally { setBusy(""); }
  }

  return <main className="mx-auto min-h-screen max-w-3xl px-4 py-6 text-gray-900">
    <div className="mb-5">
      <div>
        <button onClick={() => router.push(returnToMyEvents ? "/performer/my-events" : mode === "host" ? "/performer/home?menu=recruit" : "/performer/home?menu=offers")} className="mb-2 text-sm text-blue-700">← {returnToMyEvents ? "マイイベントに戻る" : mode === "host" ? "募集するに戻る" : "各種オファーに戻る"}</button>
        <h1 className="text-2xl font-bold">{mode === "discover" ? "🎤 ライブを探す" : mode === "host" ? "🎤 ライブ集客" : "🎤 ライブ募集"}</h1>
        <p className="mt-1 text-sm text-gray-600">{mode === "discover" ? "バンドや演奏者が主催するライブを探して観覧できます" : mode === "host" ? "自分のライブを登録して、観客を募集できます" : "ライブの観客を募集できます。観覧申込は1人ずつ受け付け、申し込みと同時に確定します"}</p>
      </div>
      {modeInitialized && mode !== "discover" && (
        <button onClick={() => {
          if (showForm) { setShowForm(false); return; }
          setEditingEventId("");
          setForm({ title: "", description: "", area: "", venue: "", event_date: "", start_time: "19:00", end_time: "", spectator_fee_yen_per_person: "", capacity: "5", min_participants: "1", application_deadline: "" });
          setSelectedImages([]); setSelectedPreviousIds([]); setPreviousMedia([]); setImageUploadError(""); setFormError("");
          const nextUrl = new URL(window.location.href); nextUrl.searchParams.delete("edit");
          router.replace(nextUrl.pathname + nextUrl.search);
          setShowForm(true);
        }} className="mt-4 w-full rounded-xl bg-black px-4 py-3 text-sm font-bold text-white">{showForm ? "閉じる" : "+ 募集する"}</button>
      )}
    </div>
    {error && <p role="alert" className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}{notice && <p className="mb-4 rounded-xl bg-green-50 p-3 text-sm text-green-800">{notice}</p>}
    {modeInitialized && mode !== "discover" && showForm && <form onSubmit={submit} className="mb-6 space-y-3 rounded-2xl border border-gray-200 p-4 shadow-sm"><h2 className="text-lg font-bold">{editingEventId ? "ライブ募集を編集" : "ライブ募集を作成"}</h2>{editingEventId && busy !== "create" && <MediaAssetManager scopeType="live_event" scopeId={editingEventId} title="ライブ募集画像" />}
      <label className="block text-sm font-medium">募集タイトル<input required maxLength={100} className={`${field} mt-1`} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="例：週末ジャムセッション" /></label>
      <label className="block text-sm font-medium">内容<textarea maxLength={3000} rows={3} className={`${field} mt-1`} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
      <label className="block text-sm font-medium">開催エリア<input required maxLength={100} className={`${field} mt-1`} value={form.area} onChange={e => setForm({ ...form, area: e.target.value })} placeholder="例：名古屋市" /></label>
      <label className="block text-sm font-medium">会場（任意）<input maxLength={200} className={`${field} mt-1`} value={form.venue} onChange={e => setForm({ ...form, venue: e.target.value })} /></label>
      <div className="grid grid-cols-2 gap-3"><label className="col-span-2 text-sm font-medium">開催日<input required type="date" min={new Date().toLocaleDateString("en-CA")} className={`${field} mt-1`} value={form.event_date} onChange={e => setForm({ ...form, event_date: e.target.value })} /></label><label className="text-sm font-medium">開始時刻<input required type="time" className={`${field} mt-1`} value={form.start_time} onChange={e => setForm({ ...form, start_time: e.target.value })} /></label><label className="text-sm font-medium">終了時刻<input required type="time" className={`${field} mt-1`} value={form.end_time} onChange={e => setForm({ ...form, end_time: e.target.value })} /></label><label className="text-sm font-medium">観客料金（1人あたり・円）<input required type="number" min={0} max={1000000} step={1} className={`${field} mt-1`} value={form.spectator_fee_yen_per_person} onChange={e => setForm({ ...form, spectator_fee_yen_per_person: e.target.value })} placeholder="例：2000" /></label><label className="text-sm font-medium">最低参加人数<input required type="number" min={1} max={500} className={`${field} mt-1`} value={form.min_participants} onChange={e => setForm({ ...form, min_participants: e.target.value })} /></label><label className="text-sm font-medium">観客定員<input required type="number" min={1} max={500} className={`${field} mt-1`} value={form.capacity} onChange={e => setForm({ ...form, capacity: e.target.value })} /></label></div>
      <label className="block text-sm font-medium">募集締切<input required type="datetime-local" className={`${field} mt-1`} value={form.application_deadline} onChange={e => setForm({ ...form, application_deadline: e.target.value })} /></label>{!editingEventId && <section className="rounded-xl border border-gray-200 p-3 space-y-2"><h3 className="text-sm font-bold">募集画像</h3><p className="text-xs text-gray-500">前回の画像は初期選択されています。不要な画像はチェックを外せます。新しい画像も追加できます。</p>{previousMedia.map((item) => <label key={item.id} className="flex items-center gap-3 text-sm"><input type="checkbox" checked={selectedPreviousIds.includes(item.id)} onChange={(e) => setSelectedPreviousIds((current) => e.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} /><img src={item.url} alt="前回の募集画像" className="h-14 w-14 rounded-lg object-cover" /><span>前回の画像</span></label>)}<input type="file" accept="image/*" multiple onChange={(e) => setSelectedImages(Array.from(e.target.files ?? []).slice(0, Math.max(0, 5 - selectedPreviousIds.length)))} className="block w-full text-sm" />{selectedImages.length > 0 && <p className="text-xs text-gray-600">{selectedImages.map((file) => file.name).join("、")}</p>}</section>}{imageUploadError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{imageUploadError}</p>}
      <p className="text-xs text-gray-500">観覧申込は1人ずつ受け付け、申し込みと同時に確定します。観客料金は会場で主催者が直接徴収してください。MMatchは観客から決済・徴収しません。開催終了後、参加確定人数と観客料金を基準に共通手数料率で主催者からコインを自動徴収します。最低人数未達の場合は中止となり、徴収されません。</p><button disabled={busy === "create"} className="w-full rounded-xl bg-blue-700 px-4 py-3 font-semibold text-white disabled:opacity-50">{busy === "create" ? (editingEventId ? "更新中…" : "登録中…") : (editingEventId ? "変更を保存する" : "募集を登録する")}</button>
    </form>}
    <h2 className="mb-3 text-lg font-bold">{mode === "host" ? "自分が主催するライブ" : mode === "discover" ? "参加できるライブ" : "募集中のライブ"}</h2>
    {loading || !modeInitialized ? <p className="py-10 text-center text-gray-500">読み込み中…</p> : visibleEvents.length === 0 ? <p className="rounded-xl bg-gray-50 p-6 text-center text-sm text-gray-600">{mode === "host" ? "主催中のライブ募集はありません。" : mode === "discover" ? "現在、観覧できるライブはありません。" : "現在、ライブ募集はありません。"}</p> : <div className="space-y-3">{visibleEvents.map(event => <article key={event.id} className="rounded-2xl border border-gray-200 p-4 shadow-sm"><div className="mb-2 flex items-start justify-between gap-3"><div className="flex min-w-0 items-start gap-3">{(mediaByEventId[event.id] || hostMediaByPerformerId[event.host_performer_id] || event.performers?.users?.picture_url) && <img src={mediaByEventId[event.id] || hostMediaByPerformerId[event.host_performer_id] || event.performers?.users?.picture_url || ""} alt="" loading="lazy" decoding="async" className="h-12 w-12 shrink-0 rounded-xl object-cover bg-gray-100" />}<h3 className="min-w-0 text-lg font-bold">{event.title}</h3></div><span className={`shrink-0 rounded-full px-2 py-1 text-xs ${event.status === "open" ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-600"}`}>{event.status === "open" ? "募集中" : event.status === "cancelled" ? "中止" : "受付終了"}</span></div><p className="text-sm text-gray-700">{dateLabel(event.event_date)} {event.start_time}{event.end_time ? `〜${event.end_time}` : "〜"}</p><p className="mt-1 text-sm text-gray-700">📍 {event.area}{event.venue ? ` / ${event.venue}` : ""}</p><p className="mt-1 text-sm text-gray-600">主催：{event.performers?.name || event.performers?.users?.display_name || "演奏者"} ・ 観客 {event.participant_count}/{event.capacity}人（最低{event.min_participants}人）</p><p className="mt-1 text-sm font-medium text-gray-800">観客料金：{event.spectator_fee_yen_per_person.toLocaleString("ja-JP")}円／人（会場で主催者へ支払い）</p>{event.description && <p className="mt-3 whitespace-pre-wrap text-sm text-gray-700">{event.description}</p>}<p className="mt-2 text-xs text-gray-500">募集締切：{new Date(event.application_deadline).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>
      <div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => router.push(`/performer/live-events/${encodeURIComponent(event.id)}`)} className="rounded-xl border border-blue-300 px-4 py-2 text-sm font-semibold text-blue-700">詳細を見る</button>{!event.is_mine && event.has_joined && <button type="button" onClick={() => router.push(`/performer/live-events/${encodeURIComponent(event.id)}/chat`)} className="rounded-xl bg-black px-4 py-2 text-sm font-semibold text-white">グループチャット</button>}{!event.is_mine && event.status === "open" && !event.has_joined && <button disabled={busy === event.id} onClick={() => act(event.id, "join")} className="rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white">観覧申込する</button>}{!event.is_mine && event.has_joined && <button disabled={busy === event.id} onClick={() => act(event.id, "cancel_participation")} className="rounded-xl border border-gray-300 px-4 py-2 text-sm">観覧申込をキャンセル</button>}{event.is_mine && ["open", "closed"].includes(event.status) && <button disabled={busy === event.id} onClick={() => { if (window.confirm("募集を中止し、観覧申込が確定した人も一括キャンセルします。よろしいですか？")) void act(event.id, "cancel_event"); }} className="rounded-xl border border-red-300 px-4 py-2 text-sm text-red-700">募集を中止</button>}{event.is_mine && ["open", "closed"].includes(event.status) && <button disabled={!!busy} onClick={() => { const deadline = new Date(event.application_deadline); const localDeadline = new Date(deadline.getTime() - deadline.getTimezoneOffset() * 60000).toISOString().slice(0, 16); setForm({ title: event.title, description: event.description || "", area: event.area, venue: event.venue || "", event_date: event.event_date, start_time: event.start_time?.slice(0, 5) || "19:00", end_time: event.end_time?.slice(0, 5) || "", spectator_fee_yen_per_person: String(event.spectator_fee_yen_per_person), capacity: String(event.capacity), min_participants: String(event.min_participants), application_deadline: localDeadline }); setEditingEventId(event.id); setSelectedImages([]); setImageUploadError(""); setShowForm(true); window.scrollTo({ top: 0, behavior: "smooth" }); }} className="rounded-xl border border-blue-300 px-4 py-2 text-sm font-semibold text-blue-700">編集</button>}{event.is_mine && <span className="self-center text-xs text-gray-500">あなたが主催</span>}</div></article>)}</div>}
  <FloatingFormError message={formError} onDismiss={() => setFormError("")} />
  <OperationResultModal open={Boolean(operationResult)} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const redirect = navigateAfterResult; setOperationResult(null); setNavigateAfterResult(false); if (redirect) router.replace("/performer/live-events?mode=host"); }} />
    </main>;
}
