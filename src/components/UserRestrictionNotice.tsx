"use client";
import { useEffect, useState } from "react";
import liff from "@line/liff";
type CurrentRestriction = { restriction_level?: "none" | "warning" | "partial" | "full"; reason?: string | null; expires_at?: string | null; is_active?: boolean };
const labels: Record<string, string> = { warning: "警告", partial: "一部機能の利用制限", full: "全面的な利用制限" };
export default function UserRestrictionNotice() {
  const [current, setCurrent] = useState<CurrentRestriction | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let token: string | null = null;
    const refresh = async () => {
      if (!token) return;
      try {
        const response = await fetch("/api/user-restrictions/status", { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json();
        if (!stopped) setCurrent(data.current ?? null);
      } catch (error) { console.error("利用制限状態の取得に失敗:", error instanceof Error ? error.name : "UNKNOWN"); }
    };
    const initialize = async () => {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) return;
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) return;
        token = liff.getAccessToken();
        await refresh();
        if (!stopped) timer = setInterval(() => void refresh(), 30000);
      } catch (error) { console.error("利用制限表示の初期化に失敗:", error instanceof Error ? error.name : "UNKNOWN"); }
    };
    void initialize();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => { stopped = true; if (timer) clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, []);
  if (!current?.is_active || !current.restriction_level || current.restriction_level === "none") return null;
  const expiry = current.expires_at ? new Date(current.expires_at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "期限の定めなし";
  return <div className="mb-3">
    <button type="button" onClick={() => setOpen(value => !value)} className="flex w-full items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-left text-amber-950 shadow-sm" aria-expanded={open}>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-600 text-lg font-black text-white">!</span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-bold">アカウントに{labels[current.restriction_level] ?? "お知らせ"}があります</span><span className="block text-xs">タップして内容を確認してください</span></span>
      <span aria-hidden="true">{open ? "▲" : "▼"}</span>
    </button>
    {open && <div className="mt-2 rounded-xl border border-amber-200 bg-white p-4 text-sm text-gray-800"><p className="font-bold">{labels[current.restriction_level] ?? "お知らせ"}</p><p className="mt-2 whitespace-pre-wrap">{current.reason || "管理者からのお知らせがあります。"}</p><p className="mt-2 text-xs text-gray-500">終了予定：{expiry}</p><p className="mt-2 text-xs text-gray-600">ご不明な点はお問い合わせから管理者へご連絡ください。</p></div>}
  </div>;
}
