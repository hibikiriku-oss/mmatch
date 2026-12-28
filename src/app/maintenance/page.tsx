"use client";

import { useEffect, useState } from "react";

export default function MaintenancePage() {
  const [message, setMessage] = useState("現在、メンテナンスを実施しています。しばらく時間をおいてから再度アクセスしてください。");

  useEffect(() => {
    let active = true;
    fetch("/api/maintenance/status", { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        if (active && typeof data?.message === "string") setMessage(data.message);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-5 py-12">
      <section className="w-full max-w-xl rounded-3xl bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 text-3xl" aria-hidden="true">🔧</div>
        <h1 className="text-2xl font-bold text-slate-900">MMatch メンテナンス中</h1>
        <p className="mt-5 whitespace-pre-wrap text-sm leading-7 text-slate-600">{message}</p>
        <p className="mt-6 text-xs text-slate-400">ご不便をおかけしますが、再開までしばらくお待ちください。</p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <a href="/withdrawal" className="inline-flex rounded-xl border border-slate-300 px-4 py-3 text-sm font-semibold text-slate-700">退会手続き</a>
          <a href="/admin/coins" className="inline-flex rounded-xl border border-slate-300 px-4 py-3 text-sm font-semibold text-slate-700">管理者メニューへ戻る</a>
        </div>
      </section>
    </main>
  );
}
