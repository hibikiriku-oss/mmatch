"use client";

import { useEffect, useState } from "react";
import liff from "@line/liff";
import WithdrawalPreflight from "@/components/WithdrawalPreflight";
import OperationResultModal from "@/components/OperationResultModal";

export default function WithdrawalPage() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LINEログイン設定を確認できません。");
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }
        if (!liff.getIDToken()) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : "LINE認証に失敗しました。");
      } finally {
        if (active) setReady(true);
      }
    }
    void init();
    return () => { active = false; };
  }, []);

  async function withdraw() {
    if (busy) return;
    const ok = window.confirm("本当に退会しますか？\n\n未処理事項が残っている場合、退会は完了しません。退会処理による自動キャンセルや自動返金は行いません。\n完了済みの履歴やコイン取引記録は保持されます。\n\nこの操作を続けますか？");
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      const token = liff.getIDToken();
      if (!token) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
      const response = await fetch("/api/account/withdraw", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || data.message || "退会処理に失敗しました。");
      setOperationResult({ kind: "success", title: "退会手続きが完了しました", message: "ご利用ありがとうございました。" });
    } catch (e) {
      const message = e instanceof Error ? e.message : "退会処理に失敗しました。";
      setError(message);
      setOperationResult({ kind: "error", title: "退会処理に失敗しました", message });
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-8">
      <section className="mx-auto max-w-md rounded-3xl border border-gray-100 bg-white p-6 shadow-sm">
        <a href="/maintenance" className="text-sm font-bold text-gray-500">← メンテナンス画面に戻る</a>
        <h1 className="mt-6 text-2xl font-bold text-gray-900">退会手続き</h1>
        <p className="mt-3 text-sm leading-6 text-gray-600">メンテナンス中のため、通常のプロフィール編集や各種機能はご利用いただけません。退会前の未処理項目の確認と退会手続きのみ行えます。</p>
        {error ? <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}
        {ready && !error ? <WithdrawalPreflight onProceed={withdraw} disabled={busy} skipProxySession maintenanceMode /> : null}
        {!ready && !error ? <p className="mt-5 text-sm text-gray-500">LINE認証を確認しています…</p> : null}
        <p className="mt-5 text-xs leading-5 text-gray-500">管理者アカウントは退会できません。退会条件の最終確認はサーバー側でも行われます。</p>
        <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const succeeded = operationResult?.kind === "success"; setOperationResult(null); if (succeeded) window.location.replace("/"); }} />
      </section>
    </main>
  );
}
