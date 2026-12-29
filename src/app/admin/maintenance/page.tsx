"use client";

import { useCallback, useEffect, useState } from "react";
import { getAdminAuthorizationHeaders } from "@/lib/admin-liff-auth";
import OperationResultModal from "@/components/OperationResultModal";

type Settings = { is_enabled: boolean; message: string; updated_at: string; updated_by_line_user_id: string | null };
type Log = { admin_line_user_id: string; previous_is_enabled: boolean; new_is_enabled: boolean; previous_message: string; new_message: string; created_at: string };

export default function AdminMaintenancePage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [logs, setLogs] = useState<Log[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const headers = await getAdminAuthorizationHeaders();
      const response = await fetch("/api/admin/maintenance", { headers, cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "設定を読み込めませんでした。");
      setSettings(data.settings); setEnabled(data.settings.is_enabled); setMessage(data.settings.message); setLogs(data.logs ?? []);
    } catch (e) { setError(e instanceof Error ? e.message : "設定を読み込めませんでした。"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!window.confirm(enabled ? "メンテナンスを開始します。一般ユーザーの利用が停止されます。よろしいですか？" : "メンテナンスを解除します。よろしいですか？")) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const headers = await getAdminAuthorizationHeaders();
      const response = await fetch("/api/admin/maintenance", { method: "PUT", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ isEnabled: enabled, message }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "設定を保存できませんでした。");
      setNotice("");
      setOperationResult({ kind: "success", title: enabled ? "メンテナンスを開始しました" : "メンテナンスを解除しました", message: enabled ? "一般ユーザーの利用を停止しました。" : "一般ユーザーが利用できる状態に戻しました。" });
      await load();
    } catch (e) { const message = e instanceof Error ? e.message : "設定を保存できませんでした。"; setError(message); setOperationResult({ kind: "error", title: "設定を保存できませんでした", message }); }
    finally { setSaving(false); }
  };

  return <main className="mx-auto min-h-screen w-full max-w-4xl px-4 py-8">
    <a href="/admin/coins" className="text-sm font-semibold text-blue-700">← 管理画面に戻る</a>
    <h1 className="mt-5 text-2xl font-bold">全体メンテナンス管理</h1>
    <p className="mt-2 text-sm leading-6 text-slate-600">ONにすると、管理者画面・退会手続き・システム内部処理を除き、一般ユーザーの画面とAPI利用を停止します。</p>
    {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="mt-4 rounded-xl bg-green-50 p-3 text-sm text-green-700">{notice}</p>}
    <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    {loading ? <p className="mt-8">読み込み中…</p> : <section className="mt-6 rounded-2xl border bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-3 font-bold"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="h-5 w-5" />メンテナンスを有効にする</label>
        <span className={settings?.is_enabled ? "rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-800" : "rounded-full bg-emerald-100 px-3 py-1 text-sm font-bold text-emerald-800"}>{settings?.is_enabled ? "現在 ON" : "現在 OFF"}</span>
      </div>
      <label htmlFor="maintenance-message" className="mt-6 block text-sm font-bold">ユーザー向け案内文（最大1000文字）</label>
      <textarea id="maintenance-message" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={1000} rows={5} className="mt-2 w-full rounded-xl border p-3 text-sm leading-6" />
      <p className="mt-1 text-right text-xs text-slate-500">{message.length}/1000</p>
      <button type="button" onClick={() => void save()} disabled={saving || !message.trim()} className="mt-4 w-full rounded-xl bg-slate-900 px-5 py-3 font-bold text-white disabled:opacity-50">{saving ? "保存中…" : "設定を保存"}</button>
      {settings?.updated_at && <p className="mt-4 text-xs text-slate-500">最終更新：{new Date(settings.updated_at).toLocaleString("ja-JP")}</p>}
    </section>}
    <section className="mt-8">
      <h2 className="text-lg font-bold">変更履歴（直近30件）</h2>
      <div className="mt-3 space-y-3">{logs.map((log, i) => <article key={log.created_at + i} className="rounded-xl border bg-white p-4 text-sm">
        <p className="font-semibold">{log.new_is_enabled ? "メンテナンス開始" : "メンテナンス解除"} <span className="font-normal text-slate-500">— {new Date(log.created_at).toLocaleString("ja-JP")}</span></p>
        <p className="mt-1 text-slate-500">管理者LINE ID：{log.admin_line_user_id}</p>
      </article>)}</div>
    </section>
  </main>;
}
