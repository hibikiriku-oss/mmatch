"use client";

import { instrumentOptions, genreOptions } from "@/lib/music-options";
import OperationResultModal from "@/components/OperationResultModal";
import { requireLineIdToken } from "@/lib/require-line-id-token";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LESSON_FEATURE_ENABLED } from "@/lib/feature-flags";
import liff from "@line/liff";

type Performer = {
  id: string;
  name: string | null;
  area: string | null;
  areas?: string[] | null;
  instruments?: string[] | null;
  genres?: string[] | null;
  bio?: string | null;
  status_level?: string | null;
  users?: {
    display_name?: string | null;
    picture_url?: string | null;
  } | null;
};

type LessonOffer = {
  id: string;
  performer_id: string;
  title: string;
  description: string | null;
  instruments: string[] | null;
  genres: string[] | null;
  area: string | null;
  address?: string | null;
  lesson_date: string | null;
  start_time: string | null;
  end_time: string | null;
  lesson_fee: number;
  capacity: number;
  status: string;
  created_at: string;
  is_mine: boolean;
  target_levels?: string[] | null;
  performers: Performer | null;
  my_application_id?: string | null;
  my_application_status?: string | null;
};

type OfferFilter = "all" | "mine" | "others" | "applied";

const levelOptions = ["初心者", "アマ", "プロ"];

const inputClass =
  "w-full border border-gray-200 rounded-xl px-3 py-3 bg-white text-gray-900 outline-none focus:ring-2 focus:ring-black";

function levelLabel(value: string) {
  const normalized = value.trim().toLowerCase();
  if (["beginner", "初心者", "初級", "初級者"].includes(normalized)) return "ビギナー";
  if (["amateur", "アマ", "アマチュア"].includes(normalized)) return "アマチュア";
  if (["pro", "プロ", "プロフェッショナル"].includes(normalized)) return "プロ";
  return value;
}

function formatDate(date: string | null) {
  if (!date) return "日時未定";

  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;

  return parsed.toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

export default function LessonListPage() {
  const router = useRouter();

  const [lineUserId, setLineUserId] = useState("");
  const [offers, setOffers] = useState<LessonOffer[]>([]);
  const [mediaByOfferId, setMediaByOfferId] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [keyword, setKeyword] = useState("");
  const [instrument, setInstrument] = useState("");
  const [genre, setGenre] = useState("");
  const [searchKey, setSearchKey] = useState(0);
  const [applyingId, setApplyingId] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const [messageByOffer, setMessageByOffer] = useState<
    Record<string, string>
  >({});
  const [offerFilter, setOfferFilter] = useState<OfferFilter>("all");
  const [viewMode, setViewMode] = useState<"" | "mine" | "others">("");
  const [periodTab, setPeriodTab] = useState<"upcoming" | "past">("upcoming");
  const [modeInitialized, setModeInitialized] = useState(false);
  const [returnToMyEvents, setReturnToMyEvents] = useState(false);

  useEffect(() => {
    setReturnToMyEvents(
      new URLSearchParams(window.location.search).get("returnTo") ===
        "/performer/my-events"
    );
  }, []);

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("mode");
    if (value === "mine" || value === "others") {
      setViewMode(value);
      setOfferFilter(value);
    }
    setModeInitialized(true);
  }, []);

  const availableInstrumentOptions = Array.from(
    new Set([
      ...instrumentOptions,
      ...(instrument ? [instrument] : []),
      ...offers.flatMap((offer) => offer.instruments || []).filter(Boolean),
    ])
  );

  const availableGenreOptions = Array.from(
    new Set([
      ...genreOptions,
      ...(genre ? [genre] : []),
      ...offers.flatMap((offer) => offer.genres || []).filter(Boolean),
    ])
  );

  useEffect(() => {
    async function initLiff() {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error("NEXT_PUBLIC_LIFF_IDが設定されていません");
        }

        await liff.init({
          liffId,
          withLoginOnExternalBrowser: true,
        });

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const profile = await liff.getProfile();
        setLineUserId(profile.userId);
      } catch (error) {
        console.error("レッスン一覧LIFFエラー:", error);
        setErrorMessage(
          "LINE情報の取得に失敗しました。LINEから画面を開き直してください。"
        );
        setLoading(false);
      }
    }

    initLiff();
  }, []);

  const fetchOffers = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");

    try {
      const params = new URLSearchParams();

      if (keyword.trim()) params.set("keyword", keyword.trim());
      if (instrument) params.set("instrument", instrument);
      if (genre) params.set("genre", genre);
      if (viewMode === "mine") params.set("scope", "mine");

      const response = await fetch(
        `/api/lesson-offers?${params.toString()}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${requireLineIdToken(liff.getIDToken())}` },
          cache: "no-store",
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "レッスン一覧の取得に失敗しました");
      }

      setOffers(Array.isArray(data.offers) ? data.offers : []);
    } catch (error) {
      console.error("レッスン一覧取得エラー:", error);
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "レッスン一覧の取得に失敗しました"
      );
    } finally {
      setLoading(false);
    }
  }, [lineUserId, keyword, instrument, genre, viewMode]);

  useEffect(() => {
    if (lineUserId) {
      fetchOffers();
    }
  }, [lineUserId, searchKey, fetchOffers]);

  useEffect(() => {
    const ids = [...new Set(offers.map((offer) => offer.id).filter(Boolean))].slice(0, 100);
    if (!ids.length) { setMediaByOfferId({}); return; }
    let active = true;
    fetch(`/api/public-media-assets/batch?scopeType=lesson_offer&scopeIds=${encodeURIComponent(ids.join(","))}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : { mediaByScopeId: {} })
      .then((data) => {
        if (!active) return;
        const next: Record<string, string> = {};
        for (const [id, items] of Object.entries(data.mediaByScopeId ?? {}) as [string, { url: string }[]][]) {
          if (items[0]?.url) next[id] = items[0].url;
        }
        setMediaByOfferId(next);
      })
      .catch(() => { if (active) setMediaByOfferId({}); });
    return () => { active = false; };
  }, [offers]);

  const lessonDateKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
  const filteredOffers = offers.filter((offer) => {
    if (offerFilter === "mine" && !offer.is_mine) return false;
    if (offerFilter === "others" && offer.is_mine) return false;
    if (offerFilter === "applied" && (offer.is_mine || !offer.my_application_status)) return false;
    if (viewMode === "others" && offer.is_mine) return false;
    if (viewMode === "mine") {
      if (!offer.lesson_date) return periodTab === "upcoming";
      return periodTab === "upcoming" ? offer.lesson_date >= lessonDateKey : offer.lesson_date < lessonDateKey;
    }
    return true;
  });

  const handleApply = async (offer: LessonOffer) => {
    if (!lineUserId) {
      alert("LINEユーザー情報を取得できていません。画面を開き直してください。");
      return;
    }

    if (offer.is_mine) {
      alert("自分のレッスン募集には申し込めません。");
      return;
    }

    const confirmed = window.confirm(
      `「${offer.title}」に申し込みますか？\n\n` +
        `レッスン料：${
          offer.lesson_fee === 0
            ? "無料"
            : `${offer.lesson_fee.toLocaleString()}円`
        }\n\n` +
        "申し込みが成立すると、募集者にレッスン成立手数料が発生します。"
    );

    if (!confirmed) return;

    setApplyingId(offer.id);

    try {
      const response = await fetch(
        `/api/lesson-offers/${offer.id}/applications`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${requireLineIdToken(liff.getIDToken())}`,
          },
          body: JSON.stringify({
            message: messageByOffer[offer.id]?.trim() || "",
          }),
        }
      );

      const data = await response.json();

      if (!response.ok || data.success === false) {
        setOperationResult({ kind: "error", title: "レッスンに申し込めませんでした", message: data.error || data.message || "申し込みに失敗しました" });
        return;
      }

      const charged =
        typeof data.coins_charged === "number"
          ? data.coins_charged
          : null;

      setOperationResult({ kind: "success", title: "レッスンへの申し込みが成立しました", message: charged !== null ? `募集者の成立手数料：${charged}コイン` : "申し込みを受け付けました。" });
      await fetchOffers();
    } catch (error) {
      console.error("レッスン申し込みエラー:", error);
      setOperationResult({ kind: "error", title: "申し込み処理に失敗しました", message: error instanceof Error ? error.message : "通信エラーが発生しました。もう一度お試しください。" });
    } finally {
      setApplyingId("");
    }
  };

  const clearSearch = () => {
    setKeyword("");
    setInstrument("");
    setGenre("");
    setSearchKey((value) => value + 1);
  };

  const openDetails = (offer: LessonOffer) => {
    router.push(`/performer/lesson/${offer.id}${returnToMyEvents ? "?returnTo=%2Fperformer%2Fmy-events" : ""}`);
  };

  return (
    <main className="min-h-screen bg-gray-50 pb-10">
      <div className="max-w-md mx-auto px-4 py-5">
        <header className="mb-5">
          <button
            type="button"
            onClick={() => router.push(returnToMyEvents ? "/performer/my-events" : viewMode === "mine" ? "/performer/home?menu=recruit" : "/performer/home?menu=offers")}
            className="text-sm text-gray-500 mb-4"
          >
            ← {returnToMyEvents ? "マイイベントに戻る" : viewMode === "mine" ? "募集するに戻る" : "各種オファーに戻る"}
          </button>

          <div>
            <div>
              <p className="text-sm text-gray-500">演奏者向け</p>
              <h1 className="text-2xl font-bold text-gray-900 mt-1">
                {viewMode === "others"
                  ? "🎹 レッスンを受講する"
                  : viewMode === "mine"
                    ? "🎹 レッスン募集"
                    : "🎹 レッスンを探す"}
              </h1>
              <p className="text-sm text-gray-500 mt-2">
                {viewMode === "others" ? "受講できるレッスンを探せます。" : viewMode === "mine" ? "自分のレッスン募集を管理できます。" : "音楽を教えたい人と学びたい人をつなぎます。"}
              </p>
            </div>

            {modeInitialized && viewMode === "mine" && <div className="mt-4 grid grid-cols-2 gap-2" role="tablist" aria-label="レッスン募集の期間">
              {(["upcoming", "past"] as const).map((value) => <button key={value} type="button" role="tab" aria-selected={periodTab === value} onClick={() => setPeriodTab(value)} className={`rounded-xl border px-3 py-3 text-sm font-semibold ${periodTab === value ? "border-blue-700 bg-blue-700 text-white" : "border-gray-200 bg-white text-gray-700"}`}>{value === "upcoming" ? "これから" : "過去"}</button>)}
            </div>}
            {modeInitialized && LESSON_FEATURE_ENABLED && viewMode !== "others" && (
              <div className="mt-4 flex flex-col gap-3">
                <button
                  type="button"
                  onClick={() => router.push("/performer/lesson/new")}
                  className="w-full rounded-xl bg-black px-4 py-3 text-sm font-bold text-white"
                >
                  ＋ 単発募集
                </button>
                <button
                  type="button"
                  onClick={() => router.push("/performer/lesson/recurring")}
                  className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-sm font-bold text-gray-800"
                >
                  🔁 定期募集
                </button>
              </div>
            )}
          </div>
        </header>

        {!LESSON_FEATURE_ENABLED && (
          <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
            レッスン機能は現在停止中です。募集・編集・応募はできません。
          </div>
        )}

        <section className="bg-white border border-gray-200 rounded-2xl p-4 mb-5">
          <h2 className="font-bold text-gray-900 mb-3">
            条件を指定して探す
          </h2>

          <div className="space-y-3">
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setSearchKey((value) => value + 1);
                }
              }}
              placeholder={viewMode === "others" ? "説明内容や地域など" : "タイトル・レッスン内容・エリア（スペース＝AND、カンマ＝OR）"}
              aria-describedby={viewMode === "others" ? "lesson-keyword-help" : undefined}
              className={inputClass}
            />
            {viewMode === "others" && (
              <p id="lesson-keyword-help" className="text-xs leading-5 text-gray-500">
                スペースで区切ると条件を全て満たす案件、「,」で区切るといずれかの条件を満たす案件を探すことができます。
              </p>
            )}

            <select
              value={instrument}
              onChange={(e) => setInstrument(e.target.value)}
              className={inputClass}
            >
              <option value="">すべての楽器</option>
              {availableInstrumentOptions.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>

            <select
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
              className={inputClass}
            >
              <option value="">すべてのジャンル</option>
              {availableGenreOptions.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSearchKey((value) => value + 1)}
                className="bg-black text-white rounded-xl py-3 font-bold"
              >
                検索する
              </button>
              <button
                type="button"
                onClick={clearSearch}
                className="border border-gray-300 rounded-xl py-3 font-bold text-gray-700"
              >
                条件をクリア
              </button>
            </div>
          </div>
        </section>

        {modeInitialized && viewMode !== "mine" && (
          <section className="bg-white border border-gray-200 rounded-2xl p-3 mb-4">
            <div className={`grid gap-2 ${viewMode === "others" ? "grid-cols-2" : "grid-cols-4"}`}>
              {(viewMode === "others"
                ? [
                    { value: "others", label: "すべて" },
                    { value: "applied", label: "応募済み" },
                  ]
                : [
                    { value: "all", label: "すべて" },
                    { value: "mine", label: "自分の募集" },
                    { value: "others", label: "他の人の募集" },
                    { value: "applied", label: "応募済み" },
                  ]).map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setOfferFilter(item.value as OfferFilter)}
                  className={`rounded-xl px-2 py-3 text-sm font-bold ${
                    offerFilter === item.value
                      ? "bg-black text-white"
                      : "bg-gray-100 text-gray-700"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>
        )}

        <div className="flex items-center justify-between mb-3">
          <h2 className="font-bold text-gray-900">
            {viewMode === "others"
              ? "受講できるレッスン"
              : viewMode === "mine"
                ? "自分のレッスン募集"
                : "レッスン募集一覧"}
          </h2>
          {!loading && (
            <span className="text-sm text-gray-500">
              {filteredOffers.length}件
            </span>
          )}
        </div>

        {(loading || !modeInitialized) && (
          <div className="bg-white border border-gray-200 rounded-2xl p-8 text-center text-gray-500">
            レッスンを読み込み中...
          </div>
        )}

        {modeInitialized && !loading && errorMessage && (
          <div className="bg-white border border-red-200 rounded-2xl p-5">
            <p className="text-sm text-red-600">{errorMessage}</p>
            <button
              type="button"
              onClick={fetchOffers}
              className="mt-3 border border-gray-300 rounded-xl px-4 py-2 text-sm font-bold"
            >
              再読み込み
            </button>
          </div>
        )}

        {modeInitialized && !loading && !errorMessage && filteredOffers.length === 0 && (
          <div className="bg-white border border-gray-200 rounded-2xl p-8 text-center">
            <div className="text-4xl mb-3">🎼</div>
            <p className="font-bold text-gray-800">
              該当するレッスン募集はありません
            </p>
            <p className="text-sm text-gray-500 mt-2">
              検索条件を変更するか、新しいレッスン募集を登録してください
            </p>
            {modeInitialized && LESSON_FEATURE_ENABLED && viewMode !== "others" && (
              <button
                type="button"
                onClick={() => router.push("/performer/lesson/new")}
                className="mt-4 bg-black text-white rounded-xl px-4 py-3 text-sm font-bold"
              >
                レッスンを募集する
              </button>
            )}
          </div>
        )}

        {modeInitialized && !loading && !errorMessage && filteredOffers.length > 0 && (
          <div className="space-y-4">
            {filteredOffers.map((offer) => {
              const teacher = offer.performers;
              const teacherName = teacher?.name || "先生";

              const targetLevels = (offer.target_levels || []).filter(
                (level) => levelOptions.includes(level) || ["beginner", "amateur", "pro"].includes(level.toLowerCase())
              );

              return (
                <article
                  key={offer.id}
                  className="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      {(mediaByOfferId[offer.id] || teacher?.users?.picture_url) && <img src={mediaByOfferId[offer.id] || teacher?.users?.picture_url || ""} alt="" loading="lazy" decoding="async" className="h-14 w-14 shrink-0 rounded-xl bg-gray-100 object-cover" />}
                      <div className="min-w-0">
                      <h3 className="text-lg font-bold text-gray-900 break-words">
                        {offer.title}
                      </h3>
                      <p className="text-sm text-gray-500 mt-1">
                        講師：{teacherName}
                      </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {offer.is_mine && <span className="rounded-full bg-gray-100 text-gray-700 px-3 py-1 text-xs font-bold">自分の募集</span>}
                      {offer.my_application_status && <span className="rounded-full bg-blue-50 text-blue-800 px-3 py-1 text-xs font-bold">応募済み：{offer.my_application_status === "matched" ? "成立" : offer.my_application_status === "cancelled" ? "キャンセル" : offer.my_application_status === "rejected" ? "見送り" : "受付中"}</span>}
                      {offer.status !== "open" && <span className="rounded-full bg-amber-50 text-amber-800 px-3 py-1 text-xs font-bold">{offer.status === "withdrawn" ? "取り下げ済み" : ["cancelled", "canceled"].includes(offer.status.toLowerCase()) ? "キャンセル済み" : "募集終了"}</span>}
                    </div>
                  </div>

                  <div className="mt-4 rounded-xl bg-gray-50 p-3">
                    <p className="text-2xl font-bold text-gray-900">
                      {offer.lesson_fee === 0
                        ? "無料"
                        : `${offer.lesson_fee.toLocaleString()}円`}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">
                      1回あたりのレッスン料
                    </p>
                  </div>

                  <div className="mt-4">
                    <p className="text-sm font-bold text-gray-700 mb-2">
                      対象ランク
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {targetLevels.length > 0 ? (
                        targetLevels.map((level) => (
                          <span
                            key={level}
                            className="rounded-full bg-blue-50 text-blue-800 border border-blue-100 px-3 py-1 text-xs font-bold"
                          >
                            {levelLabel(level)}
                          </span>
                        ))
                      ) : (
                        <span className="text-sm text-gray-500">
                          指定なし
                        </span>
                      )}
                    </div>
                  </div>

                  {offer.description && (
                    <p className="text-sm text-gray-700 mt-4 whitespace-pre-wrap break-words">
                      {offer.description}
                    </p>
                  )}

                  <div className="mt-4 space-y-2 text-sm text-gray-700">
                    <p>
                      <span className="font-bold">📍 エリア：</span>
                      {offer.area || "未指定・オンライン等"}
                    </p>
                    {offer.address && (
                      <p>
                        <span className="font-bold">🏠 詳しい住所：</span>
                        {offer.address}
                      </p>
                    )}
                    <p>
                      <span className="font-bold">📅 日時：</span>
                      {formatDate(offer.lesson_date)}
                      {offer.start_time && offer.end_time
                        ? ` ${offer.start_time.slice(0, 5)}〜${offer.end_time.slice(0, 5)}`
                        : ""}
                    </p>
                    <p>
                      <span className="font-bold">👥 定員：</span>
                      {offer.capacity}人
                    </p>
                    <p>
                      <span className="font-bold">🎸 楽器：</span>
                      {offer.instruments?.length
                        ? offer.instruments.join("、")
                        : "未指定"}
                    </p>
                    <p>
                      <span className="font-bold">🎵 ジャンル：</span>
                      {offer.genres?.length
                        ? offer.genres.join("、")
                        : "未指定"}
                    </p>
                  </div>

                  {teacher?.bio && (
                    <div className="mt-4 border-t border-gray-100 pt-3">
                      <p className="text-xs font-bold text-gray-500 mb-1">
                        講師プロフィール
                      </p>
                      <p className="text-sm text-gray-700 whitespace-pre-wrap">
                        {teacher.bio}
                      </p>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => openDetails(offer)}
                    className="w-full mt-5 border border-gray-300 text-gray-900 rounded-xl py-3 font-bold hover:bg-gray-50"
                  >
                    募集の詳細を見る →
                  </button>

                  {!offer.is_mine && offer.my_application_status === "matched" && (
                    <button type="button" onClick={() => router.push(`/performer/lesson/${offer.id}`)} className="mt-3 w-full rounded-xl border border-blue-200 bg-blue-50 py-2 text-sm font-bold text-blue-800">
                      成立内容・グループチャットを確認
                    </button>
                  )}

                  {!offer.is_mine && !offer.my_application_status && LESSON_FEATURE_ENABLED && (
                    <div className="mt-5 border-t border-gray-100 pt-4">
                      <label
                        htmlFor={`lesson-message-${offer.id}`}
                        className="block text-sm font-bold text-gray-800 mb-2"
                      >
                        講師へのメッセージ（任意）
                      </label>
                      <textarea
                        id={`lesson-message-${offer.id}`}
                        value={messageByOffer[offer.id] || ""}
                        onChange={(e) =>
                          setMessageByOffer((previous) => ({
                            ...previous,
                            [offer.id]: e.target.value,
                          }))
                        }
                        placeholder="レッスンで学びたいことなど"
                        rows={2}
                        className={`${inputClass} resize-none`}
                      />
                      <button
                        type="button"
                        onClick={() => handleApply(offer)}
                        disabled={applyingId === offer.id || !lineUserId}
                        className="w-full mt-3 bg-black text-white rounded-xl py-3 font-bold disabled:bg-gray-300"
                      >
                        {applyingId === offer.id ? "申し込み中..." : "このレッスンに申し込む"}
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </main>
  );
}