"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import OperationResultModal from "@/components/OperationResultModal";

type Performer = {
  id: string;
  name: string | null;
  area: string | null;
  areas: string[];
  instruments: string[] | null;
  genres: string[] | null;
  bio: string | null;
  status_level: string | null;
  is_mine: boolean;
  users?: {
    display_name: string | null;
    picture_url: string | null;
    avatar_type: "line" | "emoji" | "media" | null;
    avatar_emoji: string | null;
  } | null;
};

export default function PerformerDirectoryPage() {
  const router = useRouter();
  const [performers, setPerformers] = useState<Performer[]>([]);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [keyword, setKeyword] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        await liff.init({ liffId: process.env.NEXT_PUBLIC_LIFF_ID!, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) { liff.login(); return; }
        const token = liff.getAccessToken();
        if (!token) throw new Error("LINEの認証情報を取得できません。再ログインしてください。");
        const headers = { Authorization: `Bearer ${token}` };
        const [directoryResponse, favoritesResponse] = await Promise.all([
          fetch("/api/performers", { headers, cache: "no-store" }),
          fetch("/api/favorites", { headers, cache: "no-store" }),
        ]);
        const [directoryData, favoritesData] = await Promise.all([directoryResponse.json(), favoritesResponse.json()]);
        if (!directoryResponse.ok) throw new Error(directoryData.error || "演奏者一覧を取得できませんでした");
        if (!favoritesResponse.ok) throw new Error(favoritesData.error || "お気に入りを取得できませんでした");
        if (!active) return;
        setPerformers(directoryData.performers ?? []);
        setFavoriteIds(new Set((favoritesData.favorites ?? []).map((item: { target_performer_id?: string | null }) => item.target_performer_id).filter(Boolean)));
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "読み込みに失敗しました");
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, []);

  const visiblePerformers = useMemo(() => {
    const query = keyword.normalize("NFKC").trim().toLocaleLowerCase("ja-JP");
    return performers.filter((performer) => {
      if (performer.is_mine) return false;
      if (!query) return true;
      const searchable = [performer.name, performer.area, ...(performer.areas ?? []), ...(performer.instruments ?? []), ...(performer.genres ?? [])].filter(Boolean).join(" ").normalize("NFKC").toLocaleLowerCase("ja-JP");
      return searchable.includes(query);
    });
  }, [performers, keyword]);

  async function toggleFavorite(performer: Performer) {
    if (busyId) return;
    try {
      setBusyId(performer.id);
      const token = liff.getAccessToken();
      if (!token) throw new Error("LINEの認証情報を取得できません。再ログインしてください。");
      const isFavorite = favoriteIds.has(performer.id);
      const response = await fetch("/api/favorites", {
        method: isFavorite ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ targetPerformerId: performer.id }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "お気に入りを変更できませんでした");
      setFavoriteIds((current) => {
        const next = new Set(current);
        if (isFavorite) next.delete(performer.id);
        else next.add(performer.id);
        return next;
      });
      setOperationResult({ kind: "success", title: isFavorite ? "お気に入りを解除しました" : "お気に入りに登録しました", message: `${performer.name || "演奏者"}をお気に入り${isFavorite ? "一覧から解除" : "に登録"}しました。` });
    } catch (err) {
      const message = err instanceof Error ? err.message : "お気に入りを変更できませんでした";
      setOperationResult({ kind: "error", title: "お気に入りを変更できませんでした", message });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-6">
      <div className="mx-auto max-w-md space-y-4">
        <button type="button" onClick={() => router.push("/performer/home")} className="text-sm text-gray-500">← ホームに戻る</button>
        <header>
          <h1 className="text-2xl font-bold text-gray-900">演奏者を探す</h1>
          <p className="mt-2 text-sm text-gray-600">気になる演奏者をお気に入りに登録すると、その人がライブ・レッスン情報を登録したときに通知を受け取れます。</p>
        </header>
        <button type="button" onClick={() => router.push("/performer/favorites")} className="w-full rounded-xl border border-yellow-200 bg-yellow-50 px-4 py-3 text-sm font-bold text-yellow-800">⭐ お気に入り一覧・通知設定</button>
        <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="名前・エリア・楽器・ジャンルで検索" className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-sm" />
        {loading ? <p className="rounded-xl bg-white p-6 text-center text-sm text-gray-500">読み込み中…</p>
          : error ? <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">{error}</p>
          : visiblePerformers.length === 0 ? <p className="rounded-xl bg-white p-6 text-center text-sm text-gray-500">該当する演奏者はいません。</p>
          : <div className="space-y-3">
            {visiblePerformers.map((performer) => {
              const user = performer.users;
              const isFavorite = favoriteIds.has(performer.id);
              return (
                <article key={performer.id} className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm">
                  <div className="flex items-center gap-3">
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-gray-100 text-2xl">
                      {user?.avatar_type === "emoji" && user.avatar_emoji ? user.avatar_emoji : user?.picture_url ? <img src={user.picture_url} alt="" className="h-full w-full object-cover" /> : "🎹"}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate font-bold text-gray-900">{performer.name || user?.display_name || "演奏者"}</h2>
                      <p className="mt-1 text-xs text-gray-500">{performer.areas?.join("・") || performer.area || "活動エリア未設定"}</p>
                    </div>
                  </div>
                  {(performer.instruments?.length || performer.genres?.length) ? <p className="mt-3 text-xs leading-5 text-gray-600">{[...(performer.instruments ?? []), ...(performer.genres ?? [])].join("・")}</p> : null}
                  {performer.bio ? <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-xs leading-5 text-gray-500">{performer.bio}</p> : null}
                  <button type="button" onClick={() => toggleFavorite(performer)} disabled={busyId === performer.id} className={`mt-4 w-full rounded-xl px-4 py-3 text-sm font-bold disabled:opacity-50 ${isFavorite ? "border border-yellow-200 bg-yellow-50 text-yellow-800" : "bg-black text-white"}`}>
                    {busyId === performer.id ? "変更中…" : isFavorite ? "⭐ お気に入り登録中（解除する）" : "☆ お気に入りに登録"}
                  </button>
                </article>
              );
            })}
          </div>}
      </div>
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </main>
  );
}
