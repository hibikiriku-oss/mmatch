"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import { requireLineIdToken } from "@/lib/require-line-id-token";

type Blocker = { id: string; title: string; description: string; href: string; category: string };

export default function WithdrawalPreflight({ onProceed, disabled, skipProxySession = false, maintenanceMode = false }: { onProceed: () => void; disabled?: boolean; skipProxySession?: boolean; maintenanceMode?: boolean }) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [blockers, setBlockers] = useState<Blocker[]>([]);
  const [checked, setChecked] = useState(false);

  const load = async () => {
    setLoading(true);
    setError("");
    setChecked(false);
    try {
      const headers: Record<string, string> = {};
      if (skipProxySession) {
        const token = requireLineIdToken(liff.getIDToken());
        headers.Authorization = `Bearer ${token}`;
      } else {
        const sessionResponse = await fetch("/api/proxy-operation/session", { cache: "no-store" });
        const session = await sessionResponse.json();
        if (!sessionResponse.ok) throw new Error(session.error || "代理操作状態を確認できませんでした");
        if (session.active !== true) {
          const token = requireLineIdToken(liff.getIDToken());
          headers.Authorization = `Bearer ${token}`;
        }
      }
      const response = await fetch("/api/account/withdrawal-preflight", { headers, cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "未処理項目を確認できませんでした");
      setBlockers(Array.isArray(data.blockers) ? data.blockers : []);
      setChecked(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "未処理項目を確認できませんでした");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  return (
    <div className="mt-4 space-y-3">
      <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="font-bold text-gray-900">退会前の未処理項目</p>
            <p className="mt-1 text-xs text-gray-500">退会前に必要な対応を確認します。</p>
          </div>
          <button type="button" onClick={() => void load()} disabled={loading || disabled} className="shrink-0 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold disabled:opacity-50">再確認</button>
        </div>
        {loading ? <p className="mt-4 text-sm text-gray-500">確認しています…</p> : null}
        {error ? <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3"><p className="text-sm text-red-700">{error}</p></div> : null}
        {!loading && checked && blockers.length > 0 ? (
          <div className="mt-4 space-y-2">
            <p className="text-sm font-bold text-red-700">{blockers.length}件の対応が必要です</p>
            {blockers.map((item, index) => (
              <div key={item.category + item.id + index} className="rounded-lg border border-gray-200 bg-white p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-gray-500">{item.category}</p>
                    <p className="mt-1 text-sm font-bold text-gray-900">{item.title}</p>
                    <p className="mt-1 text-xs leading-5 text-gray-600">{item.description}</p>
                  </div>
                  {maintenanceMode ? <span className="shrink-0 text-xs text-gray-500">メンテナンス解除後に対応できます</span> : <button type="button" onClick={() => router.push(item.href)} className="shrink-0 rounded-lg border border-gray-300 px-3 py-2 text-xs font-bold text-gray-800">対象を開く</button>}
                </div>
              </div>
            ))}
            <p className="text-xs leading-5 text-gray-500">対応後、「再確認」を押してください。退会時に自動キャンセルや自動返金は行われません。</p>
          </div>
        ) : null}
        {!loading && checked && blockers.length === 0 ? (
          <div className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3">
            <p className="text-sm font-bold text-green-800">確認できる未処理項目はありません</p>
            <p className="mt-1 text-xs leading-5 text-green-700">続行前にサーバー側でもう一度退会条件を確認します。</p>
          </div>
        ) : null}
      </div>
      <button type="button" onClick={onProceed} disabled={disabled || loading || !checked || blockers.length > 0 || !!error} className="w-full rounded-xl border border-red-300 bg-white p-4 font-bold text-red-700 disabled:cursor-not-allowed disabled:opacity-40">
        退会手続きへ進む
      </button>
    </div>
  );
}
