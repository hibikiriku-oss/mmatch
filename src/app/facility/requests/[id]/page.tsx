"use client";

import { useEffect, useState } from "react";
import PublicMediaGallery from "@/components/PublicMediaGallery";
import OperationResultModal from "@/components/OperationResultModal";
import { useParams, useRouter } from "next/navigation";
import liff from "@line/liff";

type PerformanceRequest = {
  id: string;
  title: string;
  description: string | null;
  performance_date: string;
  application_deadline: string;
  start_time: string;
  end_time: string;
  area: string | null;
  venue_address?: string | null;
  instruments: string[];
  genres: string[];
  reward: number | null;
  participation_fee: number | null;
  status: "open" | "matched" | "closed";
  request_type: "performance" | "live" | "festival" | "session" | "rental";
  max_participants: number | null;
  min_participants: number | null;
  active_match_count: number;
};

type Match = {
  id: string;
  request_id: string;
  status: string;
  performance_status?: string;
};

function getJapanToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  return `${year}-${month}-${day}`;
}

function isApplicationDeadlineExpired(request: PerformanceRequest): boolean {
  return (
    request.status === "open" &&
    Boolean(request.application_deadline) &&
    request.application_deadline < getJapanToday()
  );
}

export default function FacilityRequestDetailPage() {
  const params = useParams();
  const router = useRouter();

  const requestId = params.id as string;

  const [request, setRequest] =
    useState<PerformanceRequest | null>(null);

  const [match, setMatch] =
    useState<Match | null>(null);

  const [loading, setLoading] =
    useState(true);

  const [error, setError] =
    useState("");

  const [cancelling, setCancelling] = useState(false);

  const [cancelMessage, setCancelMessage] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  useEffect(() => {
    async function initialize() {
      try {
        setLoading(true);
        setError("");

        const liffId =
          process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error(
            "NEXT_PUBLIC_LIFF_IDが設定されていません"
          );
        }

        await liff.init({
          liffId,
          withLoginOnExternalBrowser: true,
        });

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const idToken = liff.getIDToken();

        if (!idToken) {
          throw new Error(
            "LINEの本人確認情報を取得できません。再ログインしてください。"
          );
        }

        // 案件情報を取得
const response = await fetch(
  `/api/performance-requests/${requestId}`,
  {
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
    cache: "no-store",
  }
);

        const data =
          await response.json();

        if (!response.ok) {
          throw new Error(
            data.error ||
              "案件情報の取得に失敗しました"
          );
        }

        const loadedRequest =
          data.request as PerformanceRequest;

        setRequest(loadedRequest);

        // マッチング済みの場合は、
        // request_id から実際の match.id を取得する
        if (
          loadedRequest.status ===
          "matched"
        ) {

          const matchResponse =
            await fetch(
              "/api/facility/matches",
              {
                headers: {
                  Authorization: `Bearer ${idToken}`,
                },
                cache: "no-store",
              }
            );


          if (matchResponse.ok) {
            const matchData =
              await matchResponse.json();

            const matched =
              (
                matchData.matches || []
              ).find(
                (item: Match) =>
                  item.request_id ===
                    requestId &&
                  item.status ===
                    "active"
              );

            if (matched) {
              setMatch(matched);
            }
          }
        }
      } catch (err) {
        console.error(
          "案件詳細取得エラー:",
          err
        );

        setError(
          err instanceof Error
            ? err.message
            : "案件情報の取得に失敗しました"
        );
      } finally {
        setLoading(false);
      }
    }

    if (requestId) {
      initialize();
    }
  }, [requestId]);

async function handleCancelEvent() {
  if (!request || cancelling) {
    return;
  }

  const confirmed = window.confirm(
    "このイベント全体をキャンセルしますか？\n\n" +
      "成立済みのマッチングもキャンセルされ、対象の手数料が返金されます。\n" +
      "この操作は取り消せません。"
  );

  if (!confirmed) {
    return;
  }

  try {
    setCancelling(true);
    setCancelMessage("");

    const idToken = liff.getIDToken();

    if (!idToken) {
      throw new Error(
        "LINEの本人確認情報を取得できません。再ログインしてください。"
      );
    }

    const response = await fetch(
      `/api/facility/requests/${request.id}/cancel`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(
        data.error || "イベントのキャンセルに失敗しました"
      );
    }

    const refund = Number(data.refundAmount ?? 0);

    setCancelMessage(
      `キャンセルしました。返金額：${refund.toLocaleString()}コイン`
    );

    setOperationResult({ kind: "success", title: "イベントをキャンセルしました", message: `イベント全体をキャンセルしました。\n返金額：${refund.toLocaleString()}コイン` });
  } catch (err) {
    const message = err instanceof Error ? err.message : "キャンセルに失敗しました";
    setCancelMessage(message);
    setOperationResult({ kind: "error", title: "キャンセルできませんでした", message });
  } finally {
    setCancelling(false);
  }
}

  function formatDate(
    date: string
  ) {
    const [
      year,
      month,
      day,
    ] = date.split("-");

    return `${year}年${month}月${day}日`;
  }

  function formatTime(
    time: string
  ) {
    return time.slice(0, 5);
  }

  function getStatusLabel() {
    if (!request) {
      return "";
    }

    if (isApplicationDeadlineExpired(request)) {
      return "募集期限切れ";
    }

    switch (request.status) {
      case "open":
        return "募集中";

      case "matched":
        return "マッチング成立";

      case "closed":
        return "募集終了";

      default:
        return request.status;
    }
  }

  function getStatusClass() {
    if (!request) {
      return "";
    }

    if (isApplicationDeadlineExpired(request)) {
      return "bg-amber-100 text-amber-800";
    }

    switch (request.status) {
      case "open":
        return "bg-green-100 text-green-700";

      case "matched":
        return "bg-blue-100 text-blue-700";

      case "closed":
        return "bg-gray-100 text-gray-600";

      default:
        return "bg-gray-100 text-gray-600";
    }
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto px-4 py-6">

          <header className="pb-6">
            <p className="text-sm font-medium text-gray-500">
              案件管理
            </p>

            <h1 className="text-2xl font-bold text-gray-900 mt-1">
              📋 案件詳細
            </h1>
          </header>

          <div className="bg-white border border-gray-200 rounded-2xl p-8 text-center">
            <div className="text-3xl">
              📋
            </div>

            <p className="text-sm text-gray-500 mt-3">
              案件情報を読み込んでいます…
            </p>
          </div>

        </div>
      </main>
    );
  }

  if (error || !request) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto px-4 py-6">

          <button
            type="button"
            onClick={() =>
              router.push(
                "/facility/requests"
              )
            }
            className="text-sm text-gray-500 mb-5"
          >
            ← 自分の依頼へ戻る
          </button>

          <div className="bg-white border border-red-100 rounded-2xl p-6">

            <div className="text-3xl">
              ⚠️
            </div>

            <h1 className="text-xl font-bold text-gray-900 mt-3">
              案件を表示できません
            </h1>

            <p className="text-sm text-red-600 mt-3 leading-relaxed">
              {error ||
                "案件が見つかりませんでした"}
            </p>

            <button
              type="button"
              onClick={() =>
                router.push(
                  "/facility/requests"
                )
              }
              className="w-full mt-6 bg-black text-white rounded-xl py-3.5 font-bold"
            >
              自分の依頼へ戻る
            </button>

          </div>

        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 py-6">

        {/* ヘッダー */}
        <header className="pb-6">

          <button
            type="button"
            onClick={() =>
              router.push(
                "/facility/requests"
              )
            }
            className="text-sm text-gray-500 mb-4"
          >
            ← 自分の依頼へ戻る
          </button>

          <div className="flex items-start justify-between gap-3">

            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-500">
                案件管理
              </p>

              <h1 className="text-2xl font-bold text-gray-900 mt-1 break-words">
                📋 案件詳細
              </h1>
            </div>

            <span
              className={`shrink-0 text-xs font-bold rounded-full px-3 py-1.5 ${getStatusClass()}`}
            >
              {getStatusLabel()}
            </span>

          </div>

        </header>

      <PublicMediaGallery scopeType="performance_request" scopeId={requestId} title="募集画像" />

        {/* 案件概要 */}
        <section className="bg-white border border-gray-200 rounded-2xl p-5">

          <h2 className="text-xl font-bold text-gray-900">
            {request.title}
          </h2>

          <div className="mt-5 space-y-4">

            {/* 演奏日 */}
            <div>
              <p className="text-xs font-medium text-gray-400">
                演奏日
              </p>

              <p className="mt-1 font-bold text-gray-900">
                📅{" "}
                {formatDate(
                  request.performance_date
                )}
              </p>
            </div>

            {/* 募集期限 */}
            <div>
              <p className="text-xs font-medium text-gray-400">
                募集期限
              </p>

              <p className="mt-1 font-bold text-gray-900">
                ⏳{" "}
                {formatDate(
                  request.application_deadline
                )}
              </p>
            </div>

            {["live", "festival", "session"].includes(request.request_type) && (
              <div className="rounded-xl border border-blue-100 bg-blue-50 p-4">
                <p className="text-xs font-semibold text-blue-800">マッチング成立数（組単位）</p>
                <p className="mt-1 text-xl font-bold text-blue-900">
                  {request.active_match_count}組 / 最大{request.max_participants ?? "上限なし"}組
                </p>
                {request.min_participants != null && (
                  <p className="mt-1 text-sm font-semibold text-blue-900">
                    最低開催：{request.min_participants}組
                  </p>
                )}
                <p className="mt-1 text-xs leading-5 text-blue-800">
                  個人応募・バンド応募ともに、マッチング成立1件を1組として数えます。募集期限終了時に最低開催組数に達していない場合は中止されます。
                </p>
                <button type="button"
                  onClick={() => router.push(`/participant-management/performance_request/${encodeURIComponent(request.id)}?returnTo=${encodeURIComponent(`/facility/requests/${request.id}`)}`)}
                  className="mt-4 w-full rounded-xl border-2 border-blue-300 bg-white px-3 py-3 text-sm font-bold text-blue-800 shadow-sm hover:bg-blue-50">
                  👥 参加者リスト・当日QRチケット
                </button>
              </div>
            )}
            {request.request_type === "rental" && (
              <div className="rounded-xl border border-blue-100 bg-blue-50 p-4">
                <p className="text-sm font-bold text-blue-900">参加者管理</p>
                <button type="button"
                  onClick={() => router.push(`/participant-management/performance_request/${encodeURIComponent(request.id)}?returnTo=${encodeURIComponent(`/facility/requests/${request.id}`)}`)}
                  className="mt-3 w-full rounded-xl border-2 border-blue-300 bg-white px-3 py-3 text-sm font-bold text-blue-800 shadow-sm hover:bg-blue-50">
                  👥 参加者リスト・当日QRチケット
                </button>
              </div>
            )}

            {/* 演奏時間 */}
            <div>
              <p className="text-xs font-medium text-gray-400">
                演奏時間
              </p>

              <p className="mt-1 font-bold text-gray-900">
                🕐{" "}
                {formatTime(
                  request.start_time
                )}
                {" ～ "}
                {formatTime(
                  request.end_time
                )}
              </p>
            </div>

            {/* 開催場所 */}
            {(request.area || request.venue_address) && (
              <div>
                <p className="text-xs font-medium text-gray-400">
                  開催場所
                </p>

                {request.area && (
                  <p className="mt-1 font-medium text-gray-900">
                    📍 {request.area}
                  </p>
                )}
                {request.venue_address && (
                  <p className="mt-2 text-sm leading-6 text-gray-700">
                    {request.venue_address}
                  </p>
                )}
              </div>
            )}

            {/* 謝礼・参加費 */}
            <div>
              <p className="text-xs font-medium text-gray-400">
                {request.request_type === "session" ? "参加費" : "謝礼"}
              </p>
              <p className="mt-1 font-bold text-gray-900">
                {request.request_type === "session"
                  ? request.participation_fee == null
                    ? "未設定"
                    : request.participation_fee === 0
                      ? "無料"
                      : `🎟️ ${request.participation_fee.toLocaleString()}円`
                  : `💰 ${request.reward !== null && request.reward !== undefined && request.reward > 0
                      ? `${request.reward.toLocaleString()}円`
                      : "ボランティア"}`}
              </p>
            </div>

          </div>

        </section>

        {/* 希望する演奏 */}
        <section className="bg-white border border-gray-200 rounded-2xl p-5 mt-4">

          <h2 className="font-bold text-gray-900">
            🎵 希望する演奏
          </h2>

          {request.instruments?.length >
          0 ? (
            <div className="mt-4">
              <p className="text-xs font-medium text-gray-400">
                楽器
              </p>

              <div className="flex flex-wrap gap-2 mt-2">
                {request.instruments.map(
                  (instrument) => (
                    <span
                      key={instrument}
                      className="text-sm bg-gray-100 text-gray-700 rounded-full px-3 py-1.5"
                    >
                      🎵 {instrument}
                    </span>
                  )
                )}
              </div>
            </div>
          ) : null}

          {request.genres?.length >
          0 ? (
            <div className="mt-4">
              <p className="text-xs font-medium text-gray-400">
                ジャンル
              </p>

              <div className="flex flex-wrap gap-2 mt-2">
                {request.genres.map(
                  (genre) => (
                    <span
                      key={genre}
                      className="text-sm bg-gray-100 text-gray-700 rounded-full px-3 py-1.5"
                    >
                      🎼 {genre}
                    </span>
                  )
                )}
              </div>
            </div>
          ) : null}

          {request.instruments?.length ===
            0 &&
            request.genres?.length ===
              0 && (
              <p className="text-sm text-gray-400 mt-3">
                希望条件は設定されていません
              </p>
            )}

        </section>

        {/* 依頼内容 */}
        <section className="bg-white border border-gray-200 rounded-2xl p-5 mt-4">

          <h2 className="font-bold text-gray-900">
            📝 依頼内容
          </h2>

          {request.description ? (
            <p className="mt-4 text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">
              {request.description}
            </p>
          ) : (
            <p className="mt-4 text-sm text-gray-400">
              依頼内容は設定されていません
            </p>
          )}

        </section>

        {/* マッチング成立 */}
        {request.status ===
          "matched" && (
          <section className="bg-blue-50 border border-blue-100 rounded-2xl p-5 mt-4">

            <div className="flex items-start gap-3">

              <div className="text-2xl">
                🎉
              </div>

              <div className="flex-1">
                <h2 className="font-bold text-blue-900">
                  マッチング成立
                </h2>

                <p className="text-sm text-blue-700 mt-1 leading-relaxed">
                  この案件は演奏者とのマッチングが成立しています
                </p>

                {match ? (
                  <button
                    type="button"
                    onClick={() =>
                      router.push(
                        `/facility/matches/${match.id}`
                      )
                    }
                    className="w-full mt-4 bg-black text-white rounded-xl py-3.5 font-bold"
                  >
                    マッチング詳細を見る
                  </button>
                ) : (
                  <p className="text-xs text-blue-600 mt-3">
                    マッチング情報を確認しています…
                  </p>
                )}

              </div>

            </div>

          </section>
        )}

        {/* 応募者 */}
        {request.status ===
          "open" && (
          <section className="bg-white border border-gray-200 rounded-2xl p-5 mt-4">

            <div className="flex items-center justify-between gap-3">

              <div>
                <h2 className="font-bold text-gray-900">
                  👥 応募者
                </h2>

                <p className="text-xs text-gray-400 mt-1">
                  この案件に応募した演奏者を確認できます
                </p>
              </div>

            </div>

            <button
              type="button"
              onClick={() =>
                router.push(
                  `/facility/requests/${requestId}/applications`
                )
              }
              className="w-full mt-4 border border-gray-200 bg-gray-50 rounded-xl py-3.5 font-bold text-gray-800"
            >
              応募者一覧を見る
            </button>

          </section>
        )}



        {/* イベント全体のキャンセル */}
{["live", "festival", "session", "rental"].includes(
  request.request_type
) &&
  request.status !== "closed" && (
    <section className="mt-6 bg-red-50 border border-red-200 rounded-2xl p-5">
      <h2 className="font-bold text-red-800">
        ⚠️ イベント全体のキャンセル
      </h2>

      <p className="text-sm text-red-700 mt-2 leading-relaxed">
        成立済みのマッチングもキャンセルされます
        実行前に内容を確認してください
      </p>

      <button
        type="button"
        onClick={handleCancelEvent}
        disabled={cancelling}
        className="w-full mt-4 bg-red-600 text-white rounded-xl py-3.5 font-bold disabled:opacity-50"
      >
        {cancelling
          ? "キャンセル処理中…"
          : "イベント全体をキャンセル"}
      </button>

      {cancelMessage && (
        <p className="text-sm text-red-700 mt-3">
          {cancelMessage}
        </p>
      )}
    </section>
  )}

        {/* 編集 */}
        {request.status ===
          "open" && (
          <section className="mt-4">

            <button
              type="button"
              onClick={() =>
                router.push(
                  `/facility/requests/${requestId}/edit`
                )
              }
              className="w-full bg-black text-white rounded-2xl py-3.5 font-bold"
            >
              ✏️ 案件を編集する
            </button>

            <p className="text-xs text-gray-400 text-center mt-3">
              マッチング成立前の案件のみ編集できます
            </p>

          </section>
        )}

        {/* 戻る */}
        <button
          type="button"
          onClick={() =>
            router.push(
              "/facility/requests"
            )
          }
          className="w-full mt-5 bg-white border border-gray-200 rounded-2xl py-3.5 font-bold text-gray-700"
        >
          ← 自分の依頼へ戻る
        </button>

        <p className="text-center text-xs text-gray-400 py-5">
          演奏者と施設をつなぐ、演奏マッチング
        </p>

      </div>
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const succeeded = operationResult?.kind === "success"; setOperationResult(null); if (succeeded) { router.push("/facility/requests"); router.refresh(); } }} />
    </main>
  );
}