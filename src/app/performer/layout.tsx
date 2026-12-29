
"use client";

import { requireLineIdToken } from "@/lib/require-line-id-token";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import liff from "@line/liff";
import { initializeLiff } from "@/lib/liff-client";
import OperationResultModal from "@/components/OperationResultModal";

type ProxyTarget = {
  display_name: string | null;
  coin_balance: number;
};

export default function PerformerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();

  const [coinBalance, setCoinBalance] = useState<number | null>(null);
  const [coinLoading, setCoinLoading] = useState(true);
  const [proxyTarget, setProxyTarget] = useState<ProxyTarget | null>(null);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [stoppingProxy, setStoppingProxy] = useState(false);
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  // ホームには既存の残高表示があるため、通常利用時の共通表示は重複させない
  const isHome = pathname === "/performer/home";

  useEffect(() => {
    let cancelled = false;

    async function loadCoinBalance() {
      setCoinLoading(!isHome);
      setProxyError(null);

      try {
        // 必ず代理セッションを先に確認する
        const proxyResponse = await fetch(
          "/api/proxy-operation/session",
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          }
        );

        const proxyData = await proxyResponse.json();

        if (!proxyResponse.ok) {
          throw new Error(
            proxyData.error || "代理操作状態を確認できませんでした"
          );
        }

        if (proxyData.active) {
          if (proxyData.role !== "performer") {
            if (proxyData.role === "facility") {
              router.replace("/facility/home");
              return;
            }
            throw new Error("代理セッションの種別を確認できません");
          }

          if (!cancelled) {
            setProxyTarget({
              display_name:
                proxyData.target?.display_name ?? null,
              coin_balance: Number(
                proxyData.target?.coin_balance ?? 0
              ),
            });
            setCoinBalance(
              Number(proxyData.target?.coin_balance ?? 0)
            );
          }

          // 代理操作中は管理者のLINE認証で残高を取得しない
          return;
        }

        if (!cancelled) {
          setProxyTarget(null);
        }

        if (isHome) {
          return;
        }

        await initializeLiff();

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const response = await fetch("/api/coins/balance", {
          headers: {
            Authorization: `Bearer ${requireLineIdToken(
              liff.getIDToken()
            )}`,
          },
          cache: "no-store",
        });

        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            data.error || "コイン残高の取得に失敗しました"
          );
        }

        if (!cancelled) {
          setCoinBalance(Number(data.coinBalance ?? 0));
        }
      } catch (error) {
        console.error("共通コイン残高取得エラー:", error);

        if (!cancelled) {
          setCoinBalance(null);
          setProxyError(
            error instanceof Error
              ? error.message
              : "情報を取得できませんでした"
          );
        }
      } finally {
        if (!cancelled) {
          setCoinLoading(false);
        }
      }
    }

    void loadCoinBalance();

    return () => {
      cancelled = true;
    };
  }, [isHome, router]);

  async function handleStopProxy() {
    if (stoppingProxy) {
      return;
    }

    setStoppingProxy(true);
    setProxyError(null);

    try {
      const response = await fetch("/api/proxy-operation/stop", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          data.error || "代理操作を終了できませんでした"
        );
      }

      setOperationResult({ kind: "success", title: "代理操作を終了しました", message: "管理者メニューに戻ります。" });
    } catch (error) {
      console.error("代理操作終了エラー:", error);

      const message = error instanceof Error ? error.message : "代理操作を終了できませんでした";
      setProxyError(message);
      setOperationResult({ kind: "error", title: "代理操作を終了できませんでした", message });
    } finally {
      setStoppingProxy(false);
    }
  }

  return (
    <>
      {proxyTarget && (
        <div className="border-b border-amber-300 bg-amber-50 px-4 py-3">
          <div className="mx-auto flex max-w-md items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-bold text-amber-900">
                代理操作中
              </p>
              <p className="truncate text-xs text-amber-800">
                対象：
                {proxyTarget.display_name || "演奏者アカウント"}
              </p>
              <p className="text-xs text-amber-800">
                🪙 {proxyTarget.coin_balance.toLocaleString()} コイン
              </p>
            </div>

            <button
              type="button"
              onClick={handleStopProxy}
              disabled={stoppingProxy}
              className="shrink-0 rounded-lg bg-amber-700 px-3 py-2 text-sm font-bold text-white shadow-sm disabled:opacity-50"
            >
              {stoppingProxy ? "終了中..." : "代理操作を終了"}
            </button>
          </div>

          {proxyError && (
            <p className="mx-auto mt-2 max-w-md text-xs text-red-700">
              {proxyError}
            </p>
          )}
        </div>
      )}

      {!isHome && (
        <div className="bg-gray-50">
          <div className="mx-auto flex max-w-md justify-end px-4 pt-3">
            <button
              type="button"
              onClick={() => router.push("/coins/history")}
              className="rounded-full border border-amber-200 bg-white px-3 py-2 text-sm font-bold text-amber-600 shadow-sm active:bg-amber-50"
              aria-label="コイン履歴を開く"
            >
              🪙{" "}
              {coinLoading
                ? "..."
                : coinBalance === null
                  ? "--"
                  : coinBalance.toLocaleString()}
              コイン
            </button>
          </div>
        </div>
      )}

      {proxyError && !proxyTarget && (
        <div className="mx-auto max-w-md px-4 py-2 text-sm text-red-700">
          {proxyError}
        </div>
      )}

      {children}
      <OperationResultModal open={Boolean(operationResult)} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const succeeded = operationResult?.kind === "success"; setOperationResult(null); if (succeeded) { router.replace("/admin/coins"); router.refresh(); } }} />
    </>
  );
}
