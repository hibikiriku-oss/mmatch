
"use client";

import FloatingFormError from "@/components/FloatingFormError";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import { LESSON_FEATURE_ENABLED } from "@/lib/feature-flags";
import LessonFeatureNotice from "@/components/LessonFeatureNotice";

const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
const inputClass = "w-full rounded-xl border border-gray-200 bg-white px-3 py-3 text-gray-900";

type Series = {
  id: string;
  title: string;
  created_at: string;
  lesson_offer_series_items?: Array<{
    id: string;
    lesson_date: string;
    lesson_offers?: {
      id: string;
      status: string;
      lesson_fee: number;
      capacity: number;
      start_time: string;
      end_time: string;
    } | null;
  }>;
};

type RecurrenceType = "weekly" | "monthly_weekday" | "monthly_date";

function formatDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function buildDates(
  start: string,
  end: string,
  recurrence: RecurrenceType,
  selectedDays: number[],
  nthWeek: number,
  monthlyWeekday: number,
  monthlyDate: number
) {
  if (!start || !end || end < start) return [] as string[];

  const startDate = new Date(`${start}T00:00:00`);
  const endDate = new Date(`${end}T00:00:00`);
  const result: string[] = [];

  if (recurrence === "weekly") {
    if (!selectedDays.length) return result;

    const current = new Date(startDate);
    while (current <= endDate && result.length <= 16) {
      if (selectedDays.includes(current.getDay())) {
        result.push(formatDate(current));
      }
      current.setDate(current.getDate() + 1);
    }
    return result;
  }

  const currentMonth = new Date(startDate.getFullYear(), startDate.getMonth(), 1);

  while (currentMonth <= endDate && result.length <= 16) {
    let occurrence: Date;

    if (recurrence === "monthly_date") {
      const lastDay = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth() + 1,
        0
      ).getDate();

      if (monthlyDate > lastDay) {
        currentMonth.setMonth(currentMonth.getMonth() + 1);
        continue;
      }

      occurrence = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth(),
        monthlyDate
      );
    } else {
      const firstDay = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth(),
        1
      );
      const offset = (monthlyWeekday - firstDay.getDay() + 7) % 7;
      const day = 1 + offset + (nthWeek - 1) * 7;

      const lastDay = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth() + 1,
        0
      ).getDate();

      if (day > lastDay) {
        currentMonth.setMonth(currentMonth.getMonth() + 1);
        continue;
      }

      occurrence = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth(),
        day
      );
    }

    if (occurrence >= startDate && occurrence <= endDate) {
      result.push(formatDate(occurrence));
    }

    currentMonth.setMonth(currentMonth.getMonth() + 1);
  }

  return result;
}

export default function RecurringLessonPage() {
  const router = useRouter();

  const [token, setToken] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [area, setArea] = useState("");
  const [address, setAddress] = useState("");

  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  const [recurrence, setRecurrence] = useState<RecurrenceType>("weekly");
  const [days, setDays] = useState<number[]>([]);
  const [nthWeek, setNthWeek] = useState(2);
  const [monthlyWeekday, setMonthlyWeekday] = useState(2);
  const [monthlyDate, setMonthlyDate] = useState(1);

  const [startTime, setStartTime] = useState("10:00");
  const [endTime, setEndTime] = useState("11:00");
  const [fee, setFee] = useState("0");
  const [capacity, setCapacity] = useState("1");
  const [levels, setLevels] = useState(["初心者", "アマ", "プロ"]);
  const [instrumentsText, setInstrumentsText] = useState("");
  const [genresText, setGenresText] = useState("");

  const [series, setSeries] = useState<Series[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  const dates = useMemo(
    () =>
      buildDates(
        startDate,
        endDate,
        recurrence,
        days,
        nthWeek,
        monthlyWeekday,
        monthlyDate
      ),
    [
      startDate,
      endDate,
      recurrence,
      days,
      nthWeek,
      monthlyWeekday,
      monthlyDate,
    ]
  );

  const [formError, setFormError] = useState("");


  useEffect(() => {
    let active = true;

    (async () => {
      try {
        if (!process.env.NEXT_PUBLIC_LIFF_ID) {
          throw new Error("LIFF設定がありません。");
        }

        await liff.init({
          liffId: process.env.NEXT_PUBLIC_LIFF_ID,
          withLoginOnExternalBrowser: true,
        });

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const idToken = liff.getIDToken();
        if (!idToken) {
          throw new Error("LINE本人確認情報を取得できません。");
        }

        if (active) setToken(idToken);

        const response = await fetch("/api/recurring-lessons", {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });

        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "定期レッスンを読み込めませんでした。");
        }

        if (active) setSeries(data.series || []);
      } catch (error) {
        if (active) {
          setMessage(
            error instanceof Error ? error.message : "読み込みに失敗しました。"
          );
        }
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  function toggleDay(day: number) {
    setDays((current) =>
      current.includes(day)
        ? current.filter((value) => value !== day)
        : [...current, day].sort()
    );
  }

  function toggleLevel(level: string) {
    setLevels((current) =>
      current.includes(level)
        ? current.filter((value) => value !== level)
        : [...current, level]
    );
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    setFormError("");

    if (!token) {
      setMessage("LINEの本人確認が完了していません。");
      return;
    }

    if (!startDate || !endDate || endDate < startDate) {
      setFormError("終了日は初回開催日以降の日付を指定してください。");
      return;
    }

    if (dates.length < 2 || dates.length > 16) {
      setFormError("開催日が2〜16回になるよう、曜日や期間を調整してください。");
      return;
    }

    if (!levels.length) {
      setFormError("対象ランクを1つ以上選択してください。");
      return;
    }

    if (endTime <= startTime) {
      setFormError("終了時刻は開始時刻より後にしてください。");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch("/api/recurring-lessons", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title,
          description,
          area,
          address,
          dates,
          startTime,
          endTime,
          lessonFee: Number(fee),
          capacity: Number(capacity),
          targetLevels: levels,
          instruments: instrumentsText
            .split(/[、,]/)
            .map((value) => value.trim())
            .filter(Boolean),
          genres: genresText
            .split(/[、,]/)
            .map((value) => value.trim())
            .filter(Boolean),
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "登録できませんでした。");
      }

      setMessage(
        `${data.createdCount}回分のレッスン募集を登録しました。各開催日は通常のレッスン募集として個別に応募・定員管理されます。`
      );

      const refresh = await fetch("/api/recurring-lessons", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });

      const refreshed = await refresh.json();
      if (refresh.ok) setSeries(refreshed.series || []);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "登録に失敗しました。"
      );
    } finally {
      setLoading(false);
    }
  }

  if (!LESSON_FEATURE_ENABLED) return <LessonFeatureNotice />;

  return (
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-6 text-gray-900">
      <div className="flex items-center justify-between">
        <button
          onClick={() => router.push("/performer/lesson")}
          className="text-sm text-blue-700"
        >
          ← レッスン募集へ戻る
        </button>
        <h1 className="text-xl font-bold">定期レッスン募集</h1>
      </div>

      <section className="rounded-2xl border border-gray-200 bg-white p-4">
        <p className="text-sm text-gray-600">
          開催日・終了日と繰り返し方法を指定すると、開催日ごとに独立した募集を作成します。応募・定員・成立手数料は各開催日単位で、既存の単発レッスンと同じ仕組みを使います。
        </p>
      </section>

      <form
        onSubmit={submit}
        className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4"
      >
        <label className="block space-y-1">
          <span className="text-sm font-semibold">レッスン名</span>
          <input
            className={inputClass}
            required
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-sm font-semibold">説明</span>
          <textarea
            className={inputClass}
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="text-sm font-semibold">初回開催日</span>
            <input
              className={inputClass}
              type="date"
              required
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
            />
          </label>

          <label className="space-y-1">
            <span className="text-sm font-semibold">終了日</span>
            <input
              className={inputClass}
              type="date"
              required
              min={startDate || undefined}
              value={endDate}
              onChange={(event) => setEndDate(event.target.value)}
            />
          </label>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold">繰り返し方法</p>
          <div className="flex flex-wrap gap-2">
            {([
              ["weekly", "毎週"],
              ["monthly_weekday", "毎月・第○曜日"],
              ["monthly_date", "毎月・○日"],
            ] as const).map(([value, label]) => (
              <button
                type="button"
                key={value}
                onClick={() => setRecurrence(value)}
                className={`rounded-full border px-4 py-2 text-sm ${
                  recurrence === value
                    ? "border-blue-700 bg-blue-700 text-white"
                    : "border-gray-300"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {recurrence === "weekly" && (
          <div>
            <p className="mb-2 text-sm font-semibold">開催曜日</p>
            <div className="flex flex-wrap gap-2">
              {weekdays.map((day, index) => (
                <button
                  type="button"
                  key={day}
                  onClick={() => toggleDay(index)}
                  className={`rounded-full border px-4 py-2 text-sm ${
                    days.includes(index)
                      ? "border-blue-700 bg-blue-700 text-white"
                      : "border-gray-300"
                  }`}
                >
                  {day}
                </button>
              ))}
            </div>
          </div>
        )}

        {recurrence === "monthly_weekday" && (
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-sm font-semibold">何週目</span>
              <select
                className={inputClass}
                value={nthWeek}
                onChange={(event) => setNthWeek(Number(event.target.value))}
              >
                {[1, 2, 3, 4, 5].map((value) => (
                  <option key={value} value={value}>
                    第{value}週
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-sm font-semibold">曜日</span>
              <select
                className={inputClass}
                value={monthlyWeekday}
                onChange={(event) =>
                  setMonthlyWeekday(Number(event.target.value))
                }
              >
                {weekdays.map((day, index) => (
                  <option key={day} value={index}>
                    {day}曜日
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {recurrence === "monthly_date" && (
          <label className="block space-y-1">
            <span className="text-sm font-semibold">毎月何日</span>
            <select
              className={inputClass}
              value={monthlyDate}
              onChange={(event) => setMonthlyDate(Number(event.target.value))}
            >
              {Array.from({ length: 31 }, (_, index) => index + 1).map(
                (value) => (
                  <option key={value} value={value}>
                    毎月{value}日
                  </option>
                )
              )}
            </select>
            <p className="text-xs text-gray-500">
              指定日が存在しない月は、その月の開催を作成しません。
            </p>
          </label>
        )}

        <p className="text-sm text-gray-600">
          作成予定：{dates.length}回
          {dates.length > 0
            ? `（${dates[0]} 〜 ${dates[dates.length - 1]}）`
            : ""}
        </p>
        {dates.length > 16 && (
          
        )}

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="text-sm font-semibold">開始時刻</span>
            <input
              className={inputClass}
              type="time"
              required
              value={startTime}
              onChange={(event) => setStartTime(event.target.value)}
            />
          </label>

          <label className="space-y-1">
            <span className="text-sm font-semibold">終了時刻</span>
            <input
              className={inputClass}
              type="time"
              required
              value={endTime}
              onChange={(event) => setEndTime(event.target.value)}
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="text-sm font-semibold">
              1回あたりのレッスン料（円）
            </span>
            <input
              className={inputClass}
              type="number"
              min="0"
              step="1"
              required
              value={fee}
              onChange={(event) => setFee(event.target.value)}
            />
          </label>

          <label className="space-y-1">
            <span className="text-sm font-semibold">各回の定員</span>
            <input
              className={inputClass}
              type="number"
              min="1"
              max="100"
              step="1"
              required
              value={capacity}
              onChange={(event) => setCapacity(event.target.value)}
            />
          </label>
        </div>

        <label className="block space-y-1">
          <span className="text-sm font-semibold">エリア</span>
          <input
            className={inputClass}
            value={area}
            onChange={(event) => setArea(event.target.value)}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-sm font-semibold">住所・会場</span>
          <input
            className={inputClass}
            maxLength={500}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-sm font-semibold">
            楽器（読点・カンマ区切り）
          </span>
          <input
            className={inputClass}
            value={instrumentsText}
            onChange={(event) => setInstrumentsText(event.target.value)}
            placeholder="ピアノ、ギター"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-sm font-semibold">
            ジャンル（読点・カンマ区切り）
          </span>
          <input
            className={inputClass}
            value={genresText}
            onChange={(event) => setGenresText(event.target.value)}
            placeholder="ジャズ、ポップス"
          />
        </label>

        <div>
          <p className="mb-2 text-sm font-semibold">対象ランク</p>
          <div className="flex flex-wrap gap-4">
            {["初心者", "アマ", "プロ"].map((level) => (
              <label
                key={level}
                className="flex items-center gap-2 text-sm"
              >
                <input
                  type="checkbox"
                  checked={levels.includes(level)}
                  onChange={() => toggleLevel(level)}
                />
                {level === "初心者" ? "ビギナー" : level}
              </label>
            ))}
          </div>
        </div>

        {message && (
          <p role="status" className="rounded-xl bg-gray-100 p-3 text-sm">
            {message}
          </p>
        )}

        <button
          disabled={loading || dates.length < 2 || dates.length > 16}
          className="w-full rounded-xl bg-blue-700 px-4 py-3 font-semibold text-white disabled:opacity-50"
        >
          {loading ? "登録中…" : `${dates.length}回分の募集を作成する`}
        </button>
      </form>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">作成済みの定期レッスン</h2>
        {series.length === 0 ? (
          <p className="text-sm text-gray-500">
            定期レッスンはまだありません。
          </p>
        ) : (
          series.map((item) => (
            <article
              key={item.id}
              className="rounded-2xl border border-gray-200 bg-white p-4"
            >
              <h3 className="font-semibold">{item.title}</h3>
              <p className="mt-1 text-sm text-gray-600">
                {(item.lesson_offer_series_items || [])
                  .map(
                    (occurrence) =>
                      `${occurrence.lesson_date}（${
                        occurrence.lesson_offers?.status === "open"
                          ? "受付中"
                          : occurrence.lesson_offers?.status === "closed"
                            ? "受付終了"
                            : occurrence.lesson_offers?.status || "状態不明"
                      }）`
                  )
                  .join("・")}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {(item.lesson_offer_series_items || []).map((occurrence) =>
                  occurrence.lesson_offers?.id ? (
                    <a
                      key={occurrence.id}
                      href={`/performer/lesson/${occurrence.lesson_offers.id}`}
                      className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-blue-700"
                    >
                      {occurrence.lesson_date}の募集を見る
                    </a>
                  ) : null
                )}
              </div>
            </article>
          ))
        )}
      </section>
    <FloatingFormError message={formError || (dates.length > 16 ? "16回を超えています。終了日や繰り返し条件を調整してください。" : "")} onDismiss={() => setFormError("")} />
    </main>
  );
}
