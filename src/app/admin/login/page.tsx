"use client";

import { useEffect, useState } from "react";
import liff from "@line/liff";

export default function AdminLoginPage() {
  const [message, setMessage] = useState("管理者本人であることを確認しています…");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function authenticate() {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LINEの設定が見つかりません。");

        await liff.init({ liffId });
        if (cancelled) return;

        if (!liff.isLoggedIn()) {
          if (!liff.isInClient()) {
            liff.login({ redirectUri: window.location.href });
            return;
          }
          throw new Error("LINEログインを確認できません。LINEミニアプリから開き直してください。");
        }

        const idToken = liff.getIDToken();
        if (!idToken) throw new Error("LINEの本人確認情報を取得できません。");

        const response = await fetch("/api/admin/account/roles", {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        if (cancelled) return;

        if (response.status === 401 || response.status === 403 || response.status === 404) {
          throw new Error("このLINEアカウントは管理者として認証されませんでした。");
        }
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || "管理者権限を確認できませんでした。");
        }

        setMessage("認証しました。管理者画面へ移動します…");
        window.location.replace("/admin/coins");
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "管理者認証に失敗しました。");
          setMessage("");
        }
      }
    }

    void authenticate();
    return () => { cancelled = true; };
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-5 py-12">
      <section className="w-full max-w-lg rounded-3xl bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-bold text-slate-900">管理者ログイン</h1>
        {message && <p className="mt-5 text-sm text-slate-600">{message}</p>}
        {error && <p role="alert" className="mt-5 rounded-xl bg-red-50 p-4 text-sm text-red-700">{error}</p>}
        {error && <a href="/maintenance" className="mt-6 inline-flex rounded-xl border px-4 py-3 text-sm font-semibold text-slate-700">メンテナンス画面へ戻る</a>}
      </section>
    </main>
  );
}
