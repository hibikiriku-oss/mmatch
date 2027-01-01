"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import MatchReminderSettings from "@/components/MatchReminderSettings";
import { downloadCalendarIcs } from "@/lib/calendar-ics";

type CalendarEvent = {
  id: string;
  title: string;
  date: string;
  start: string;
  end: string | null;
  place: string;
  status: "scheduled" | "completed" | "cancelled";
  category: string;
  detailPath: string;
};

type FacilityRequestRow = {
  id: string;
  title: string;
  performance_date: string;
  start_time: string;
  end_time: string | null;
  area: string | null;
  venue_address?: string | null;
  request_type: string | null;
  status: string;
  display_status?: string;
};

const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;

const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

export default function FacilityCalendarPage() {
  const router = useRouter();
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [selectedDate, setSelectedDate] = useState(today());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reminderToken, setReminderToken] = useState("");

  useEffect(() => {
    let alive = true;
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
        if (!idToken) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
        if (alive) setReminderToken(idToken);
        const response = await fetch("/api/facility/requests", {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "予定を取得できませんでした。");
        const rows = Array.isArray(data.requests) ? data.requests as FacilityRequestRow[] : [];
        const normalized = rows.flatMap((request) => {
          if (!request.performance_date || !request.start_time) return [];
          const effectiveStatus = String(request.display_status || request.status || "").toLowerCase();
          if (effectiveStatus === "cancelled" || effectiveStatus === "canceled") return [];
          const status = effectiveStatus === "completed" ? "completed" : "scheduled";
          const type = request.request_type === "festival" ? "live" : request.request_type;
          const category = type === "rental" ? "レンタル" : type === "live" ? "ライブ" : type === "session" ? "セッション" : "演奏依頼";
          return [{
            id: request.id,
            title: request.title,
            date: request.performance_date,
            start: request.start_time,
            end: request.end_time,
            place: [request.area, request.venue_address].filter(Boolean).join(" / "),
            status,
            category,
            detailPath: `/facility/requests/${request.id}`,
          } satisfies CalendarEvent];
        });
        if (alive) setEvents(normalized.sort((a, b) => `${a.date}T${a.start}`.localeCompare(`${b.date}T${b.start}`)));
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "予定を取得できませんでした。");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const eventsByDate = useMemo(() => events.reduce<Record<string, CalendarEvent[]>>((acc, event) => {
    (acc[event.date] ||= []).push(event);
    return acc;
  }, {}), [events]);
  const days = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [month]);
  const selectedEvents = eventsByDate[selectedDate] || [];

  const exportIcs = () => {
    const upcoming = events.filter(event => event.date >= today());
    if (!upcoming.length) {
      setError("書き出せる今後の予定がありません。");
      return;
    }
    downloadCalendarIcs(
      upcoming.map(event => ({
        id: event.id,
        title: event.title,
        date: event.date,
        start: event.start,
        end: event.end,
        place: event.place,
        description: event.category + "（マッチング成立）",
      })),
      `mmatch-facility-calendar-${monthKey(month)}.ics`,
    );
  };

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-4 py-6 text-gray-900">
      <button type="button" onClick={() => router.push("/facility/home")} className="mb-3 text-sm text-blue-700">← ホームに戻る</button>
      <header className="mb-5">
        <h1 className="text-2xl font-bold">📅 マイカレンダー</h1>
        <p className="mt-2 text-sm leading-6 text-gray-600">募集を登録した案件と、マッチングが成立した案件を月ごとに確認できます。</p>
      </header>
      {loading ? <p className="py-8 text-center text-gray-500">読み込み中…</p> : (
        <>
          <section className="mb-5">
            <h2 className="text-lg font-bold">{new Date(`${selectedDate}T00:00:00+09:00`).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "long", day: "numeric", weekday: "short" })}の予定</h2>
            {selectedEvents.length === 0 ? <p className="mt-3 rounded-xl bg-gray-50 p-4 text-sm text-gray-500">この日の予定はありません。</p> : (
              <div className="mt-3 space-y-3">
                {selectedEvents.map((event) => (
                  <button key={event.id} type="button" onClick={() => router.push(event.detailPath)} className="w-full rounded-2xl border border-gray-200 bg-white p-4 text-left">
                    <span className="text-xs font-semibold text-emerald-700">{event.category}・{event.status === "completed" ? "完了" : "施設登録案件"}</span>
                    <h3 className="mt-1 font-bold">{event.title}</h3>
                    <p className="mt-1 text-sm text-gray-600">{event.start.slice(0, 5)} ～ {event.end?.slice(0, 5) ?? "時間未設定"}</p>
                    {event.place && <p className="mt-1 text-sm text-gray-600">📍 {event.place}</p>}
                    <p className="mt-2 text-xs text-blue-700">詳細を確認 →</p>
                  </button>
                ))}
              </div>
            )}
          </section>
          <section className="rounded-2xl border border-gray-200 bg-white p-3">
            <div className="mb-3 flex items-center justify-between">
              <button type="button" aria-label="前の月" onClick={() => setMonth(d => new Date(d.getFullYear(), d.getMonth() - 1, 1))} className="rounded-lg px-3 py-2 text-lg">‹</button>
              <h2 className="font-bold">{month.getFullYear()}年{month.getMonth() + 1}月</h2>
              <button type="button" aria-label="次の月" onClick={() => setMonth(d => new Date(d.getFullYear(), d.getMonth() + 1, 1))} className="rounded-lg px-3 py-2 text-lg">›</button>
            </div>
            <div className="grid grid-cols-7 text-center text-xs font-semibold text-gray-500">{["日", "月", "火", "水", "木", "金", "土"].map(d => <div key={d} className="py-2">{d}</div>)}</div>
            <div className="grid grid-cols-7 gap-1">
              {days.map((day, index) => {
                const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
                const inMonth = day.getMonth() === month.getMonth();
                const hasEvents = (eventsByDate[key] || []).length > 0;
                return <button key={`${key}-${index}`} type="button" onClick={() => setSelectedDate(key)} aria-pressed={selectedDate === key} className={`flex min-h-14 flex-col items-center rounded-xl border p-1 text-sm ${inMonth ? "" : "opacity-30"} ${selectedDate === key ? "border-blue-600 bg-blue-50" : "border-transparent hover:bg-gray-50"} ${key === today() ? "font-bold text-blue-700" : ""}`}>
                  <span>{day.getDate()}</span>
                  {hasEvents && <span className="mt-1 h-1.5 w-1.5 rounded-full bg-emerald-500" />}
                </button>;
              })}
            </div>
          </section>
        </>
      )}
      {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {reminderToken && <div className="mt-6"><MatchReminderSettings token={reminderToken} description="募集した案件とマッチングした案件の当日にLINEでお知らせします。" /></div>}
      <section className="mt-8 border-t border-gray-100 pt-6">
        <p className="text-xs leading-5 text-gray-500">今後の予定をiCalendar（.ics）形式で書き出せます。Googleカレンダーなどへの自動同期・双方向同期には対応していません。</p>
        <button type="button" onClick={exportIcs} disabled={loading} className="mt-4 w-full rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-800 disabled:opacity-40">外部カレンダー用に書き出す</button>
      </section>
    </main>
  );
}
