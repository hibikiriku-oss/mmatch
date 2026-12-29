"use client";

import { useCallback, useEffect, useState } from "react";
import { getAdminAuthorizationHeaders } from "@/lib/admin-liff-auth";
import OperationResultModal from "@/components/OperationResultModal";

type Usage = {
  weeklyLimit: number;
  enabled: boolean;
  currentViews: number;
  weekStart: string;
  updatedAt: string | null;
};

export default function AdminMapUsagePage() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [limit, setLimit] = useState("500");
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const headers = await getAdminAuthorizationHeaders();
      const response = await fetch("/api/admin/map-usage", { headers, cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || "利用状況を取得できませんでした。");
      setUsage(data.usage);
      setLimit(String(data.usage.weeklyLimit));
      setEnabled(Boolean(data.usage.enabled));
    } catch (err) {
      setError(err instanceof Error ? err.message : "利用状況を取得できませんでした。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function save() {
    const weeklyLimit = Number(limit);
    if (!Number.isSafeInteger(weeklyLimit) || weeklyLimit < 1 || weeklyLimit > 100000) {
      setError("週次上限は1〜100,000回の整数で入力してください。");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const headers = await getAdminAuthorizationHeaders();
      const response = await fetch("/api/admin/map-usage", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ weeklyLimit, enabled }),
        cache: "no-store",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || "設定を保存できませんでした。");
      setUsage(data.usage);
      setLimit(String(data.usage.weeklyLimit));
      setEnabled(Boolean(data.usage.enabled));
      const message = data.message || "設定を保存しました。";
      setNotice(message);
      setOperationResult({ kind: "success", title: "地図利用制限を保存しました", message });
    } catch (err) {
      const message = err instanceof Error ? err.message : "設定を保存できませんでした。";
      setError(message);
      setOperationResult({ kind: "error", title: "地図利用制限を保存できませんでした", message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 p-4 sm:p-6">
      <div className="mx-auto max-w-xl">
        <a href="/admin/coins" className="text-sm font-bold text-blue-700">← 管理者メニューへ戻る</a>
        <h1 className="mt-4 text-2xl font-bold">地図利用制限</h1>
        <p className="mt-2 text-sm text-gray-600">地図画面の週次表示回数を制限します。週の切り替えは日本時間の毎週月曜日 0:00 です。</p>

        {loading ? <p className="mt-6">読み込み中…</p> : (
          <>
            {usage && (
              <section className="mt-5 rounded-2xl bg-white p-5 shadow-sm">
                <h2 className="font-bold">今週の利用状況</h2>
                <p className="mt-3 text-2xl font-bold tabular-nums">{usage.currentViews.toLocaleString()} / {usage.weeklyLimit.toLocaleString()} 回</p>
                <p className="mt-1 text-sm text-gray-500">週開始日：{usage.weekStart}</p>
                <div className="mt-3 h-3 overflow-hidden rounded-full bg-gray-100">
                  <div className="h-full rounded-full bg-blue-600" style={{ width: `${Math.min(100, usage.currentViews / Math.max(1, usage.weeklyLimit) * 100)}%` }} />
                </div>
              </section>
            )}

            <section className="mt-4 space-y-4 rounded-2xl bg-white p-5 shadow-sm">
              <label className="block">
                <span className="mb-2 block text-sm font-bold">週次の地図表示上限（回）</span>
                <input type="number" min={1} max={100000} step={1} value={limit}
                  onChange={(event) => setLimit(event.target.value)}
                  className="w-full rounded-xl border border-gray-300 p-3" />
              </label>
              <label className="flex items-center gap-3 text-sm font-bold">
                <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
                地図表示を有効にする
              </label>
              <p className="text-xs text-gray-500">チェックを外すと地図表示を直ちに停止します。チェックを入れると週次上限の範囲内で利用できます。</p>
              <button type="button" onClick={() => void save()} disabled={saving}
                className="w-full rounded-xl bg-black px-4 py-3 font-bold text-white disabled:opacity-50">
                {saving ? "保存中…" : "設定を保存"}
              </button>
            </section>
          </>
        )}

        {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="mt-4 rounded-xl bg-green-50 p-3 text-sm text-green-700">{notice}</p>}
      </div>
      <OperationResultModal open={Boolean(operationResult)} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </main>
  );
}
