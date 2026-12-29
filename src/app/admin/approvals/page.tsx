
"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  getAdminAuthorizationHeaders,
  recoverAdminLiffAfterUnauthorized,
  clearAdminLiffUnauthorizedRecovery,
} from "@/lib/admin-liff-auth";
import OperationResultModal from "@/components/OperationResultModal";

type PendingUser = {
  id: string;
  display_name: string | null;
  picture_url: string | null;
  user_type: "performer" | "facility";
  created_at: string;
};

export default function AdminApprovalsPage() {
  const [liffReady, setLiffReady] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [users, setUsers] = useState<PendingUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  const handleUnauthorized = useCallback(() => {
    const recovered = recoverAdminLiffAfterUnauthorized();

    if (recovered) {
      return;
    }

    setLiffReady(false);
    setError(
      "LINEの本人確認を更新できませんでした。LINEアプリから管理者画面を開き直してください。"
    );
  }, []);

  const load = useCallback(async () => {
    setAuthChecking(true);
    setLoading(true);
    setError("");

    try {
      const headers = await getAdminAuthorizationHeaders();

      setAuthChecking(false);

      const response = await fetch("/api/admin/users/approvals", {
        headers,
        cache: "no-store",
      });

      const data = await response.json().catch(() => ({}));

      if (response.status === 401) {
        handleUnauthorized();
        return;
      }

      if (!response.ok) {
        throw new Error(
          data.error || "承認待ち一覧を取得できませんでした。"
        );
      }

      clearAdminLiffUnauthorizedRecovery();
      setUsers(data.users ?? []);
      setLiffReady(true);
    } catch (e) {
      setLiffReady(false);
      setError(
        e instanceof Error
          ? e.message
          : "承認待ち一覧を取得できませんでした。"
      );
    } finally {
      setAuthChecking(false);
      setLoading(false);
    }
  }, [handleUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  const approve = async (user: PendingUser) => {
    if (!liffReady || savingId) return;

    const label = user.display_name || "名前未設定";

    if (
      !window.confirm(
        `${label} さん（${user.user_type === "performer" ? "演奏者" : "施設"}）の登録を承認しますか？`
      )
    ) {
      return;
    }

    setSavingId(user.id);
    setError("");
    setNotice("");

    try {
      const headers = await getAdminAuthorizationHeaders();

      const response = await fetch("/api/admin/users/approvals", {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ userId: user.id }),
        cache: "no-store",
      });

      const data = await response.json().catch(() => ({}));

      if (response.status === 401) {
        handleUnauthorized();
        return;
      }

      if (!response.ok) {
        throw new Error(data.error || "承認に失敗しました。");
      }

      clearAdminLiffUnauthorizedRecovery();
      setUsers((previous) =>
        previous.filter((item) => item.id !== user.id)
      );
      setNotice("");
      setOperationResult({ kind: "success", title: "登録を承認しました", message: `${label} さんがMMatchを利用できる状態になりました。` });
    } catch (e) {
      const message = e instanceof Error ? e.message : "承認に失敗しました。";
      setError(message);
      setOperationResult({ kind: "error", title: "登録を承認できませんでした", message });
    } finally {
      setSavingId("");
    }
  };

  return (
    <main className="min-h-screen bg-gray-50 p-4 sm:p-6">
      <div className="mx-auto max-w-3xl">
        <Link href="/admin/coins" className="text-sm text-gray-600">
          ← 管理者メニューへ戻る
        </Link>

        <header className="py-5">
          <p className="text-sm text-gray-500">ADMINISTRATION</p>
          <h1 className="mt-1 text-2xl font-bold">
            新規登録の承認
          </h1>
          <p className="mt-2 text-sm text-gray-600">
            承認されるまで、登録者はロビーで待機し、通常機能を利用できません
          </p>
        </header>

        {error && (
          <p
            role="alert"
            className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4 text-red-700"
          >
            {error}
          </p>
        )}

        {notice && (
          <p
            role="status"
            className="mb-4 rounded-xl border border-green-200 bg-green-50 p-4 text-green-800"
          >
            {notice}
          </p>
        )}
        <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />

        <div className="mb-4 flex items-center justify-between">
          <p className="font-bold">
            承認待ち：{users.length}件
          </p>

          <button
            type="button"
            disabled={!liffReady || loading}
            onClick={() => void load()}
            className="rounded-xl border bg-white px-4 py-2 text-sm font-bold disabled:opacity-50"
          >
            再読み込み
          </button>
        </div>

        {authChecking ? (
          <p className="py-10 text-center text-gray-500">
            LINEとの接続・管理者権限を確認しています…
          </p>
        ) : loading ? (
          <p className="py-10 text-center text-gray-500">
            承認待ち一覧を読み込んでいます…
          </p>
        ) : !liffReady ? (
          <div className="rounded-2xl border bg-white p-8 text-center">
            <p className="text-gray-600">
              管理者認証を確認できませんでした。
            </p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-4 rounded-xl bg-black px-5 py-3 font-bold text-white"
            >
              LINE接続を再試行
            </button>
          </div>
        ) : users.length === 0 ? (
          <div className="rounded-2xl border bg-white p-8 text-center text-gray-500">
            現在、承認待ちのユーザーはいません。
          </div>
        ) : (
          <div className="space-y-3">
            {users.map((user) => (
              <section
                key={user.id}
                className="rounded-2xl border bg-white p-5"
              >
                <div className="flex items-start gap-3">
                  {user.picture_url ? (
                    <img
                      src={user.picture_url}
                      alt=""
                      className="h-12 w-12 rounded-full object-cover"
                    />
                  ) : (
                    <div className="h-12 w-12 rounded-full bg-gray-100" />
                  )}

                  <div className="min-w-0 flex-1">
                    <p className="font-bold">
                      {user.display_name || "名前未設定"}
                    </p>

                    <p className="mt-1 text-sm text-gray-600">
                      {user.user_type === "performer"
                        ? "演奏者"
                        : "施設"}
                    </p>

                    <p className="mt-1 text-xs text-gray-400">
                      登録日時：
                      {new Date(user.created_at).toLocaleString("ja-JP")}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={savingId !== ""}
                  onClick={() => void approve(user)}
                  className="mt-4 w-full rounded-xl bg-black p-3 font-bold text-white disabled:opacity-50"
                >
                  {savingId === user.id
                    ? "承認中…"
                    : "このユーザーを承認して利用開始"}
                </button>
              </section>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
