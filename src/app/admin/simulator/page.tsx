
"use client";

import { useEffect, useState } from "react";
import {
  getAdminAuthorizationHeaders,
  recoverAdminLiffAfterUnauthorized,
  clearAdminLiffUnauthorizedRecovery,
} from "@/lib/admin-liff-auth";

type UserType = "performer" | "facility";
type SimulatorTab = "approval" | "performer" | "facility";
type AccountStatus = "unregistered" | "active" | "withdrawn";

type SimAccount = {
  userType: UserType;
  status: AccountStatus;
  registrationCount: number;
  coinBalance: number;
  name: string;
};

const initialAccounts: Record<UserType, SimAccount> = {
  performer: {
    userType: "performer",
    status: "unregistered",
    registrationCount: 0,
    coinBalance: 0,
    name: "テスト演奏者",
  },
  facility: {
    userType: "facility",
    status: "unregistered",
    registrationCount: 0,
    coinBalance: 0,
    name: "テスト施設",
  },
};

export default function AdminSimulatorPage() {
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const [userType, setUserType] = useState<UserType>("performer");
  const [accounts, setAccounts] = useState(initialAccounts);
  const [message, setMessage] = useState("");
  const [activeTab, setActiveTab] = useState<SimulatorTab>("approval");
  const [approvalTitle, setApprovalTitle] = useState("登録申請を受け付けました");
  const [approvalMessage, setApprovalMessage] = useState("現在、管理者による確認待ちです。承認されると、演奏マッチングの各機能をご利用いただけます");
  const [approvalNote, setApprovalNote] = useState("承認されるまでは、募集・応募・メッセージなどの通常機能は利用できません。この画面を閉じても申請状態は保持されます");
  const [savingLobbyContent, setSavingLobbyContent] = useState(false);
  const [lobbyContentLoaded, setLobbyContentLoaded] = useState(false);


  useEffect(() => {
    let cancelled = false;
    let redirecting = false;

    async function authenticate() {
      try {
        const headers = await getAdminAuthorizationHeaders();

        if (cancelled) return;

        const response = await fetch("/api/admin/simulator", {
          headers,
          cache: "no-store",
        });

        const data = await response.json().catch(() => ({}));

        if (cancelled) return;

        if (response.status === 401) {
          const recovered = recoverAdminLiffAfterUnauthorized();

          if (recovered) {
            redirecting = true;
            return;
          }

          setAuthorized(false);
          setError(
            "LINEの本人確認を更新できませんでした。LINEアプリから管理者画面を開き直してください。"
          );
          return;
        }

        if (!response.ok) {
          throw new Error(
            data.error || "管理者権限を確認できません。"
          );
        }

        clearAdminLiffUnauthorizedRecovery();
        setAuthorized(true);
        const contentResponse = await fetch("/api/lobby-content", { headers, cache: "no-store" });
        const contentData = await contentResponse.json().catch(() => ({}));
        if (contentResponse.ok && contentData.content) {
          setApprovalTitle(contentData.content.title ?? "");
          setApprovalMessage(contentData.content.message ?? "");
          setApprovalNote(contentData.content.note ?? "");
        } else {
          setError(contentData.error || "承認画面の文言を取得できませんでした。");
        }
        setLobbyContentLoaded(true);
        setError("");
      } catch (err) {
        if (!cancelled) {
          setAuthorized(false);
          setError(
            err instanceof Error
              ? err.message
              : "管理者認証に失敗しました。"
          );
        }
      } finally {
        if (!cancelled && !redirecting) {
          setChecking(false);
        }
      }
    }

    void authenticate();

    return () => {
      cancelled = true;
    };
  }, []);


  const saveLobbyContent = async () => {
    setSavingLobbyContent(true);
    setError("");
    try {
      const headers = await getAdminAuthorizationHeaders();
      const response = await fetch("/api/lobby-content", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ title: approvalTitle, message: approvalMessage, note: approvalNote }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "承認画面の文言を保存できませんでした。");
      setMessage("承認画面の文言を保存しました。実際の /lobby に反映されています。");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "保存に失敗しました。");
    } finally {
      setSavingLobbyContent(false);
    }
  };

  const activateRegistrationPreview = (
    event: React.SyntheticEvent<HTMLIFrameElement>,
    label: string
  ) => {
    const frameDocument = event.currentTarget.contentDocument;
    const form = frameDocument?.querySelector("form") as HTMLFormElement | null;
    if (!frameDocument || !form) return;

    form.removeAttribute("inert");
    form.addEventListener("submit", (submitEvent) => submitEvent.preventDefault(), true);

    const previewNotice = Array.from(frameDocument.querySelectorAll("div")).find(
      (element) => element.textContent?.trim() === "管理者向け表示プレビューです。入力・登録・LINE認証は行われません。"
    );
    previewNotice?.remove();

    let submitButton = form.querySelector<HTMLButtonElement>(`button[type="submit"]`);
    if (!submitButton) {
      submitButton = frameDocument.createElement("button");
      submitButton.type = "submit";
      form.lastElementChild?.appendChild(submitButton);
    }
    submitButton.disabled = true;
    submitButton.textContent = label;
    submitButton.className =
      "w-full rounded-2xl bg-gray-300 py-4 font-bold text-gray-500 cursor-not-allowed";
    submitButton.setAttribute("aria-disabled", "true");
  };

  const current = accounts[userType];

  const updateAccount = (next: SimAccount, text: string) => {
    setAccounts((previous) => ({
      ...previous,
      [userType]: next,
    }));
    setMessage(text);
  };

  const register = () => {
    if (current.status === "active") {
      setMessage("このテストアカウントは登録済みです。");
      return;
    }

    const firstRegistration = current.registrationCount === 0;
    const coins = firstRegistration
      ? userType === "performer"
        ? 100
        : 300
      : 0;

    updateAccount(
      {
        ...current,
        status: "active",
        registrationCount: current.registrationCount + 1,
        coinBalance: coins,
      },
      firstRegistration
        ? `初回登録を再現しました。${coins}コインを付与しました。`
        : "再登録を再現しました。コイン付与は0です。"
    );
  };

  const withdraw = () => {
    if (current.status !== "active") {
      setMessage("退会できる有効なテストアカウントがありません。");
      return;
    }

    updateAccount(
      {
        ...current,
        status: "withdrawn",
        coinBalance: 0,
      },
      "テストアカウントを退会状態にしました。実ユーザーには影響しません。"
    );
  };

  const reset = () => {
    setAccounts((previous) => ({
      ...previous,
      [userType]: { ...initialAccounts[userType] },
    }));
    setMessage("このテストアカウントを初期状態に戻しました。");
  };

  if (checking) {
    return (
      <main className="p-6">
        LINEとの接続・管理者権限を確認しています…
      </main>
    );
  }

  if (!authorized) {
    return (
      <main className="min-h-screen p-6">
        <h1 className="text-xl font-bold text-red-600">
          管理者専用ページ
        </h1>

        <p className="mt-3 whitespace-pre-wrap">
          {error || "アクセスできません。"}
        </p>

        <a className="underline mt-4 inline-block" href="/admin/coins">
          管理者メニューへ戻る
        </a>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50 p-4">
      <div className="max-w-xl mx-auto py-5">
        <a href="/admin/coins" className="text-sm underline">
          ← 管理者メニューへ戻る
        </a>

        <h1 className="text-2xl font-bold mt-5">
          登録・退会シミュレーター
        </h1>

        <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
          <p className="font-bold text-amber-900">
            テスト専用モード
          </p>
          <p className="text-sm text-amber-800 mt-1">
            操作は画面内だけで完結します。本番ユーザー、DB、コイン残高、
            LINE通知、決済には影響しません。再読み込みすると初期化されます。
          </p>
        </div>

        <div className="grid grid-cols-3 gap-2 mt-6" role="tablist" aria-label="シミュレーター画面">
          <button type="button" role="tab" aria-selected={activeTab === "approval"} onClick={() => { setActiveTab("approval"); setMessage(""); }} className={activeTab === "approval" ? "rounded-xl p-3 border text-sm font-bold bg-black text-white" : "rounded-xl p-3 border text-sm font-bold bg-white"}>承認画面</button>
          <button type="button" role="tab" aria-selected={activeTab === "performer"} onClick={() => { setActiveTab("performer"); setUserType("performer"); setMessage(""); }} className={activeTab === "performer" ? "rounded-xl p-3 border text-sm font-bold bg-black text-white" : "rounded-xl p-3 border text-sm font-bold bg-white"}>🎸 演奏者</button>
          <button type="button" role="tab" aria-selected={activeTab === "facility"} onClick={() => { setActiveTab("facility"); setUserType("facility"); setMessage(""); }} className={activeTab === "facility" ? "rounded-xl p-3 border text-sm font-bold bg-black text-white" : "rounded-xl p-3 border text-sm font-bold bg-white"}>🏢 施設</button>
        </div>
        <section className="mt-5 rounded-2xl border bg-white p-5">
            <h2 className="font-bold text-lg">承認待ち画面（/lobby）</h2>
            <p className="mt-1 text-xs text-gray-500">編集した文言は保存すると実際の /lobby に反映されます。</p>
            <label className="mt-4 block text-sm font-bold">見出し
              <input value={approvalTitle} onChange={(event) => setApprovalTitle(event.target.value)} className="mt-1 w-full rounded-xl border p-3 font-normal" />
            </label>
            <label className="mt-3 block text-sm font-bold">本文
              <textarea value={approvalMessage} onChange={(event) => setApprovalMessage(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border p-3 font-normal" />
            </label>
            <label className="mt-3 block text-sm font-bold">補足
              <textarea value={approvalNote} onChange={(event) => setApprovalNote(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border p-3 font-normal" />
            </label>
            <button type="button" onClick={saveLobbyContent} disabled={!lobbyContentLoaded || savingLobbyContent} className="mt-4 w-full rounded-xl bg-black p-3 font-bold text-white disabled:opacity-50">{savingLobbyContent ? "保存中…" : "承認画面の文言を保存する"}</button>
            <div className="mt-5 rounded-3xl border bg-gray-50 p-6 text-center">
              <div className="text-4xl">🎵</div>
              <h3 className="mt-4 text-xl font-bold">{approvalTitle || " "}</h3>
              <p className="mt-4 leading-relaxed text-gray-700 whitespace-pre-wrap">{approvalMessage}</p>
              <p className="mt-3 text-sm text-gray-500 whitespace-pre-wrap">{approvalNote}</p>
              <p className="mt-6 rounded-xl bg-gray-200 p-4 text-sm text-gray-600">承認状況を確認するボタン（実際の画面では操作できます）</p>
            </div>
          </section>
        {activeTab !== "approval" && <section className="bg-white rounded-2xl border p-5 mt-5">
          <h2 className="font-bold text-lg">
            {userType === "performer" ? "演奏者" : "施設"}
            テストアカウント
          </h2>

          <div className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-500">アカウント名</span>
              <strong>{current.name}</strong>
            </div>

            <div className="flex justify-between">
              <span className="text-gray-500">登録状態</span>
              <strong>
                {current.status === "unregistered"
                  ? "未登録"
                  : current.status === "active"
                    ? "登録中"
                    : "退会済み"}
              </strong>
            </div>

            <div className="flex justify-between">
              <span className="text-gray-500">登録回数</span>
              <strong>{current.registrationCount}回</strong>
            </div>

            <div className="flex justify-between">
              <span className="text-gray-500">コイン残高</span>
              <strong className="text-lg">
                {current.coinBalance} コイン
              </strong>
            </div>
          </div>



          <div className="grid grid-cols-1 gap-3 mt-4">
            <button
              onClick={register}
              disabled={current.status === "active"}
              className="rounded-xl bg-black text-white p-4 font-bold disabled:opacity-40"
            >
              {current.registrationCount === 0
                ? "初回登録を実行"
                : "再登録を実行"}
            </button>

            <button
              onClick={withdraw}
              disabled={current.status !== "active"}
              className="rounded-xl border border-red-300 text-red-700 p-4 font-bold disabled:opacity-40"
            >
              テストアカウントを退会
            </button>

            <button
              onClick={reset}
              className="rounded-xl border p-3 text-sm"
            >
              このテストアカウントを初期化
            </button>
          </div>
        </section>}
        <section className="mt-5 overflow-hidden rounded-2xl border bg-white">
          <div className="border-b p-4">
            <h2 className="font-bold">演奏者の新規登録画面</h2>
            <p className="mt-1 text-xs text-gray-500">実際の画面です。各項目は操作できますが、登録ボタンは無効です。</p>
          </div>
          <iframe
            title="演奏者の新規登録画面"
            src="/performer?simulatorPreview=1"
            onLoad={(event) => activateRegistrationPreview(event, "プロフィールを登録する（テスト不可）")}
            className="h-[1100px] w-full border-0"
          />
        </section>
        <section className="mt-5 overflow-hidden rounded-2xl border bg-white">
          <div className="border-b p-4">
            <h2 className="font-bold">施設の新規登録画面</h2>
            <p className="mt-1 text-xs text-gray-500">実際の画面です。各項目は操作できますが、登録ボタンは無効です。</p>
          </div>
          <iframe
            title="施設の新規登録画面"
            src="/facility?simulatorPreview=1"
            onLoad={(event) => activateRegistrationPreview(event, "施設プロフィールを登録する（テスト不可）")}
            className="h-[1100px] w-full border-0"
          />
        </section>
        {message && (
          <div className="mt-4 rounded-xl bg-blue-50 border border-blue-200 p-4 text-sm">
            {message}
          </div>
        )}

        <section className="mt-5 rounded-xl border bg-white p-4">
          <h2 className="font-bold">コイン付与ルール</h2>
          <ul className="text-sm mt-2 space-y-1 text-gray-600">
            <li>演奏者の初回登録：100コイン</li>
            <li>施設の初回登録：300コイン</li>
            <li>退会後の再登録：0コイン</li>
          </ul>
        </section>
      </div>
    </main>
  );
}
