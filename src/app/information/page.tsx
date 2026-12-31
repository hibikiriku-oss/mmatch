"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Category = "guide" | "attention" | "question";
type Post = {
  id: string;
  title: string;
  body: string;
  created_at: string | null;
  category: Category;
  images: { url: string }[];
};

const TABS: { id: Category; icon: string; label: string }[] = [
  { id: "guide", icon: "📢", label: "ご案内" },
  { id: "attention", icon: "⚠️", label: "注意" },
  { id: "question", icon: "❓", label: "クエスチョン" },
];

const LINE_FRIEND_URL = "https://lin.ee/tMBiKTj";
const LIFF_APP_URL = "https://liff.line.me/2011785381-9aiN7yAT";

export default function InformationPage() {
  const router = useRouter();
  const [items, setItems] = useState<Post[]>([]);
  const [activeTab, setActiveTab] = useState<Category>("guide");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openItemId, setOpenItemId] = useState<string | null>(null);
  const [openGuideSection, setOpenGuideSection] = useState<"notification" | "home" | null>(null);
  const [openAttentionNotification, setOpenAttentionNotification] = useState(false);
  const [openQuestionSection, setOpenQuestionSection] = useState<"notification" | "home" | null>(null);

  useEffect(() => {
    const iconPreload = new window.Image();
    iconPreload.src = "/mmatch-line-icon.webp";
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

  const visibleItems = items
    .filter((item) => item.category === activeTab)
    .sort((a, b) => {
      const aHasDate = Boolean(a.created_at && !Number.isNaN(Date.parse(a.created_at)));
      const bHasDate = Boolean(b.created_at && !Number.isNaN(Date.parse(b.created_at)));
      if (aHasDate !== bHasDate) return aHasDate ? 1 : -1;
      if (!aHasDate || !bHasDate) return 0;
      return Date.parse(b.created_at!) - Date.parse(a.created_at!);
    });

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
            <button key={tab.id} type="button" role="tab" aria-selected={activeTab === tab.id}
              onClick={() => { setActiveTab(tab.id); setOpenItemId(null); }}
              className={`flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-lg px-2 py-2 font-bold transition ${activeTab === tab.id ? "bg-white text-gray-900 shadow-sm" : "text-gray-600 active:bg-gray-100"}`}>
              <span aria-hidden="true" className="text-2xl leading-none">{tab.icon}</span>
              <span className="text-xs leading-tight">{tab.label}</span>
            </button>
          ))}
        </div>

        <div hidden={activeTab !== "guide"}>
          <>
            <article className="rounded-2xl border border-green-200 bg-white p-4 shadow-sm">
              <button type="button" aria-expanded={openGuideSection === "notification"} onClick={() => setOpenGuideSection(openGuideSection === "notification" ? null : "notification")} className="flex w-full items-center justify-between gap-3 text-left">
                <span className="text-lg font-bold text-gray-900">MMatchの開き方・通知を受け取る設定</span>
                <span aria-hidden="true" className="shrink-0 text-gray-500">{openGuideSection === "notification" ? "−" : "＋"}</span>
              </button>
              {openGuideSection === "notification" && (
                <div className="mt-3 border-t border-gray-100 pt-3">
                  <p className="text-xs font-semibold text-green-700">通知を受け取るための設定</p>
                  <h3 className="mt-1 text-base font-bold text-gray-900">MMatchは専用リンクから開いてください</h3>
                  <p className="mt-2 text-sm leading-6 text-gray-700">LINEのトークからMMatchを開くときは、通常のWebアドレスではなく、こちらのLIFF専用リンクをタップしてください。</p>
                  <a href={LIFF_APP_URL} className="mt-3 block rounded-lg bg-blue-700 px-4 py-3 text-center text-sm font-bold text-white active:opacity-90">LINEでMMatchを開く</a>
                  <h3 className="mt-4 text-base font-bold text-gray-900">通知を受け取るには友だち追加も必要です</h3>
                  <p className="mt-2 text-sm leading-6 text-gray-700">応募・マッチング、ライブ・レッスン、チャットなどのお知らせを受け取るには、アプリ登録とは別に公式LINEの友だち追加が必要です。</p>
                  <a href={LINE_FRIEND_URL} target="_blank" rel="noopener noreferrer" className="mt-3 block rounded-lg bg-[#06C755] px-4 py-3 text-center text-sm font-bold text-white active:opacity-90">LINE公式アカウントを友だち追加</a>
                  <p className="mt-2 text-xs text-gray-500">QRコードは「注意」タブにも掲載しています。</p>
                </div>
              )}
            </article>
            <article className="rounded-2xl border border-blue-200 bg-white p-4 shadow-sm">
              <button type="button" aria-expanded={openGuideSection === "home"} onClick={() => setOpenGuideSection(openGuideSection === "home" ? null : "home")} className="flex w-full items-center justify-between gap-3 text-left">
                <span className="text-lg font-bold text-gray-900">MMatchをホーム画面に追加する方法</span>
                <span aria-hidden="true" className="shrink-0 text-gray-500">{openGuideSection === "home" ? "−" : "＋"}</span>
              </button>
              {openGuideSection === "home" && (
                <div className="mt-3 border-t border-gray-100 pt-3">
                  <p className="text-sm leading-6 text-gray-700">MMatchは未認証ミニアプリでも、iPhone・Androidのホーム画面にショートカットを追加して利用できます。下の案内ページを開き、お使いの端末に合った手順で追加してください。</p>
                  <a href="/shortcut" className="mt-4 flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 p-3 transition active:bg-blue-100">
                    <img src="/mmatch-line-icon.webp" alt="MMatchアイコン" width="56" height="56" loading="eager" decoding="async" fetchPriority="high" className="h-14 w-14 shrink-0 rounded-xl" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-bold text-blue-900">ホーム画面への追加方法を見る</span>
                      <span className="mt-1 block text-xs text-blue-800">iPhone・Android対応／追加後はアイコンから起動</span>
                    </span>
                    <span aria-hidden="true" className="text-xl text-blue-700">›</span>
                  </a>
                  <p className="mt-3 text-xs leading-5 text-gray-500">※この案内ページではLINEミニアプリを起動しません。LINE内ブラウザからSafari／Chromeへ移動してから、ホーム画面への追加操作を行ってください。</p>
                </div>
              )}
            </article>
          </>
          </div>

        {activeTab === "attention" && (
          <article className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm">
            <button type="button" aria-expanded={openAttentionNotification} onClick={() => setOpenAttentionNotification(!openAttentionNotification)} className="flex w-full items-center justify-between gap-3 text-left">
              <span className="text-lg font-bold text-gray-900">通知を受け取るには友だち登録が必要です</span>
              <span aria-hidden="true" className="shrink-0 text-gray-500">{openAttentionNotification ? "−" : "＋"}</span>
            </button>
            {openAttentionNotification && (
              <div className="mt-3 border-t border-gray-100 pt-3">
                <p className="text-xs font-semibold text-amber-700">大切なお知らせ</p>
                <p className="mt-3 text-sm leading-6 text-gray-700">MMatchでは、応募・マッチングに関する連絡、ライブ・レッスンのお知らせ、チャットなど、重要なお知らせをLINEで通知する場合があります。通知を受け取るには、MMatchへのアプリ登録とは別に、MMatch公式LINEを友だち追加してください。</p>
                <a href={LINE_FRIEND_URL} target="_blank" rel="noopener noreferrer" className="mt-4 block rounded-lg bg-[#06C755] px-4 py-3 text-center text-sm font-bold text-white active:opacity-90">LINE公式アカウントを友だち追加</a>
                <div className="mt-4 rounded-xl bg-gray-50 p-3 text-center">
                  <p className="text-xs font-semibold text-gray-600">または、こちらのQRコードを読み取ってください</p>
                  <img src="/line-friend-qr.svg" alt="MMatch公式LINEの友だち追加QRコード" width={540} height={540} className="mx-auto mt-2 h-auto w-full max-w-[280px]" />
                </div>
                <p className="mt-3 text-xs leading-5 text-gray-500">※友だち追加後も、公式LINEをブロックしている場合などは通知が届きません。通知の種類や配信条件によっては、友だち追加以外の条件が適用される場合があります。</p>
              </div>
            )}
          </article>
        )}

        <div hidden={activeTab !== "question"}>
          <div className="space-y-3">
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
              <p className="text-sm leading-6 text-blue-900">掲載内容で解決しない場合は、マイページのお問い合わせからご連絡ください。</p>
              <button type="button" onClick={openInquiry} className="mt-3 w-full rounded-lg bg-blue-700 px-4 py-3 text-sm font-bold text-white active:bg-blue-800">お問い合わせ画面へ</button>
            </div>
            <article className="rounded-xl border border-green-200 bg-white p-4">
              <button type="button" aria-expanded={openQuestionSection === "notification"} onClick={() => setOpenQuestionSection(openQuestionSection === "notification" ? null : "notification")} className="flex w-full items-center justify-between gap-3 text-left">
                <span className="font-bold text-gray-900">LINE通知が届かないとき</span>
                <span aria-hidden="true" className="shrink-0 text-gray-500">{openQuestionSection === "notification" ? "−" : "＋"}</span>
              </button>
              {openQuestionSection === "notification" && (
                <div className="mt-2 border-t border-gray-100 pt-2">
                  <p className="text-sm leading-6 text-gray-700">MMatch公式LINEを友だち追加しているか、ブロックしていないかをご確認ください。また、LINEトークからMMatchを開くときはLIFF専用リンクをご利用ください。</p>
                  <a href={LINE_FRIEND_URL} target="_blank" rel="noopener noreferrer" className="mt-3 block rounded-lg bg-[#06C755] px-4 py-3 text-center text-sm font-bold text-white">公式LINEを友だち追加</a>
                </div>
              )}
            </article>
            <article className="rounded-xl border border-blue-200 bg-white p-4">
              <button type="button" aria-expanded={openQuestionSection === "home"} onClick={() => setOpenQuestionSection(openQuestionSection === "home" ? null : "home")} className="flex w-full items-center justify-between gap-3 text-left">
                <span className="font-bold text-gray-900">ホーム画面にMMatchのアイコンを置くには？</span>
                <span aria-hidden="true" className="shrink-0 text-gray-500">{openQuestionSection === "home" ? "−" : "＋"}</span>
              </button>
              {openQuestionSection === "home" && (
                <div className="mt-2 border-t border-gray-100 pt-2">
                  <p className="text-sm leading-6 text-gray-700">ホーム画面への追加はSafari／Chromeで行います。LINEミニアプリを開く操作とは別です。iPhone・Androidそれぞれの手順を案内ページで確認できます。</p>
                  <a href="/shortcut" className="mt-3 flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 p-3">
                    <img src="/mmatch-line-icon.webp" alt="MMatchアイコン" width="48" height="48" loading="eager" decoding="async" fetchPriority="high" className="h-12 w-12 rounded-lg" />
                    <span className="flex-1 text-sm font-bold text-blue-800">ホーム画面への追加方法を見る</span>
                    <span aria-hidden="true" className="text-lg text-blue-700">›</span>
                  </a>
                </div>
              )}
            </article>
          </div>
        </div>

        {loading ? (
          <p className="rounded-2xl bg-white p-6 text-center text-sm text-gray-500">読み込み中…</p>
        ) : error ? (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>
        ) : visibleItems.length === 0 ? (
          activeTab !== "attention" && (
            <p className="rounded-2xl bg-white p-6 text-center text-sm text-gray-500">
              {activeTab === "guide" ? "現在公開中のご案内はありません。" : "現在公開中の回答例はありません。"}
            </p>
          )
        ) : visibleItems.map((item) => {
          const hasDate = Boolean(item.created_at && !Number.isNaN(Date.parse(item.created_at)));
          return (
            <article key={item.id} className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
              {hasDate && <p className="text-xs text-gray-500">{new Date(item.created_at!).toLocaleDateString("ja-JP")}</p>}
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
          );
        })}
      </div>
    </main>
  );
}
