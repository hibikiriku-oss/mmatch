"use client";

import { useCallback, useEffect, useState } from "react";
import liff from "@line/liff";

type LobbyUser = { user_type: "performer" | "facility"; account_status: "active" | "pending_approval"; member_id?: string };
type LobbyContent = { title: string; message: string; note: string };
const defaultLobbyContent: LobbyContent = {
  title: "登録申請を受け付けました",
  message: "現在、管理者による確認待ちです。承認されると、演奏マッチングの各機能をご利用いただけます",
  note: "承認されるまでは、募集・応募・メッセージなどの通常機能は利用できません。この画面を閉じても申請状態は保持されます",
};

export default function LobbyPage() {
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [content, setContent] = useState<LobbyContent>(defaultLobbyContent);
  const [memberId, setMemberId] = useState("");

  const checkStatus = useCallback(async (idToken: string, showPendingMessage = false) => {
    setChecking(true); setError(""); setStatusMessage("");
    try {
      const response = await fetch("/api/users", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.user) throw new Error(data.error || "登録状態を確認できませんでした。");
      const user = data.user as LobbyUser;
      if (user.member_id) setMemberId(user.member_id);
      if (user.account_status === "active") {
        window.location.replace(user.user_type === "performer" ? "/performer" : "/facility");
        return;
      }
      if (user.account_status !== "pending_approval") throw new Error("このアカウントは現在利用できません。");
      if (showPendingMessage) setStatusMessage("承認準備中です。しばらくお待ちください。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "登録状態を確認できませんでした。");
    } finally { setChecking(false); setLoading(false); }
  }, []);

  useEffect(() => {
    let active = true;
    async function initialize() {
      try {
        const contentResponse = await fetch("/api/lobby-content", { cache: "no-store" });
        if (contentResponse.ok) {
          const contentData = await contentResponse.json().catch(() => ({}));
          if (active && contentData.content) setContent({ ...defaultLobbyContent, ...contentData.content });
        }
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LINEログインの設定がありません。");
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) { liff.login({ redirectUri: window.location.href }); return; }
        const idToken = liff.getIDToken();
        if (!idToken) throw new Error("LINEの本人確認情報を取得できません。");
        if (active) await checkStatus(idToken);
      } catch (e) {
        if (active) { setError(e instanceof Error ? e.message : "確認に失敗しました。"); setLoading(false); }
      }
    }
    void initialize();
    return () => { active = false; };
  }, [checkStatus]);

  const refresh = () => {
    const idToken = liff.getIDToken();
    if (idToken) void checkStatus(idToken, true);
    else setError("LINEの本人確認情報を取得できません。画面を再読み込みしてください。");
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
      <section className="w-full max-w-md rounded-3xl border bg-white p-7 text-center shadow-sm">
        <div className="text-4xl">🎵</div>
        <h1 className="mt-4 text-2xl font-bold">{content.title}</h1>
        <p className="mt-4 leading-relaxed text-gray-700 whitespace-pre-wrap">{content.message}</p>
        <p className="mt-3 text-sm text-gray-500 whitespace-pre-wrap">{content.note}</p>
        {memberId && (
          <div className="mt-5 rounded-xl border border-gray-200 bg-gray-50 p-4 text-left">
            <p className="text-xs font-semibold text-gray-500">あなたのメンバーID</p>
            <p className="mt-1 break-all text-xl font-bold tracking-wider text-gray-900">{memberId}</p>
            <p className="mt-1 text-xs text-gray-500">お問い合わせや今後の招待・優待などで使用する識別番号です。</p>
          </div>
        )}
        {statusMessage && <p role="status" aria-live="polite" className="mt-4 rounded-xl bg-blue-50 p-3 text-sm font-medium text-blue-800">{statusMessage}</p>}
        {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <button type="button" disabled={loading || checking} onClick={refresh} className="mt-6 w-full rounded-xl bg-black p-4 font-bold text-white disabled:opacity-50">
          {loading || checking ? "確認中…" : "承認状況を確認する"}
        </button>
      </section>
    </main>
  );
}
