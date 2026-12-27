"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import { requireLineIdToken } from "@/lib/require-line-id-token";

type Review = {
  id: string;
  rating: number;
  comment: string | null;
  created_at: string;
  reviewer_name: string;
};
type ReviewData = {
  average_rating: number;
  review_count: number;
  reviews: Review[];
};

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("ja-JP", {
    year: "numeric", month: "2-digit", day: "2-digit",
  });
}
function renderStars(rating: number) {
  const safeRating = Math.max(0, Math.min(5, Math.round(rating)));
  return "★".repeat(safeRating) + "☆".repeat(5 - safeRating);
}

export default function FacilityReviewsPage() {
  const router = useRouter();
  const returnHome = () => router.push("/facility/mypage");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reviewData, setReviewData] = useState<ReviewData | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadReviews() {
      try {
        const sessionResponse = await fetch("/api/proxy-operation/session", { cache: "no-store" });
        const sessionData = await sessionResponse.json();
        if (!sessionResponse.ok) throw new Error(sessionData.error || "代理操作状態を確認できませんでした。");
        const isProxyMode = sessionData.active === true;
        if (isProxyMode && sessionData.role !== "facility") throw new Error("施設アカウントで操作してください。");

        let headers: HeadersInit = {};
        if (!isProxyMode) {
          const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
          if (!liffId) throw new Error("LINEログインの設定がありません。");
          await liff.init({ liffId, withLoginOnExternalBrowser: true });
          if (!liff.isLoggedIn()) { liff.login(); return; }
          headers = { Authorization: `Bearer ${requireLineIdToken(liff.getIDToken())}` };
        }

        const response = await fetch("/api/facilities/profile/reviews", { headers, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "評価情報を取得できませんでした。");
        if (!cancelled) setReviewData(data);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "評価情報を取得できませんでした。");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadReviews();
    return () => { cancelled = true; };
  }, []);

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-md px-4 py-6">
        <button type="button" onClick={returnHome} className="text-sm text-gray-500">← マイページに戻る</button>
        <header className="mb-6 mt-6">
          <h1 className="mt-1 text-2xl font-bold">受け取った評価</h1>
          <p className="mt-2 text-sm text-gray-500">演奏者から受け取った施設への評価とコメントを確認できます。</p>
        </header>
        {loading ? (
          <section className="rounded-2xl bg-white p-6 text-center"><p className="text-gray-500">評価を読み込んでいます…</p></section>
        ) : error ? (
          <section className="rounded-2xl border border-red-200 bg-white p-5">
            <p className="text-sm text-red-600">{error}</p>
            <button type="button" onClick={returnHome} className="mt-4 w-full rounded-xl bg-black p-3 font-bold text-white">マイページに戻る</button>
          </section>
        ) : !reviewData || reviewData.review_count === 0 ? (
          <section className="rounded-2xl bg-white p-6 text-center">
            <div className="text-4xl">⭐</div>
            <h2 className="mt-3 font-bold">まだ評価はありません</h2>
            <p className="mt-2 text-sm leading-6 text-gray-500">マッチングした演奏者から評価が届くと、ここに表示されます。</p>
          </section>
        ) : (
          <>
            <section className="mb-4 rounded-2xl border border-gray-200 bg-white p-5">
              <p className="text-xs font-bold text-gray-400">FACILITY RATING</p>
              <div className="mt-2 flex items-center gap-4">
                <span className="text-4xl font-bold">{Number(reviewData.average_rating).toFixed(1)}</span>
                <div>
                  <p className="text-xl tracking-wide text-yellow-500">{renderStars(reviewData.average_rating)}</p>
                  <p className="mt-1 text-sm text-gray-500">{reviewData.review_count}件の評価</p>
                </div>
              </div>
            </section>
            <div className="space-y-3">
              {reviewData.reviews.map((review) => (
                <article key={review.id} className="rounded-2xl border border-gray-200 bg-white p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-bold">{review.reviewer_name || "匿名ユーザー"}</p>
                      <p className="mt-1 tracking-wide text-yellow-500">{renderStars(review.rating)}</p>
                    </div>
                    <time className="shrink-0 text-xs text-gray-400">{formatDate(review.created_at)}</time>
                  </div>
                  <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-gray-700">{review.comment?.trim() || "コメントはありません。"}</p>
                </article>
              ))}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
