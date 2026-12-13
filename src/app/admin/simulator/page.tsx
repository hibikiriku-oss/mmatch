
"use client";

import { useEffect, useState } from "react";
import {
  getAdminAuthorizationHeaders,
  recoverAdminLiffAfterUnauthorized,
  clearAdminLiffUnauthorizedRecovery,
} from "@/lib/admin-liff-auth";

type UserType = "performer" | "facility";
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
  const [showRegistrationPreview, setShowRegistrationPreview] =
    useState(false);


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

        <div className="grid grid-cols-2 gap-3 mt-6">
          <button
            onClick={() => {
              setUserType("performer");
              setMessage("");
            }}
            className={`rounded-xl p-4 border font-bold ${
              userType === "performer"
                ? "bg-black text-white"
                : "bg-white"
            }`}
          >
            🎸 演奏者
          </button>

          <button
            onClick={() => {
              setUserType("facility");
              setMessage("");
            }}
            className={`rounded-xl p-4 border font-bold ${
              userType === "facility"
                ? "bg-black text-white"
                : "bg-white"
            }`}
          >
            🏢 施設
          </button>
        </div>

        <section className="bg-white rounded-2xl border p-5 mt-5">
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

          <button
            onClick={() =>
              setShowRegistrationPreview((value) => !value)
            }
            className="w-full mt-6 rounded-xl border border-blue-300 bg-blue-50 p-3 font-bold text-blue-900"
          >
            {showRegistrationPreview
              ? "登録画面プレビューを閉じる"
              : "新規登録画面をプレビュー"}
          </button>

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
        </section>

        {showRegistrationPreview && (
          <section className="mt-5 rounded-2xl border bg-white p-5">
            <h2 className="text-lg font-bold">
              {userType === "performer"
                ? "演奏者の新規登録画面"
                : "施設の新規登録画面"}
            </h2>

            <p className="mt-2 text-xs text-amber-700">
              表示確認専用です。入力内容の保存・送信はできません。
            </p>

            {userType === "performer" ? (
              <div className="mt-4 space-y-4">
                <label className="block text-sm font-bold">
                  お名前
                  <input
                    disabled
                    placeholder="お名前を入力"
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                  />
                </label>

                <div className="text-sm font-bold">
                  プロフィール画像
                  <div className="mt-2 flex gap-2">
                    <button disabled className="rounded-lg border p-3 text-sm">
                      LINE画像
                    </button>
                    <button disabled className="rounded-lg border p-3 text-sm">
                      絵文字
                    </button>
                  </div>
                </div>

                <label className="block text-sm font-bold">
                  活動地域
                  <input
                    disabled
                    placeholder="例：三重県桑名市"
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                  />
                </label>

                <label className="block text-sm font-bold">
                  担当楽器
                  <input
                    disabled
                    placeholder="楽器を選択"
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                  />
                </label>

                <label className="block text-sm font-bold">
                  演奏ジャンル
                  <input
                    disabled
                    placeholder="ジャンルを選択"
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                  />
                </label>

                <label className="block text-sm font-bold">
                  演奏レベル
                  <select
                    disabled
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                  >
                    <option>ビギナー</option>
                    <option>アマチュア</option>
                    <option>プロ</option>
                  </select>
                </label>

                <label className="block text-sm font-bold">
                  自己紹介
                  <textarea
                    disabled
                    placeholder="自己紹介を入力"
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                    rows={4}
                  />
                </label>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                <label className="block text-sm font-bold">
                  施設名
                  <input
                    disabled
                    placeholder="施設名を入力"
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                  />
                </label>

                <div className="text-sm font-bold">
                  プロフィール画像
                  <div className="mt-2 flex gap-2">
                    <button disabled className="rounded-lg border p-3 text-sm">
                      LINE画像
                    </button>
                    <button disabled className="rounded-lg border p-3 text-sm">
                      絵文字
                    </button>
                  </div>
                </div>

                <label className="block text-sm font-bold">
                  施設の種類
                  <select
                    disabled
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                  >
                    <option>高齢者施設</option>
                    <option>介護施設</option>
                    <option>病院</option>
                    <option>障害者施設</option>
                    <option>学校</option>
                    <option>保育園・幼稚園</option>
                    <option>イベント会場</option>
                    <option>その他</option>
                  </select>
                </label>

                <label className="block text-sm font-bold">
                  住所
                  <input
                    disabled
                    placeholder="住所を入力"
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                  />
                </label>

                <label className="block text-sm font-bold">
                  施設紹介
                  <textarea
                    disabled
                    placeholder="施設の紹介を入力"
                    className="mt-1 w-full rounded-lg border p-3 font-normal"
                    rows={4}
                  />
                </label>
              </div>
            )}

            <p className="mt-4 rounded-lg bg-gray-50 p-3 text-xs text-gray-600">
              ※ 実際の登録画面の簡易プレビューです。入力・保存・登録処理は行いません。
            </p>
          </section>
        )}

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
