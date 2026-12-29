
"use client";

import { useCallback, useEffect, useState } from "react";
import OperationResultModal from "@/components/OperationResultModal";
import {
  getAdminAuthorizationHeaders,
  recoverAdminLiffAfterUnauthorized,
  clearAdminLiffUnauthorizedRecovery,
} from "@/lib/admin-liff-auth";

type Liability = {
  id: string;
  source_transaction_id: string;
  user_id: string;
  amount: number;
  reason: string;
  created_at: string;
};

async function adminFetch(url: string, init: RequestInit = {}) {
  const authHeaders = await getAdminAuthorizationHeaders();
  const headers = new Headers(init.headers);

  for (const [key, value] of Object.entries(authHeaders)) {
    headers.set(key, value);
  }

  const response = await fetch(url, {
    ...init,
    headers,
    cache: init.cache ?? "no-store",
  });

  if (response.status === 401) {
    recoverAdminLiffAfterUnauthorized();
  } else if (response.ok) {
    clearAdminLiffUnauthorizedRecovery();
  }

  return response;
}

export default function AdminCoinRefundLiabilitiesPanel({
  token: _token,
}: {
  token: string;
}) {
  const [items, setItems] = useState<Liability[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const all: Liability[] = [];
      let total = 0;

      for (let page = 1; page <= 100; page += 1) {
        const response = await adminFetch(
          `/api/admin/coin-refund-liabilities?page=${page}&pageSize=100`
        );

        const data = await response.json();

        if (!response.ok || !data.success) {
          throw new Error(
            data.error || "返金待ち一覧を取得できませんでした。"
          );
        }

        const batch = Array.isArray(data.items)
          ? (data.items as Liability[])
          : [];

        all.push(...batch);
        total = Number(data.total ?? all.length);

        if (all.length >= total || batch.length === 0) {
          break;
        }
      }

      if (all.length < total) {
        throw new Error(
          "返金待ち一覧が多いため全件取得できませんでした。ページを分けて確認してください。"
        );
      }

      setItems(all);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "返金待ち一覧を取得できませんでした。"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function settle(item: Liability) {
    const note = (notes[item.id] ?? "").trim();

    if (!note) {
      setError("精算記録を入力してください。");
      return;
    }

    if (
      !window.confirm(
        `${item.amount.toLocaleString("ja-JP")}コインを全額返金します。現在の残高に全額分の空きがあることを確認しましたか？`
      )
    ) {
      return;
    }

    setSavingId(item.id);
    setError("");
    setNotice("");

    let settled = false;
    try {
      const response = await adminFetch(
        `/api/admin/coin-refund-liabilities/${item.id}/settle`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ note }),
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(
          data.error || "返金債務を精算できませんでした。"
        );
      }

      settled = true;
      const message = `${item.amount.toLocaleString("ja-JP")}コインの返金債務を精算しました。`;
      setNotice(message);
      setOperationResult({ kind: "success", title: "返金債務を精算しました", message });

      setNotes((current) => ({
        ...current,
        [item.id]: "",
      }));

      try { await load(); } catch { setOperationResult((current) => current ? { ...current, message: current.message + "\\n精算後の一覧更新に失敗しました。画面を再読み込みして確認してください。" } : current); }
    } catch (e) {
      const detail = e instanceof Error ? e.message : "返金債務を精算できませんでした。";
      const message = settled ? `返金債務の精算処理は完了しましたが、後続処理で問題が発生しました。詳細：${detail}` : detail;
      setError(settled ? "" : message);
      setOperationResult({ kind: settled ? "success" : "error", title: settled ? "精算処理は完了しました" : "返金債務を精算できませんでした", message });
    } finally {
      setSavingId("");
    }
  }

  return (
    <section className="rounded-2xl bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">残高上限による返金待ち</h2>
          <p className="mt-1 text-xs leading-5 text-gray-500">
            キャンセルは完了済みですが、残高上限のため未反映の内部コイン返金です。残高に全額分の空きができた場合のみ精算してください。
          </p>
        </div>

        <button
          type="button"
          onClick={() => void load()}
          disabled={loading || !!savingId}
          className="rounded-xl border px-3 py-2 text-sm font-bold"
        >
          再読み込み
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      {notice && (
        <p
          role="status"
          className="mt-3 rounded-xl bg-green-50 p-3 text-sm text-green-800"
        >
          {notice}
        </p>
      )}

      {loading ? (
        <p className="mt-4 text-sm text-gray-500">読み込み中…</p>
      ) : items.length === 0 ? (
        <p className="mt-4 rounded-xl bg-gray-50 p-4 text-sm text-gray-500">
          返金待ちはありません。
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {items.map((item) => (
            <article key={item.id} className="rounded-xl border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <strong>
                  {item.amount.toLocaleString("ja-JP")}コイン
                </strong>
                <span className="text-xs text-amber-700">
                  返金待ち・未反映
                </span>
              </div>

              <p className="mt-1 break-all text-xs text-gray-500">
                ユーザー：{item.user_id}
              </p>

              <p className="mt-1 text-sm">{item.reason}</p>

              <p className="mt-1 break-all text-xs text-gray-400">
                返金債務ID：{item.id}
              </p>

              <label className="mt-3 block text-xs font-bold">
                精算記録（必須）
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={notes[item.id] ?? ""}
                  onChange={(event) =>
                    setNotes((current) => ({
                      ...current,
                      [item.id]: event.target.value,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
                  placeholder="残高上限解消・精算確認の記録"
                />
              </label>

              <button
                type="button"
                onClick={() => void settle(item)}
                disabled={!!savingId}
                className="mt-2 rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-50"
              >
                {savingId === item.id
                  ? "精算中…"
                  : "全額返金を精算"}
              </button>
            </article>
          ))}
        </div>
      )}
      <OperationResultModal open={Boolean(operationResult)} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </section>
  );
}
