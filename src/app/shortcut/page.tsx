import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "MMatchを開く",
  description: "ホーム画面からMMatchをすぐに開けます。",
  robots: {
    index: false,
    follow: false,
  },
};

const MINI_APP_URL = "https://miniapp.line.me/2011785381-9aiN7yAT";

export default function ShortcutPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-5 py-10 text-slate-900">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto flex h-28 w-28 items-center justify-center">
          <img
            src="/mmatch-icon.svg"
            alt="MMatch"
            className="h-28 w-28 rounded-[1.7rem] shadow-xl"
          />
        </div>

        <p className="mt-6 text-sm font-semibold tracking-[0.24em] text-slate-500">
          MUSIC MATCHING
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">MMatch</h1>
        <p className="mt-4 text-sm leading-7 text-slate-600">
          演奏したい人と、演奏を依頼したい施設をつなぐサービスです。
          ホーム画面に追加すると、次回からこのアイコンからすぐに開けます。
        </p>

        <a
          href={MINI_APP_URL}
          className="mt-8 flex min-h-14 w-full items-center justify-center rounded-2xl bg-slate-900 px-6 py-4 text-base font-bold text-white shadow-lg transition hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-slate-900"
        >
          MMatchを開く
          <span aria-hidden="true" className="ml-2">›</span>
        </a>

        <section className="mt-9 rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm">
          <h2 className="text-sm font-bold">ホーム画面への追加方法</h2>
          <div className="mt-4">
            <h3 className="text-sm font-semibold">iPhone（Safari）</h3>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-slate-600">
              <li>Safariの共有ボタンをタップ</li>
              <li>「ホーム画面に追加」を選択</li>
              <li>「追加」をタップ</li>
            </ol>
          </div>
          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold">Android（Chrome）</h3>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-slate-600">
              <li>Chrome右上のメニュー（︙）をタップ</li>
              <li>「アプリをインストール」または「ホーム画面に追加」を選択</li>
              <li>画面の案内に従って追加</li>
            </ol>
          </div>
        </section>

        <p className="mt-5 text-xs leading-5 text-slate-500">
          「MMatchを開く」を押すと、LINEミニアプリの正式URLへ移動します。
          LINEが起動しない場合は、表示された画面の案内からLINEで開いてください。
        </p>
      </div>
    </main>
  );
}
