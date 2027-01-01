"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import PublicMediaGallery from "@/components/PublicMediaGallery";
import liff from "@line/liff";

type LiveEventDetail = {
  id: string;
  host_performer_id: string;
  title: string;
  description: string | null;
  area: string;
  venue: string | null;
  event_date: string;
  start_time: string;
  end_time: string | null;
  capacity: number;
  min_participants: number;
  application_deadline: string;
  status: string;
  participant_count: number;
  is_mine: boolean;
  has_joined: boolean;
  has_participated: boolean;
  performers: { name: string | null; users?: { display_name: string | null } | null } | null;
  participants: { name: string }[];
};

function formatDate(value: string) {
  return new Date(`${value}T00:00:00+09:00`).toLocaleDateString("ja-JP", {
    year: "numeric", month: "long", day: "numeric", weekday: "short", timeZone: "Asia/Tokyo",
  });
}

export default function PerformerLiveEventDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [event, setEvent] = useState<LiveEventDetail | null>(null);
  const [returnToMyEvents, setReturnToMyEvents] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const goBack = () => {
    const returnTo = new URLSearchParams(window.location.search).get("returnTo");
    router.push(returnTo === "/performer/my-events" ? "/performer/my-events" : "/performer/live-events?mode=discover");
  };

  useEffect(() => {
    setReturnToMyEvents(new URLSearchParams(window.location.search).get("returnTo") === "/performer/my-events");
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LINEログインの設定がありません。");
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) { liff.login(); return; }
        const idToken = liff.getIDToken();
        if (!idToken) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
        const response = await fetch(`/api/live-events/${encodeURIComponent(params.id)}`, {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "イベント詳細を取得できません。");
        if (alive) setEvent(data.event ?? null);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "イベント詳細を取得できません。");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [params.id]);

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 py-6 text-gray-900">
      <button type="button" onClick={goBack} className="mb-4 text-sm text-blue-700">
        ← {returnToMyEvents ? "マイイベントに戻る" : "ライブ一覧に戻る"}
      </button>
      {loading ? (
        <p className="py-12 text-center text-gray-500">読み込み中…</p>
      ) : error || !event ? (
        <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">{error || "イベントが見つかりません。"}</p>
      ) : (
        <article className="space-y-5 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <h1 className="text-2xl font-bold">{event.title}</h1>
            <span className="shrink-0 rounded-full bg-gray-100 px-3 py-1 text-xs">{event.status === "cancelled" ? "中止" : event.status === "open" ? "募集中" : "受付終了"}</span>
          </div>
          <section className="space-y-3 text-sm">
            <div><p className="text-gray-500">開催日時</p><p className="font-semibold">{formatDate(event.event_date)} {event.start_time?.slice(0,5)}{event.end_time ? `〜${event.end_time.slice(0,5)}` : "〜"}</p></div>
            <div><p className="text-gray-500">開催エリア・会場</p><p>{event.area}{event.venue ? ` / ${event.venue}` : ""}</p></div>
            <div><p className="text-gray-500">主催</p><p>{event.performers?.name || event.performers?.users?.display_name || "演奏者"}</p></div>
            <div><p className="text-gray-500">観客人数</p><p>{event.participant_count}/{event.capacity}人（最低参加人数：{event.min_participants}人）</p></div>
            <div><p className="text-gray-500">募集締切</p><p>{new Date(event.application_deadline).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</p></div>
          </section>
          {event.description && <section><h2 className="font-bold">イベント内容</h2><p className="mt-2 whitespace-pre-wrap text-sm leading-6">{event.description}</p></section>}
          {(event.is_mine || event.has_participated) && (
            <button
              type="button"
              onClick={() => router.push(`/performer/live-events/${event.id}/chat`)}
              className="w-full rounded-xl bg-black px-4 py-3 font-bold text-white"
            >
              💬 グループチャットを開く
            </button>
          )}
          <PublicMediaGallery scopeType="live_event" scopeId={event.id} title="ライブ募集画像" />
          <PublicMediaGallery scopeType="performer_profile" scopeId={event.host_performer_id} title="主催者プロフィール画像" />
          <section><h2 className="font-bold">観客</h2>{event.participants.length ? <ul className="mt-2 space-y-1 text-sm">{event.participants.map((participant, index) => <li key={index}>{participant.name}</li>)}</ul> : <p className="mt-2 text-sm text-gray-500">観客はまだいません</p>}</section>
          {event.is_mine && (
            <button type="button"
              onClick={() => router.push(`/participant-management/live_event/${encodeURIComponent(event.id)}?returnTo=${encodeURIComponent(`/performer/live-events/${event.id}`)}`)}
              className="w-full rounded-xl border-2 border-blue-300 bg-blue-50 px-4 py-3.5 text-sm font-bold text-blue-800 shadow-sm">
              👥 参加者リスト・当日QRチケット
            </button>
          )}
          {event.is_mine && ["open", "closed"].includes(event.status) && <button type="button" onClick={() => router.push(`/performer/live-events?mode=host&edit=${encodeURIComponent(event.id)}`)} className="w-full rounded-xl bg-blue-700 px-4 py-3 font-bold text-white">このライブを編集</button>}
        </article>
      )}
    </main>
  );
}
