"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Category = "guide" | "attention" | "question";
type Post = {
  id: string;
  title: string;
  body: string;
  created_at: string;
  category: Category;
  images: { url: string }[];
};

const TABS: { id: Category; icon: string; label: string }[] = [
  { id: "guide", icon: "📢", label: "ご案内" },
  { id: "attention", icon: "⚠️", label: "注意" },
  { id: "question", icon: "❓", label: "クエスチョン" },
];

export default function InformationPage() {
  const router = useRouter();
  const [items, setItems] = useState<Post[]>([]);
  const [activeTab, setActiveTab] = useState<Category>("guide");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openItemId, setOpenItemId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await fetch("/api/information", { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "情報を取得できませんでした");
        if (active) setItems(data.items ?? []);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "読み込みに失敗しました");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  const visibleItems = items.filter((item) => item.category === activeTab);

  function openInquiry() {
    const returnTo = new URLSearchParams(window.location.search).get("returnTo");
    const role = returnTo === "facility" ? "facility" : "performer";
    router.push(`/inquiry?returnTo=${role}`);
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-6">
      <div className="mx-auto max-w-md space-y-4">
        <button type="button" onClick={() => router.back()} className="text-sm font-semibold text-gray-600">← 戻る</button>
        <header>
          <h1 className="text-2xl font-bold text-gray-900">インフォメーション</h1>
          <p className="mt-2 text-sm text-gray-600">MMatchからのお知らせ・ご案内です。</p>
        </header>

        <div role="tablist" aria-label="インフォメーション区分" className="grid grid-cols-3 gap-2 rounded-xl bg-gray-200 p-1">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => { setActiveTab(tab.id); setOpenItemId(null); }}
              className={`flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-lg px-2 py-2 font-bold transition ${activeTab === tab.id ? "bg-white text-gray-900 shadow-sm" : "text-gray-600 active:bg-gray-100"}`}
            >
              <span aria-hidden="true" className="text-2xl leading-none">{tab.icon}</span>
              <span className="text-xs leading-tight">{tab.label}</span>
            </button>
          ))}
        </div>

        {activeTab === "question" && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
            <p className="text-sm leading-6 text-blue-900">掲載内容で解決しない場合は、マイページのお問い合わせからご連絡ください。</p>
            <button type="button" onClick={openInquiry} className="mt-3 w-full rounded-lg bg-blue-700 px-4 py-3 text-sm font-bold text-white active:bg-blue-800">
              お問い合わせ画面へ
            </button>
          </div>
        )}

        {loading ? (
          <p className="rounded-2xl bg-white p-6 text-center text-sm text-gray-500">読み込み中…</p>
        ) : error ? (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>
        ) : visibleItems.length === 0 ? (
          <p className="rounded-2xl bg-white p-6 text-center text-sm text-gray-500">
            {activeTab === "guide" ? "現在公開中のご案内はありません。" : activeTab === "attention" ? "現在公開中の注意事項はありません。" : "現在公開中の回答例はありません。"}
          </p>
        ) : visibleItems.map((item) => (
          <article key={item.id} className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <p className="text-xs text-gray-500">{new Date(item.created_at).toLocaleDateString("ja-JP")}</p>
            <button type="button" aria-expanded={openItemId === item.id} aria-controls={`information-body-${item.id}`} onClick={() => setOpenItemId(openItemId === item.id ? null : item.id)} className="mt-2 flex w-full items-center justify-between gap-3 text-left">
              <span className="text-lg font-bold text-gray-900">{item.title}</span>
              <span aria-hidden="true" className="shrink-0 text-gray-500">{openItemId === item.id ? "−" : "＋"}</span>
            </button>
            {openItemId === item.id && (
              <div id={`information-body-${item.id}`} className="mt-3 border-t border-gray-100 pt-3">
                <p className="whitespace-pre-wrap break-words text-sm leading-6 text-gray-700">{item.body}</p>
                {item.images?.length > 0 && (
                  <div className="mt-4 space-y-3">
                    {item.images.map((image, index) => <img key={item.id + "-" + index} src={image.url} alt="" loading="lazy" className="h-auto w-full rounded-xl object-contain" />)}
                  </div>
                )}
              </div>
            )}
          </article>
        ))}
      </div>
    </main>
  );
}
