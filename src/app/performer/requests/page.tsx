"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import PerformerOfferTabs from "@/components/PerformerOfferTabs";

type Facility = {
  name: string;
  facility_type: string;
};

type RequestType = "performance" | "event" | "rental";

type PerformanceRequest = {
  id: string;
  title: string;
  description: string | null;
  performance_date: string;
  start_time: string;
  end_time: string;
  area: string | null;
  venue_address: string | null;
  instruments: string[];
  genres: string[];
  reward: number | null;
  request_type: string;
  max_participants: number | null;
  min_participants: number | null;
  participation_fee: number | null;
  rental_fee: number | null;
  status: string;
  created_at: string;
  facilities: Facility | null;
  application_status: string | null;
};

type FilterOptions = {
  areas: string[];
  instruments: string[];
  genres: string[];
};

const PAGE_SIZE = 10;

const EMPTY_OPTIONS: FilterOptions = {
  areas: [],
  instruments: [],
  genres: [],
};

const REQUEST_TYPE_LABELS: Record<string, string> = {
  performance: "オファー",
  live: "イベント募集",
  festival: "イベント募集",
  session: "セッション募集",
  rental: "施設レンタル",
};

export default function PerformerRequestsPage() {
  const router = useRouter();

  const [requests, setRequests] = useState<PerformanceRequest[]>([]);
  const [filterOptions, setFilterOptions] =
    useState<FilterOptions>(EMPTY_OPTIONS);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [lineUserId, setLineUserId] = useState("");
  const [proxyMode, setProxyMode] = useState(false);
  const [proxyStopping, setProxyStopping] = useState(false);

  const [requestType, setRequestType] =
    useState<RequestType>("performance");
  const [fixedType, setFixedType] = useState(false);
  const [typeInitialized, setTypeInitialized] = useState(false);

  const [keyword, setKeyword] = useState("");
  const [debouncedKeyword, setDebouncedKeyword] = useState("");
  const [instrumentFilter, setInstrumentFilter] = useState("");
  const [genreFilter, setGenreFilter] = useState("");
  const [minParticipantFilter, setMinParticipantFilter] = useState("");
  const [maxParticipantFilter, setMaxParticipantFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [dateType, setDateType] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [timePreset, setTimePreset] = useState("");
  const [timeStart, setTimeStart] = useState("");
  const [timeEnd, setTimeEnd] = useState("");
  const [rewardOnly, setRewardOnly] = useState(false);

  const [page, setPage] = useState(1);
  const [sort, setSort] = useState("newest");
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);

  useEffect(() => {
    const applyRouteType = (value: string | null) => {
      if (value === "performance" || value === "event" || value === "rental") {
        setRequestType(value);
        setFixedType(true);
        setPage(1);
        setLoading(true);
        setError("");
      } else {
        setFixedType(false);
      }
      setTypeInitialized(true);
    };

    applyRouteType(new URLSearchParams(window.location.search).get("type"));

    const handleOfferTabChange = (event: Event) => {
      const customEvent = event as CustomEvent<{ type: string }>;
      applyRouteType(customEvent.detail?.type ?? null);
    };
    const handlePopState = () => {
      applyRouteType(new URLSearchParams(window.location.search).get("type"));
    };

    window.addEventListener("performer-offer-tab-change", handleOfferTabChange);
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("performer-offer-tab-change", handleOfferTabChange);
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function initializeAuth() {
      try {
        const proxyResponse = await fetch("/api/proxy-operation/session", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });

        if (!proxyResponse.ok) {
          throw new Error("操作セッションの確認に失敗しました");
        }

        const proxyData = await proxyResponse.json();

        if (proxyData.active) {
          if (proxyData.role !== "performer") {
            throw new Error("演奏者アカウントの代理操作ではありません");
          }

          if (!cancelled) {
            setProxyMode(true);
            setLineUserId("proxy-operation");
          }
          return;
        }

        await liff.init({
          liffId: process.env.NEXT_PUBLIC_LIFF_ID!,
        });

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const profile = await liff.getProfile();

        if (!cancelled) {
          setLineUserId(profile.userId);
        }
      } catch (error) {
        console.error("認証情報の取得エラー:", error);

        if (!cancelled) {
          setError(
            error instanceof Error
              ? error.message
              : "ログイン情報を取得できませんでした。"
          );
          setLoading(false);
        }
      }
    }

    initializeAuth();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function fetchFilterOptions() {
      try {
        const response = await fetch("/api/performance-requests/options");
        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            data.error || "絞り込み候補の取得に失敗しました"
          );
        }

        if (cancelled) return;

        setFilterOptions({
          areas: Array.isArray(data.areas) ? data.areas : [],
          instruments: Array.isArray(data.instruments)
            ? data.instruments
            : [],
          genres: Array.isArray(data.genres) ? data.genres : [],
        });
      } catch (error) {
        if (!cancelled) {
          console.error("絞り込み候補取得エラー:", error);
        }
      }
    }

    fetchFilterOptions();

    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    if ((!lineUserId && !proxyMode) || !typeInitialized) return;

    let cancelled = false;

    async function fetchRequests() {
      setError("");

      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: String(PAGE_SIZE),
          sort,
          requestType,
          keyword: debouncedKeyword.trim(),
          instrument: instrumentFilter,
          genre: genreFilter,
          minParticipants: minParticipantFilter,
          maxParticipants: maxParticipantFilter,
          date: dateFilter,
          dateType,
          dateFrom,
          dateTo,
          timePreset:
            timePreset === "custom" ? "" : timePreset,
          timeStart:
            timePreset === "custom" ? timeStart : "",
          timeEnd:
            timePreset === "custom" ? timeEnd : "",
          rewardOnly: String(
            requestType === "performance" && rewardOnly
          ),
        });

        const response = await fetch(
          `/api/performance-requests?${params.toString()}`,
          {
}
        );

        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "案件の取得に失敗しました");
        }

        if (cancelled) return;

        setRequests(Array.isArray(data.requests) ? data.requests : []);
        setTotal(data.total || 0);
        setTotalPages(data.totalPages || 0);
      } catch (error) {
        if (cancelled) return;

        console.error("案件取得エラー:", error);

        setError(
          error instanceof Error
            ? error.message
            : "案件の取得に失敗しました"
        );
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    fetchRequests();

    return () => {
      cancelled = true;
    };
  }, [
    lineUserId,
    proxyMode,
    typeInitialized,
    requestType,
    page,
    sort,
    debouncedKeyword,
    instrumentFilter,
    genreFilter,
    minParticipantFilter,
    maxParticipantFilter,
    dateFilter,
    dateType,
    dateFrom,
    dateTo,
    timePreset,
    timeStart,
    timeEnd,
    rewardOnly,
    reloadKey,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedKeyword(keyword);
    }, 400);

    return () => window.clearTimeout(timer);
  }, [keyword]);

  const areas = Array.from(
    new Set([
      ...filterOptions.areas,
      ...requests
        .map((request) => request.area)
        .filter((value): value is string => Boolean(value)),
    ])
  ).sort((a, b) => a.localeCompare(b, "ja"));

  const instruments = Array.from(
    new Set([
      ...filterOptions.instruments,
      ...requests.flatMap((request) => request.instruments || []),
    ])
  ).sort((a, b) => a.localeCompare(b, "ja"));

  const genres = Array.from(
    new Set([
      ...filterOptions.genres,
      ...requests.flatMap((request) => request.genres || []),
    ])
  ).sort((a, b) => a.localeCompare(b, "ja"));

  const updateFilter = (callback: () => void) => {
    callback();
    setPage(1);
  };

  const changeRequestType = (nextType: RequestType) => {
    setRequestType(nextType);
    setPage(1);
    setLoading(true);
    setError("");
  };

  const clearFilters = () => {
    setKeyword("");
    setDebouncedKeyword("");
    setInstrumentFilter("");
    setGenreFilter("");
    setMinParticipantFilter("");
    setMaxParticipantFilter("");
    setDateFilter("");
    setDateType("");
    setDateFrom("");
    setDateTo("");
    setTimePreset("");
    setTimeStart("");
    setTimeEnd("");
    setRewardOnly(false);
    setPage(1);
  };

  const goToPage = (nextPage: number) => {
    if (nextPage < 1 || nextPage > totalPages) return;

    setPage(nextPage);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const retry = () => {
    setLoading(true);
    setPage(1);
    setReloadKey((current) => current + 1);
  };

  const pageTitle =
    requestType === "performance"
      ? "🔎 オファーを探す"
      : requestType === "event"
        ? "🔎 オファーを探す"
        : requestType === "rental"
          ? "🏠 レンタル募集を探す"
          : "🎪 イベント・レンタル募集";

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="mx-auto min-h-screen max-w-md px-4 py-5">
          <button
            type="button"
            onClick={() => router.push("/performer/home?menu=offers")}
            className="py-2 text-sm text-gray-500"
          >
            ← 各種オファーに戻る
          </button>
          {requestType !== "rental" && <PerformerOfferTabs activeTab={requestType === "event" ? "events" : "requests"} />}
          <h1 className="mt-4 text-2xl font-bold text-gray-900">
            {pageTitle}
          </h1>
          <div className="mt-6 rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm">
            <div className="text-3xl">🎵</div>
            <p className="mt-3 text-sm text-gray-500">
              募集を読み込んでいます…
            </p>
          </div>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="mx-auto min-h-screen max-w-md px-4 py-5">
          <button
            type="button"
            onClick={() => router.push("/performer/home?menu=offers")}
            className="py-2 text-sm text-gray-500"
          >
            ← 各種オファーに戻る
          </button>
          {requestType !== "rental" && <PerformerOfferTabs activeTab={requestType === "event" ? "events" : "requests"} />}
          <h1 className="mt-4 text-2xl font-bold text-gray-900">
            {pageTitle}
          </h1>

          {requestType !== "rental" && <div className={`mt-5 grid grid-cols-2 gap-2 ${fixedType ? "hidden" : ""}`}>
            <button
              type="button"
              onClick={() => changeRequestType("performance")}
              className={`rounded-xl border px-3 py-3 text-sm font-semibold ${
                requestType === "performance"
                  ? "border-blue-600 bg-blue-600 text-white"
                  : "border-gray-200 bg-white text-gray-600"
              }`}
            >
              🎵 演奏案件
            </button>
            <button
              type="button"
              onClick={() => changeRequestType("event")}
              className={`rounded-xl border px-3 py-3 text-sm font-semibold ${
                requestType === "event"
                  ? "border-blue-600 bg-blue-600 text-white"
                  : "border-gray-200 bg-white text-gray-600"
              }`}
            >
              🎪 イベント・レンタル
            </button>
          </div>}

          <div className="mt-6 rounded-2xl border border-red-200 bg-red-50 p-5">
            <p className="text-sm text-red-600">{error}</p>
          </div>
          <button
            type="button"
            onClick={retry}
            className="mt-4 w-full rounded-2xl border border-gray-200 bg-white px-5 py-4 text-sm font-semibold text-gray-700"
          >
            再読み込み
          </button>
        </div>
      </main>
    );
  }

  const firstItem = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const lastItem = Math.min(page * PAGE_SIZE, total);

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="mx-auto min-h-screen max-w-md px-4 py-5">
        <header>
          <button
            type="button"
            onClick={() => router.push("/performer/home?menu=offers")}
            className="py-2 text-sm text-gray-500"
          >
            ← 各種オファーに戻る
          </button>
          {requestType !== "rental" && <PerformerOfferTabs activeTab={requestType === "event" ? "events" : "requests"} />}

          <div className="mt-4 flex items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold text-gray-900">
                {pageTitle}
              </h1>
              <p className="mt-2 text-sm leading-6 text-gray-500">
                {requestType === "performance"
                  ? "自分に合ったオファーを探せます"
                  : requestType === "event"
                    ? "他の演奏者と一緒に参加できるイベント・セッションを探せます"
                    : requestType === "rental"
                      ? "利用可能な施設や場所、楽器レンタルの募集などが探せます"
                      : "利用可能な施設や場所、楽器レンタルの募集などが探せます"}
              </p>
            </div>
            <div className="shrink-0 rounded-full border border-gray-200 bg-white px-3 py-1.5">
              <span className="font-bold text-gray-900">{total}</span>
              <span className="ml-1 text-xs text-gray-500">件</span>
            </div>
          </div>
        </header>

        {requestType !== "rental" && <div className={`mt-5 grid grid-cols-2 gap-2 ${fixedType ? "hidden" : ""}`}>
          <button
            type="button"
            onClick={() => changeRequestType("performance")}
            className={`rounded-xl border px-3 py-3 text-sm font-semibold transition ${
              requestType === "performance"
                ? "border-blue-600 bg-blue-600 text-white"
                : "border-gray-200 bg-white text-gray-600"
            }`}
          >
            🎵 演奏案件
          </button>
          <button
            type="button"
            onClick={() => changeRequestType("event")}
            className={`rounded-xl border px-3 py-3 text-sm font-semibold transition ${
              requestType === "event"
                ? "border-blue-600 bg-blue-600 text-white"
                : "border-gray-200 bg-white text-gray-600"
            }`}
          >
            🎪 イベント・レンタル
          </button>
        </div>}

        <section className="mt-6 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-gray-900">
                🔎 募集を絞り込む
              </h2>
              <p className="mt-1 text-xs text-gray-500">
                条件を指定して検索できます。
              </p>
            </div>
            <button
              type="button"
              onClick={clearFilters}
              className="shrink-0 text-xs text-gray-500 underline underline-offset-2"
            >
              クリア
            </button>
          </div>

          <div className="mt-5 space-y-4">
            <div>
              <label className="mb-2 block text-xs font-semibold text-gray-600">
                キーワード
              </label>
              <input
                type="text"
                value={keyword}
                onChange={(event) =>
                  updateFilter(() => setKeyword(event.target.value))
                }
                placeholder={requestType === "rental" ? "説明内容や地域など" : "説明内容や地域など"}
                aria-describedby={requestType !== "event" ? "offer-keyword-help" : undefined}
                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm outline-none focus:border-gray-400 focus:bg-white"
              />
              {requestType !== "event" && (
                <p id="offer-keyword-help" className="mt-2 text-xs leading-5 text-gray-500">
                  スペースで区切ると条件を全て満たす案件、「,」で区切るといずれかの条件を満たす案件を探すことができます。
                </p>
              )}
            </div>

            {requestType === "event" && (
              <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                <p className="mb-2 text-xs font-semibold text-gray-600">募集組数で絞り込む</p>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-gray-600">
                    最大募集組数（以上）
                    <input type="number" min="1" value={minParticipantFilter} onChange={(event) => updateFilter(() => setMinParticipantFilter(event.target.value))} placeholder="指定なし" className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-3 text-sm" />
                  </label>
                  <label className="text-xs text-gray-600">
                    最低開催組数（以下）
                    <input type="number" min="0" value={maxParticipantFilter} onChange={(event) => updateFilter(() => setMaxParticipantFilter(event.target.value))} placeholder="指定なし" className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-3 text-sm" />
                  </label>
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-2 block text-xs font-semibold text-gray-600">
                  楽器
                </label>
                <select
                  value={instrumentFilter}
                  onChange={(event) =>
                    updateFilter(() =>
                      setInstrumentFilter(event.target.value)
                    )
                  }
                  className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-3 text-sm"
                >
                  <option value="">すべて</option>
                  {instruments.map((instrument) => (
                    <option key={instrument} value={instrument}>
                      {instrument}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="mb-2 block text-xs font-semibold text-gray-600">
                ジャンル
              </label>
              <select
                value={genreFilter}
                onChange={(event) =>
                  updateFilter(() => setGenreFilter(event.target.value))
                }
                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-3 text-sm"
              >
                <option value="">すべて</option>
                {genres.map((genre) => (
                  <option key={genre} value={genre}>
                    {genre}
                  </option>
                ))}
              </select>
            </div>

            <div className="border-t border-gray-100 pt-4">
              <h3 className="text-sm font-bold text-gray-800">
                📅 希望する日
              </h3>

              <label className="mb-2 mt-3 block text-xs font-semibold text-gray-600">
                曜日・祝日
              </label>
              <select
                value={dateType}
                onChange={(event) =>
                  updateFilter(() => setDateType(event.target.value))
                }
                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-3 text-sm"
              >
                <option value="">指定なし</option>
                <option value="weekday">平日（祝日を除く）</option>
                <option value="weekendHoliday">土日・祝日</option>
              </select>

              <div className="mt-3">
                <label className="mb-2 block text-xs font-semibold text-gray-600">
                  特定の日
                </label>
                <input
                  type="date"
                  value={dateFilter}
                  onChange={(event) =>
                    updateFilter(() => setDateFilter(event.target.value))
                  }
                  className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-3 text-sm"
                />
              </div>

              <div className="mt-3">
                <label className="mb-2 block text-xs font-semibold text-gray-600">
                  日付の範囲
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="mb-1 block text-xs text-gray-500">
                      開始日
                    </span>
                    <input
                      type="date"
                      value={dateFrom}
                      max={dateTo || undefined}
                      onChange={(event) =>
                        updateFilter(() => setDateFrom(event.target.value))
                      }
                      className="w-full min-w-0 rounded-xl border border-gray-200 bg-gray-50 px-2 py-3 text-sm"
                    />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-gray-500">
                      終了日
                    </span>
                    <input
                      type="date"
                      value={dateTo}
                      min={dateFrom || undefined}
                      onChange={(event) =>
                        updateFilter(() => setDateTo(event.target.value))
                      }
                      className="w-full min-w-0 rounded-xl border border-gray-200 bg-gray-50 px-2 py-3 text-sm"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="border-t border-gray-100 pt-4">
              <h3 className="text-sm font-bold text-gray-800">
                🕐 希望する時間帯
              </h3>
              <label className="mb-2 mt-3 block text-xs font-semibold text-gray-600">
                時間帯
              </label>
              <select
                value={timePreset}
                onChange={(event) =>
                  updateFilter(() => setTimePreset(event.target.value))
                }
                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-3 text-sm"
              >
                <option value="">指定なし</option>
                <option value="morning">午前（6:00〜12:00）</option>
                <option value="afternoon">午後（12:00〜17:00）</option>
                <option value="evening">夕方・夜（17:00〜23:59）</option>
                <option value="custom">時刻を指定する</option>
              </select>

              {timePreset === "custom" && (
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs text-gray-500">
                      希望開始時刻
                    </label>
                    <input
                      type="time"
                      value={timeStart}
                      onChange={(event) =>
                        updateFilter(() => setTimeStart(event.target.value))
                      }
                      className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-gray-500">
                      希望終了時刻
                    </label>
                    <input
                      type="time"
                      value={timeEnd}
                      onChange={(event) =>
                        updateFilter(() => setTimeEnd(event.target.value))
                      }
                      className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-3 text-sm"
                    />
                  </div>
                </div>
              )}
              <p className="mt-2 text-xs leading-5 text-gray-500">
                指定した時間帯と募集の開催時間が重なる案件を表示します
              </p>
            </div>

            {requestType === "performance" && (
              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3">
                <input
                  type="checkbox"
                  checked={rewardOnly}
                  onChange={(event) =>
                    updateFilter(() => setRewardOnly(event.target.checked))
                  }
                  className="h-5 w-5 rounded border-gray-300"
                />
                <div>
                  <p className="text-sm font-semibold text-gray-800">
                    💰 謝礼ありの案件のみ
                  </p>
                  <p className="mt-0.5 text-xs text-gray-500">
                    謝礼が設定されている案件を表示
                  </p>
                </div>
              </label>
            )}
          </div>
        </section>

        <section className="mt-7">
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-gray-900">
                {requestType === "performance"
                  ? "募集中の演奏案件"
                  : requestType === "event"
                    ? "募集中のイベント・セッション"
                    : requestType === "rental"
                      ? "募集中のレンタル"
                      : "募集中のイベント・レンタル"}
              </h2>
              <p className="mt-1 text-xs text-gray-500">
                {total === 0
                  ? "0件の募集"
                  : `${firstItem}〜${lastItem}件 / 全${total}件`}
              </p>
            </div>
            <div className="shrink-0">
              <label
                htmlFor="request-sort"
                className="mb-1 block text-xs text-gray-500"
              >
                並び替え
              </label>
              <select
                id="request-sort"
                value={sort}
                onChange={(event) =>
                  updateFilter(() => setSort(event.target.value))
                }
                className="max-w-[165px] rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm"
              >
                <option value="newest">新着順</option>
                <option value="date">開催日が近い順</option>
              </select>
            </div>
          </div>

          {requests.length === 0 ? (
            <div className="rounded-2xl border border-gray-200 bg-white p-7 text-center shadow-sm">
              <div className="text-3xl">🔍</div>
              <p className="mt-3 text-sm font-medium text-gray-700">
                条件に一致する募集がありません。
              </p>
              <p className="mt-1 text-xs leading-5 text-gray-400">
                別の募集タイプを選ぶか、検索条件を変更してください
              </p>
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 rounded-xl bg-gray-100 px-4 py-2.5 text-sm font-semibold text-gray-700"
              >
                条件をクリア
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {requests.map((request) => {
                const typeLabel =
                  REQUEST_TYPE_LABELS[request.request_type] ||
                  "募集";

                const applicationStatusLabel =
                  request.application_status === "pending" ||
                  request.application_status === "accepted"
                    ? "応募済み"
                    : request.application_status === "rejected"
                      ? "見送り"
                      : null;

                return (
                  <button
                    key={request.id}
                    type="button"
                    onClick={() =>
                      router.push(`/performer/requests/${request.id}`)
                    }
                    className="group w-full rounded-2xl border border-gray-200 bg-white p-5 text-left shadow-sm active:bg-gray-50"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${
                            request.request_type === "performance"
                              ? "bg-blue-50 text-blue-700"
                              : request.request_type === "rental"
                                ? "bg-purple-50 text-purple-700"
                                : "bg-orange-50 text-orange-700"
                          }`}
                        >
                          {typeLabel}
                        </span>

                        {applicationStatusLabel && (
                          <span
                            className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${
                              request.application_status === "rejected"
                                ? "bg-gray-100 text-gray-600"
                                : "bg-green-50 text-green-700"
                            }`}
                          >
                            {applicationStatusLabel}
                          </span>
                        )}
                      </div>
                        <h3 className="mt-2 text-lg font-bold leading-7 text-gray-900">
                          {request.title}
                        </h3>
                        {request.facilities && (
                          <p className="mt-1.5 text-sm text-gray-500">
                            🏢 {request.facilities.name}
                          </p>
                        )}
                      </div>
                      <span className="shrink-0 text-lg text-gray-300">→</span>
                    </div>

                    <div className="mt-4 rounded-xl bg-gray-50 px-4 py-3">
                      <div className="flex items-center gap-2 text-sm font-medium text-gray-800">
                        <span>📅</span>
                        <span>{request.performance_date}</span>
                      </div>
                      <div className="mt-1.5 flex items-center gap-2 text-sm text-gray-600">
                        <span>🕐</span>
                        <span>
                          {request.start_time.slice(0, 5)}
                          {" ～ "}
                          {request.end_time.slice(0, 5)}
                        </span>
                      </div>
                      {request.area && (
                        <div className="mt-1.5 flex items-center gap-2 text-sm text-gray-600">
                          <span>📍</span>
                          <span>{request.area}</span>
                        </div>
                      )}
                      {request.venue_address && (
                        <div className="mt-1.5 text-xs text-gray-500">
                          開催場所：{request.venue_address}
                        </div>
                      )}
                    </div>

                    {request.request_type !== "performance" && (
                      <div className="mt-3 space-y-2 rounded-xl border border-gray-100 px-4 py-3">
                        {request.max_participants != null && (
                          <div className="flex items-center justify-between gap-3 text-sm">
                            <span className="text-gray-500">
                              👥 {["live", "festival", "session"].includes(request.request_type) ? "最大募集組数" : "最大参加人数"}
                            </span>
                            <span className="font-semibold text-gray-800">
                              {request.max_participants}{["live", "festival", "session"].includes(request.request_type) ? "組" : "人"}
                            </span>
                          </div>
                        )}
                        {request.min_participants != null && (
                          <>
                            <div className="flex items-center justify-between gap-3 text-sm">
                              <span className="text-gray-500">最低開催組数</span>
                              <span className="font-semibold text-gray-800">{request.min_participants}組</span>
                            </div>
                            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">
                              募集期限までに最低開催組数に達しない場合、イベント／セッションは中止となります。
                            </p>
                          </>
                        )}

                        {["live", "festival", "session"].includes(
                          request.request_type
                        ) &&
                          request.participation_fee != null && (
                            <div className="flex items-center justify-between gap-3 text-sm">
                              <span className="text-gray-500">
                                🎟️ 参加費
                              </span>
                              <span className="font-bold text-gray-900">
                                {request.participation_fee.toLocaleString()}円
                              </span>
                            </div>
                          )}

                        {request.request_type === "rental" &&
                          request.rental_fee != null && (
                            <div className="flex items-center justify-between gap-3 text-sm">
                              <span className="text-gray-500">
                                🏠 施設レンタル料金
                              </span>
                              <span className="font-bold text-gray-900">
                                {request.rental_fee.toLocaleString()}円
                              </span>
                            </div>
                          )}
                      </div>
                    )}

                    {(request.instruments || []).length > 0 && (
                      <div className="mt-4 flex flex-wrap gap-1.5">
                        {request.instruments.map((instrument) => (
                          <span
                            key={instrument}
                            className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-600"
                          >
                            🎹 {instrument}
                          </span>
                        ))}
                      </div>
                    )}

                    {(request.genres || []).length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {request.genres.map((genre) => (
                          <span
                            key={genre}
                            className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700"
                          >
                            🎵 {genre}
                          </span>
                        ))}
                      </div>
                    )}

                    {request.request_type === "performance" &&
                      request.reward !== null && (
                        <div className="mt-4 flex items-center justify-between border-t border-gray-100 pt-3">
                          <span className="text-xs text-gray-500">謝礼</span>
                          <span className="font-bold text-gray-900">
                            💰 {request.reward.toLocaleString()}円
                          </span>
                        </div>
                      )}

                    <div className="mt-4 flex items-center justify-end border-t border-gray-100 pt-3">
                      <span className="text-sm font-semibold text-gray-500">
                        詳細を見る →
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {totalPages > 0 && (
            <div className="mt-5 flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => goToPage(page - 1)}
                className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold text-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ← 前へ
              </button>
              <span className="text-center text-sm text-gray-600">
                {page} / {totalPages} ページ
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => goToPage(page + 1)}
                className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold text-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                次へ →
              </button>
            </div>
          )}
        </section>

        <button
          type="button"
          onClick={() => router.push("/performer/home?menu=offers")}
          className="mt-7 w-full rounded-2xl border border-gray-200 bg-white px-5 py-4 text-sm font-semibold text-gray-600 shadow-sm"
        >
          ← 各種オファーに戻る
        </button>

        <p className="pb-4 pt-6 text-center text-xs text-gray-400">
          あなたの演奏を、必要としている場所へ。
        </p>
      </div>
    </main>
  );
}