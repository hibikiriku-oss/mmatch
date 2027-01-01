"use client";

import { useEffect, useState } from "react";

type Props = { token: string; description?: string };

export default function MatchReminderSettings({ token, description = "マッチングした案件・レッスン当日にLINEでお知らせします。" }: Props) {
  const [enabled, setEnabled] = useState(true);
  const [reminderTime, setReminderTime] = useState("09:00");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!token) return;
    let alive = true;
    fetch("/api/me/match-reminder-settings", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "通知設定を取得できませんでした。");
      if (alive) {
        setEnabled(data.enabled !== false);
        setReminderTime(typeof data.reminderTime === "string" ? data.reminderTime : "09:00");
      }
    }).catch(error => {
      if (alive) setMessage(error instanceof Error ? error.message : "通知設定を取得できませんでした。");
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [token]);

  const save = async () => {
    if (!token || saving) return;
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/me/match-reminder-settings", {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, reminderTime }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "通知設定を保存できませんでした。");
      setEnabled(data.enabled);
      setReminderTime(data.reminderTime);
      setMessage("通知設定を保存しました。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "通知設定を保存できませんでした。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mb-5 rounded-2xl border border-gray-200 bg-white p-4">
      <h2 className="font-bold">当日のリマインド通知</h2>
      <p className="mt-1 text-sm text-gray-600">{description}</p>
      {loading ? <p className="mt-3 text-sm text-gray-500">通知設定を読み込み中…</p> : (
        <>
          <label className="mt-4 flex items-center gap-3 text-sm">
            <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} className="h-4 w-4" />
            リマインド通知を受け取る
          </label>
          <label className="mt-3 flex items-center justify-between gap-3 text-sm">
            <span>通知時刻（日本時間）</span>
            <input type="time" value={reminderTime} onChange={event => setReminderTime(event.target.value)} disabled={!enabled} className="rounded-lg border border-gray-300 px-3 py-2 disabled:opacity-50" />
          </label>
          <p className="mt-2 text-xs text-gray-500">設定時刻以降、15分間隔の確認処理で通知します。初期設定は午前9時です。</p>
          <button type="button" onClick={save} disabled={saving} className="mt-3 rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {saving ? "保存中…" : "通知設定を保存"}
          </button>
        </>
      )}
      {message && <p role="status" className="mt-2 text-sm text-gray-600">{message}</p>}
    </section>
  );
}
