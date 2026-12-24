"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";

type LiveEvent = {
  id: string;
  title: string;
  area: string;
  venue: string | null;
  event_date: string;
  start_time: string;
  end_time: string | null;
  capacity: number;
  min_participants: number;
  participant_count: number;
  status: string;
  is_mine: boolean;
  has_joined: boolean;
  has_participated: boolean;
  participation_status: string | null;
  application_deadline: string;
  performers: {
    name: string | null;
    users?: { display_name: string | null } | null;
  } | null;
};

type Match = {
  id: string;
  status: string;
  performance_status: string;
  matched_at: string;
  band: { name: string } | null;
  performance_requests: {
    id: string;
    title: string;
    performance_date: string;
    start_time: string;
    end_time: string;
    area: string | null;
    venue_address: string | null;
    status: string;
    facilities: { name: string | null } | null;
  } | null;
};

type Lesson = {
  id: string;
  offer_id: string;
  role: "teacher" | "student";
  title: string;
  area: string | null;
  address: string | null;
  lesson_date: string | null;
  start_time: string | null;
  end_time: string | null;
  lesson_fee: number | null;
  status: string | null;
  application_status: string | null;
};

type Tab = "upcoming" | "past" | "cancelled";

const dateKey = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });

const formatDate = (value: string) =>
  new Date(`${value}T00:00:00+09:00`).toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
    timeZone: "Asia/Tokyo",
  });

const formatTime = (value: string | null) =>
  value ? value.slice(0, 5) : "";

function isCancelled(status: string | null | undefined) {
  return ["cancelled", "canceled", "withdrawn"].includes(
    (status || "").toLowerCase()
  );
}

export default function PerformerMyEventsPage() {
  const router = useRouter();

  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [tab, setTab] = useState<Tab>("upcoming");
  const [loading, setLoading] = useState(true);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [matchesLoading, setMatchesLoading] = useState(true);
  const [lessonsLoading, setLessonsLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;

    const reportError = (message: string) => {
      if (alive) setError((current) => current ? `${current}\n${message}` : message);
    };

    (async () => {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LINEログインの設定がありません。");
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const idToken = liff.getIDToken();
        const accessToken = liff.getAccessToken();
        if (!idToken || !accessToken) {
          throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
        }

        // 認証が終わった時点で画面を表示し、3種類の履歴は個別に反映する。
        if (alive) setLoading(false);

        const loadEvents = async () => {
          try {
            const response = await fetch("/api/live-events?scope=personal", {
              headers: { Authorization: `Bearer ${idToken}` },
              cache: "no-store",
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || "イベント履歴を取得できません。");
            if (alive) setEvents(Array.isArray(data.events) ? data.events : []);
          } catch (e) {
            reportError(e instanceof Error ? e.message : "イベント履歴を取得できません。");
          } finally {
            if (alive) setEventsLoading(false);
          }
        };

        const loadMatches = async () => {
          try {
            const response = await fetch("/api/performer/matches", {
              headers: { Authorization: `Bearer ${accessToken}` },
              cache: "no-store",
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || "演奏予定を取得できません。");
            if (alive) setMatches(Array.isArray(data.matches) ? data.matches : []);
          } catch (e) {
            reportError(e instanceof Error ? e.message : "演奏予定を取得できません。");
          } finally {
            if (alive) setMatchesLoading(false);
          }
        };

        const loadLessons = async () => {
          try {
            const response = await fetch("/api/performer/lesson-history", {
              headers: { Authorization: `Bearer ${idToken}` },
              cache: "no-store",
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || "レッスン履歴を取得できません。");
            if (alive) setLessons(Array.isArray(data.lessons) ? data.lessons : []);
          } catch (e) {
            reportError(e instanceof Error ? e.message : "レッスン履歴を取得できません。");
          } finally {
            if (alive) setLessonsLoading(false);
          }
        };

        await Promise.all([loadEvents(), loadMatches(), loadLessons()]);
      } catch (e) {
        if (alive) {
          setError(e instanceof Error ? e.message : "一覧を取得できませんでした。");
          setEventsLoading(false);
          setMatchesLoading(false);
          setLessonsLoading(false);
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, []);

  const visibleEvents = useMemo(
    () =>
      events.filter((event) => {
        const cancelled =
          isCancelled(event.status) ||
          isCancelled(event.participation_status);

        if (tab === "cancelled") return cancelled;
        if (cancelled) return false;

        return tab === "upcoming"
          ? event.event_date >= dateKey()
          : event.event_date < dateKey();
      }),
    [events, tab]
  );

  const visibleMatches = useMemo(
    () =>
      matches.filter((match) => {
        const request = match.performance_requests;

        const cancelled =
          isCancelled(match.status) ||
          isCancelled(match.performance_status);

        if (tab === "cancelled") return cancelled;
        if (cancelled) return false;

        if (match.performance_status === "completed") {
          return tab === "past";
        }

        if (!request) return false;

        return tab === "upcoming"
          ? request.performance_date >= dateKey()
          : request.performance_date < dateKey();
      }),
    [matches, tab]
  );

  const visibleLessons = useMemo(
    () =>
      lessons.filter((lesson) => {
        const cancelled =
          isCancelled(lesson.status) ||
          isCancelled(lesson.application_status);

        if (tab === "cancelled") return cancelled;
        if (cancelled) return false;

        if (!lesson.lesson_date) {
          return tab === "upcoming";
        }

        return tab === "upcoming"
          ? lesson.lesson_date >= dateKey()
          : lesson.lesson_date < dateKey();
      }),
    [lessons, tab]
  );

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-4 py-6 text-gray-900">
      <button
        onClick={() => router.push("/performer/home?menu=recruit")}
        className="mb-3 text-sm text-blue-700"
      >
        ← 募集するに戻る
      </button>

      <h1 className="text-2xl font-bold">🎪 マイイベント</h1>

      <p className="mt-1 text-sm text-gray-600">
        主催・参加したイベント、成立した演奏予定、レッスン履歴を確認できます
      </p>

      <div
        className="mt-5 grid grid-cols-3 gap-2"
        role="tablist"
        aria-label="イベントの期間"
      >
        {(
          [
            ["upcoming", "これから"],
            ["past", "過去"],
            ["cancelled", "キャンセル"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={`rounded-xl border px-2 py-3 text-sm font-semibold ${
              tab === value
                ? "border-blue-700 bg-blue-700 text-white"
                : "border-gray-200 bg-white text-gray-700"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p
          role="alert"
          className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      {loading ? (
        <p className="py-12 text-center text-gray-500">
          読み込み中…
        </p>
      ) : (
        <>
          <section className="mt-6">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-bold">🎤 イベント</h2>
              <button
                onClick={() => router.push("/performer/live-events?returnTo=%2Fperformer%2Fmy-events")}
                className="text-sm text-blue-700"
              >
                イベントを探す →
              </button>
            </div>

            {eventsLoading ? (
              <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-500">イベントを読み込み中…</p>
            ) : visibleEvents.length === 0 ? (
              <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-500">
                該当するイベントはありません。
              </p>
            ) : (
              <div className="space-y-3">
                {visibleEvents.map((event) => (
                  <article
                    key={event.id}
                    className="rounded-2xl border border-gray-200 p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-bold">{event.title}</h3>
                      {tab !== "cancelled" && (
                        <span className="shrink-0 rounded-full bg-gray-100 px-2 py-1 text-xs">
                          {event.is_mine ? "主催" : "参加"}
                        </span>
                      )}
                    </div>

                    <p className="mt-2 text-sm">
                      {formatDate(event.event_date)}
                      {tab !== "cancelled" && (
                        <>
                          {" "}
                          {formatTime(event.start_time)}
                          {event.end_time
                            ? `〜${formatTime(event.end_time)}`
                            : "〜"}
                        </>
                      )}
                    </p>

                    {tab !== "cancelled" && (
                      <p className="mt-1 text-sm text-gray-600">
                        📍 {event.area}
                        {event.venue ? ` / ${event.venue}` : ""}
                      </p>
                    )}

                    {tab !== "cancelled" && (
                      <p className="mt-1 text-xs text-gray-500">
                        主催：
                        {event.performers?.name ||
                          event.performers?.users?.display_name ||
                          "演奏者"}
                        {" ・ "}
                        参加 {event.participant_count}/{event.capacity}人（最低{event.min_participants}人）
                      </p>
                    )}
                    <button
                      onClick={() => router.push(`/performer/live-events/${event.id}?returnTo=%2Fperformer%2Fmy-events`)}
                      className="mt-3 text-sm font-semibold text-blue-700"
                    >
                      詳細を確認 →
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="mt-8">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-bold">
                🎵 成立した演奏予定
              </h2>
              <button
                onClick={() => router.push("/performer/matches")}
                className="text-sm text-blue-700"
              >
                詳細を見る →
              </button>
            </div>

            {matchesLoading ? (
              <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-500">演奏予定を読み込み中…</p>
            ) : visibleMatches.length === 0 ? (
              <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-500">
                該当する演奏予定はありません。
              </p>
            ) : (
              <div className="space-y-3">
                {visibleMatches.map((match) => {
                  const request = match.performance_requests;

                  if (!request) return null;

                  const cancelled =
                    isCancelled(match.status) ||
                    isCancelled(match.performance_status);

                  return (
                    <article
                      key={match.id}
                      className="rounded-2xl border border-gray-200 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-bold">{request.title}</h3>
                        <span className="shrink-0 rounded-full bg-gray-100 px-2 py-1 text-xs">
                          {cancelled
                            ? "キャンセル"
                            : match.performance_status === "completed"
                              ? "完了"
                              : "予定"}
                        </span>
                      </div>

                      <p className="mt-2 text-sm">
                        {formatDate(request.performance_date)}{" "}
                        {formatTime(request.start_time)}〜
                        {formatTime(request.end_time)}
                      </p>

                      <p className="mt-1 text-sm text-gray-600">
                        📍 {request.area || "場所未設定"}
                        {request.venue_address
                          ? ` / ${request.venue_address}`
                          : ""}
                      </p>

                      <p className="mt-1 text-xs text-gray-500">
                        依頼元：{request.facilities?.name || "施設"}
                        {match.band?.name
                          ? ` ・ ${match.band.name}`
                          : ""}
                      </p>

                      <button
                        onClick={() =>
                          router.push(
                            `/performer/matches/${match.id}?returnTo=%2Fperformer%2Fmy-events`
                          )
                        }
                        className="mt-3 text-sm font-semibold text-blue-700"
                      >
                        詳細を確認 →
                      </button>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section className="mt-8">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-bold">🎹 レッスン履歴</h2>
              <button
                onClick={() => router.push("/performer/lesson?returnTo=%2Fperformer%2Fmy-events")}
                className="text-sm text-blue-700"
              >
                レッスンを探す →
              </button>
            </div>

            {lessonsLoading ? (
              <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-500">レッスン履歴を読み込み中…</p>
            ) : visibleLessons.length === 0 ? (
              <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-500">
                該当するレッスンはありません。
              </p>
            ) : (
              <div className="space-y-3">
                {visibleLessons.map((lesson) => {
                  const cancelled =
                    isCancelled(lesson.status) ||
                    isCancelled(lesson.application_status);

                  return (
                    <article
                      key={lesson.id}
                      className="rounded-2xl border border-gray-200 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-bold">{lesson.title}</h3>
                        <span className="shrink-0 rounded-full bg-gray-100 px-2 py-1 text-xs">
                          {cancelled
                            ? "キャンセル"
                            : lesson.role === "teacher"
                              ? "講師"
                              : "受講者"}
                        </span>
                      </div>

                      {lesson.lesson_date ? (
                        <p className="mt-2 text-sm">
                          {formatDate(lesson.lesson_date)}{" "}
                          {formatTime(lesson.start_time)}
                          {lesson.end_time
                            ? `〜${formatTime(lesson.end_time)}`
                            : ""}
                        </p>
                      ) : (
                        <p className="mt-2 text-sm text-gray-600">
                          日程調整中
                        </p>
                      )}

                      <p className="mt-1 text-sm text-gray-600">
                        📍 {lesson.area || "エリア未設定"}
                        {lesson.address ? ` / ${lesson.address}` : ""}
                      </p>

                      {lesson.lesson_fee != null && (
                        <p className="mt-1 text-sm text-gray-600">
                          レッスン料：{lesson.lesson_fee.toLocaleString("ja-JP")}円
                        </p>
                      )}

                      {lesson.application_status && (
                        <p className="mt-1 text-xs text-gray-500">
                          応募状態：{lesson.application_status}
                        </p>
                      )}

                      <button
                        onClick={() =>
                          router.push(
                            `/performer/lesson/${lesson.offer_id}?returnTo=%2Fperformer%2Fmy-events`
                          )
                        }
                        className="mt-3 text-sm font-semibold text-blue-700"
                      >
                        詳細を確認 →
                      </button>

                      {!cancelled && lesson.application_status === "matched" && (
                        <button
                          onClick={() => router.push(`/performer/lesson/${lesson.offer_id}/chat`)}
                          className="mt-3 ml-4 text-sm font-semibold text-blue-700"
                        >
                          💬 グループチャット
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}