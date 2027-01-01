"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import MatchReminderSettings from "@/components/MatchReminderSettings";

type CalendarEvent = {
  id: string;
  title: string;
  date: string;
  start: string;
  end: string | null;
  place: string;
  kind: "live" | "performance" | "lesson" | "rental";
  status: string;
  detailPath: string;
};
type LiveEventRow = {
  id: string; title: string; area: string; venue: string | null; event_date: string;
  start_time: string; end_time: string | null; status: string; is_mine: boolean;
  has_joined: boolean; participation_status: string | null;
};
type MatchRow = {
  id: string; status: string; performance_status: string;
  performance_requests: { title: string; performance_date: string; start_time: string; end_time: string;
    area: string | null; venue_address: string | null; status: string; request_type?: string } | null;
};
type LessonRow = {
  id: string; offer_id: string; title: string; lesson_date: string | null; start_time: string | null; end_time: string | null;
  area: string | null; address: string | null; role: string; application_status: string | null;
};
const todayInJapan = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
const formatDate = (value: string) => new Date(`${value}T00:00:00+09:00`).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "long", day: "numeric", weekday: "short" });
const timeText = (value: string) => value?.slice(0, 5) || "時間未設定";
const escapeIcs = (value: string) => value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
const icsDate = (date: string, time: string) => `${date.replace(/-/g, "")}T${time.replace(/:/g, "").slice(0, 4)}00`;

export default function PerformerCalendarPage() {
  const router = useRouter();
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedDate, setSelectedDate] = useState(todayInJapan());
  const [reminderToken, setReminderToken] = useState("");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LINEログインの設定がありません。");
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) { liff.login(); return; }
        const idToken = liff.getIDToken();
        const accessToken = liff.getAccessToken();
        if (!idToken || !accessToken) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
        if (alive) setReminderToken(idToken);
        const [liveResponse, matchResponse, lessonResponse] = await Promise.all([
          fetch("/api/live-events?scope=personal", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" }),
          fetch("/api/performer/matches", { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" }),
          fetch("/api/performer/lesson-history", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" }),
        ]);
        const [liveData, matchData, lessonData] = await Promise.all([liveResponse.json(), matchResponse.json(), lessonResponse.json()]);
        if (!liveResponse.ok) throw new Error(liveData.error || "ライブ予定を取得できません。");
        if (!matchResponse.ok) throw new Error(matchData.error || "演奏予定を取得できません。");
        if (!lessonResponse.ok && lessonResponse.status !== 404) throw new Error(lessonData.error || "レッスン予定を取得できません。");
        const liveEvents: CalendarEvent[] = (Array.isArray(liveData.events) ? liveData.events as LiveEventRow[] : [])
          .filter(e => e.status !== "cancelled" && e.participation_status !== "cancelled" && (e.is_mine || e.has_joined))
          .map(e => ({ id: `live-${e.id}`, title: e.title, date: e.event_date, start: e.start_time, end: e.end_time,
            place: [e.area, e.venue].filter(Boolean).join(" / "), kind: "live", status: e.status,
            detailPath: `/performer/live-events/${e.id}` }));
        const matches: CalendarEvent[] = (Array.isArray(matchData.matches) ? matchData.matches as MatchRow[] : [])
          .filter(m => m.status !== "cancelled" && m.performance_status !== "cancelled" && m.performance_requests?.status !== "cancelled" && !!m.performance_requests)
          .map(m => { const r = m.performance_requests!; return { id: `match-${m.id}`, title: r.title, date: r.performance_date,
            start: r.start_time, end: r.end_time, place: [r.area, r.venue_address].filter(Boolean).join(" / "),
            kind: r.request_type === "rental" ? "rental" : "performance", status: m.performance_status, detailPath: `/performer/matches/${m.id}` }; });
        const lessons: CalendarEvent[] = (Array.isArray(lessonData.lessons) ? lessonData.lessons as LessonRow[] : [])
          .filter(l => l.application_status === "matched" && !!l.lesson_date && !!l.start_time)
          .map(l => ({ id: `lesson-${l.id}`, title: l.title, date: l.lesson_date!, start: l.start_time!, end: l.end_time,
            place: [l.area, l.address].filter(Boolean).join(" / "), kind: "lesson", status: "matched",
            detailPath: `/performer/lesson/${l.offer_id}` }));
        if (alive) setEvents([...liveEvents, ...matches, ...lessons].sort((a, b) => `${a.date}T${a.start}`.localeCompare(`${b.date}T${b.start}`)));
      } catch (e) { if (alive) setError(e instanceof Error ? e.message : "予定を取得できませんでした。"); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, []);

  const eventsByDate = useMemo(() => events.reduce<Record<string, CalendarEvent[]>>((acc, event) => {
    (acc[event.date] ||= []).push(event); return acc;
  }, {}), [events]);
  const calendarDays = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [month]);
  const selectedEvents = eventsByDate[selectedDate] || [];
  const moveMonth = useCallback((amount: number) => setMonth(current => new Date(current.getFullYear(), current.getMonth() + amount, 1)), []);

  const exportIcs = () => {
    const upcoming = events.filter(e => e.date >= todayInJapan());
    if (!upcoming.length) { setError("書き出せる今後の予定がありません。"); return; }
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//MMatch//Calendar//JA", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
    for (const event of upcoming) {
      const start = icsDate(event.date, event.start);
      const endTime = event.end || (() => { const [hour, minute] = event.start.split(":").map(Number); const total = (hour * 60 + minute + 60) % (24 * 60); return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`; })();
      const end = icsDate(event.date, endTime);
      lines.push("BEGIN:VEVENT", `UID:${escapeIcs(event.id)}@hakotohito`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`,
        `DTSTART;TZID=Asia/Tokyo:${start}`, `DTEND;TZID=Asia/Tokyo:${end}`, `SUMMARY:${escapeIcs(event.title)}`,
        `LOCATION:${escapeIcs(event.place)}`, `DESCRIPTION:${event.kind === "live" ? "ライブ募集" : "成立した演奏予定"}`, "END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob); const anchor = document.createElement("a");
    anchor.href = url; anchor.download = `mmatch-calendar-${monthKey(month)}.ics`;
    document.body.appendChild(anchor); anchor.click(); anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <main className="mx-auto min-h-screen max-w-3xl px-4 py-6 text-gray-900">
    <button onClick={() => router.push("/performer/home")} className="mb-3 text-sm text-blue-700">← ホームに戻る</button>
    <header className="mb-5">
      <h1 className="text-2xl font-bold whitespace-nowrap">📅 マイカレンダー</h1>
      <p className="mt-2 text-sm leading-6 text-gray-600">自分のライブ・参加ライブと、マッチングが成立した演奏・レッスン・レンタルなどの予定を月ごとに確認できます</p>
    </header>
    {reminderToken && <MatchReminderSettings token={reminderToken} />}
    <section className="mb-5">
      <h2 className="text-lg font-bold">{formatDate(selectedDate)}の予定</h2>
      {loading ? <p className="py-6 text-center text-gray-500">読み込み中…</p> : selectedEvents.length === 0 ? <p className="mt-3 rounded-xl bg-gray-50 p-4 text-sm text-gray-500">この日の予定はありません。</p> : <div className="mt-3 space-y-3">{selectedEvents.map(event => <article key={event.id} className="rounded-2xl border border-gray-200 p-4"><div className="flex items-center gap-2"><span className={`rounded-full px-2 py-1 text-xs font-semibold ${event.kind === "live" ? "bg-purple-50 text-purple-700" : event.kind === "lesson" ? "bg-amber-50 text-amber-700" : event.kind === "rental" ? "bg-sky-50 text-sky-700" : "bg-emerald-50 text-emerald-700"}`}>{event.kind === "live" ? "ライブ" : event.kind === "lesson" ? "レッスン" : event.kind === "rental" ? "レンタル" : "演奏予定"}</span><span className="text-sm text-gray-600">{timeText(event.start)}{event.end ? `〜${timeText(event.end)}` : "〜"}</span></div><h3 className="mt-2 font-bold">{event.title}</h3>{event.place && <p className="mt-1 text-sm text-gray-600">📍 {event.place}</p>}<button onClick={() => router.push(event.detailPath)} className="mt-3 text-sm font-semibold text-blue-700">詳細を確認 →</button></article>)}</div>}
    </section>
    <div className="mt-5 rounded-2xl border border-gray-200 bg-white p-3 shadow-sm">
      <div className="mb-3 flex items-center justify-between"><button aria-label="前の月" onClick={() => moveMonth(-1)} className="rounded-lg px-3 py-2 text-lg">‹</button><h2 className="font-bold">{month.getFullYear()}年{month.getMonth() + 1}月</h2><button aria-label="次の月" onClick={() => moveMonth(1)} className="rounded-lg px-3 py-2 text-lg">›</button></div>
      <div className="grid grid-cols-7 text-center text-xs font-semibold text-gray-500">{["日", "月", "火", "水", "木", "金", "土"].map(d => <div key={d} className="py-2">{d}</div>)}</div>
      <div className="grid grid-cols-7 gap-1">{calendarDays.map((day, index) => { const key = `${day.getFullYear()}-${String(day.getMonth()+1).padStart(2,"0")}-${String(day.getDate()).padStart(2,"0")}`; const dayEvents = eventsByDate[key] || []; const inMonth = day.getMonth() === month.getMonth(); return <button key={`${key}-${index}`} onClick={() => setSelectedDate(key)} aria-pressed={selectedDate === key} className={`flex min-h-14 flex-col items-center rounded-xl border p-1 text-sm ${inMonth ? "" : "opacity-30"} ${selectedDate === key ? "border-blue-600 bg-blue-50" : "border-transparent hover:bg-gray-50"} ${key === todayInJapan() ? "font-bold text-blue-700" : ""}`}><span>{day.getDate()}</span><span className="mt-1 flex gap-1">{dayEvents.slice(0,3).map(e => <i key={e.id} className={`h-1.5 w-1.5 rounded-full ${e.kind === "live" ? "bg-purple-500" : e.kind === "lesson" ? "bg-amber-500" : e.kind === "rental" ? "bg-sky-500" : "bg-emerald-500"}`} />)}</span></button>; })}</div>
      <div className="mt-3 flex flex-wrap gap-4 border-t border-gray-100 pt-3 text-xs text-gray-600"><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-purple-500"/>ライブ</span><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-500"/>演奏予定</span><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-500"/>レッスン</span><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-sky-500"/>レンタル</span></div>
    </div>
    {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    <p className="mt-6 text-xs leading-5 text-gray-500">今後の予定をiCalendar（.ics）形式で書き出せます。Googleカレンダーなどへの自動同期・双方向同期には対応していません。</p>
    <button onClick={exportIcs} disabled={loading} className="mt-4 w-full rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-800 disabled:opacity-40">外部カレンダー用に書き出す</button>
  </main>;
}
