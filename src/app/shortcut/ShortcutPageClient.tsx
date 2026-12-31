"use client";

import { useEffect, useState } from "react";
import liff from "@line/liff";

const MINI_APP_URL = "https://miniapp.line.me/2011785381-9aiN7yAT";

export default function ShortcutPageClient() {
  const [inLine, setInLine] = useState(false);
  const [liffReady, setLiffReady] = useState(false);
  const [startupCheckComplete, setStartupCheckComplete] = useState(false);

  useEffect(() => {
    // ホーム画面にインストールされたPWAから起動した場合は、
    // 案内ページを表示せず、通常のMMatch入口へ移動する。
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    // manifest の start_url に付与した識別子により、
    // Chromeの「ホーム画面に追加」で作成した通常ショートカットも判定する。
    const isHomeScreenShortcut =
      new URLSearchParams(window.location.search).get("source") === "homescreen";
    if (isStandalone || isHomeScreenShortcut) {
      window.location.replace("/");
      return;
    }
    setStartupCheckComplete(true);

    let active = true;
    const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
    const isLineBrowser = () => navigator.userAgent.toLowerCase().includes("line/");

    if (!liffId) {
      setInLine(isLineBrowser());
      setLiffReady(true);
      return;
    }

    liff.init({ liffId })
      .then(() => {
        if (!active) return;
        setInLine(liff.isInClient() || isLineBrowser());
        setLiffReady(true);
      })
      .catch(() => {
        if (active) {
          setInLine(isLineBrowser());
          setLiffReady(true);
        }
      });

    return () => { active = false; };
  }, []);

  if (!startupCheckComplete) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-gray-50 px-4 py-8">
        <img src="/mmatch-splash-logo.jpg" alt="MMatch" className="h-auto w-full max-w-xs object-contain" decoding="async" fetchPriority="high" />
        <p className="mt-6 text-sm text-gray-500">MMatchを起動しています…</p>
      </main>
    );
  }

  function openExternalBrowser() {
    if (!inLine) return;

    const shortcutUrl = `${window.location.origin}/shortcut`;
    const isAndroid = /android/i.test(navigator.userAgent);

    if (isAndroid) {
      // Android WebViewからChromeアプリを明示して起動する。
      // 同一ドメインの通常URLでは、インストール済みPWAへ遷移する場合がある。
      const chromeIntentUrl =
        `intent://${window.location.host}/shortcut#Intent;scheme=https;package=com.android.chrome;end`;
      window.location.href = chromeIntentUrl;
      return;
    }

    // iPhone/iPadは端末の外部ブラウザで開く。
    liff.openWindow({ url: shortcutUrl, external: true });
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-5 py-10 text-slate-900">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto flex h-28 w-28 items-center justify-center">
          <img src="/mmatch-line-icon.webp" alt="MMatch" decoding="sync" fetchPriority="high" className="h-28 w-28 rounded-[1.7rem] object-cover scale-[1.12] shadow-xl" />
        </div>
        <p className="mt-6 text-sm font-semibold tracking-[0.24em] text-slate-500">MUSIC MATCHING</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">MMatch</h1>
        <p className="mt-4 text-sm leading-7 text-slate-600">
          ホーム画面に追加するには、まずLINE内ブラウザからSafariまたはChromeへ移動してください。
        </p>

        {inLine ? (
          <>
            <button
              type="button"
              onClick={openExternalBrowser}
              disabled={!liffReady}
              className="mt-6 flex min-h-14 w-full items-center justify-center rounded-2xl bg-blue-700 px-6 py-4 text-base font-bold text-white shadow-lg transition hover:bg-blue-800 disabled:opacity-60"
            >
              {liffReady ? "Safari／Chromeで開く" : "ブラウザを準備しています…"}
              <span aria-hidden="true" className="ml-2">›</span>
            </button>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              AndroidではChromeアプリを直接起動します。iPhone／iPadでは端末の外部ブラウザで開きます。
            </p>
          </>
        ) : (
          <p className="mt-6 rounded-xl bg-teal-50 px-4 py-3 text-sm leading-6 text-teal-900">
            現在、Safari／Chromeで開いています。このまま下の手順に沿ってホーム画面に追加してください。
          </p>
        )}

        <section className="mt-7 rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm">
          <h2 className="text-sm font-bold">ホーム画面への追加方法</h2>
          <div className="mt-4">
            <h3 className="text-sm font-semibold">iPhone（Safari）</h3>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-slate-600">
              <li>Safari下部の共有ボタンをタップ</li>
              <li>「ホーム画面に追加」を選択</li>
              <li>「追加」をタップ</li>
            </ol>
          </div>
          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold">Android（Chrome）</h3>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-slate-600">
              <li>Chrome右上のメニュー（︙）をタップ</li>
              <li>「ホーム画面に追加」または「アプリをインストール」を選択</li>
              <li>画面の案内に従って追加</li>
            </ol>
          </div>
        </section>

        <a
          href={MINI_APP_URL}
          className="mt-7 flex min-h-12 w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-bold text-slate-800"
        >
          LINEでMMatchを開く
          <span aria-hidden="true" className="ml-2">›</span>
        </a>
        <p className="mt-3 text-xs leading-5 text-slate-500">
          ※ホーム画面への追加はSafariまたはChromeで行ってください。「LINEでMMatchを開く」は、追加操作の後に利用するボタンです。
        </p>
      </div>
    </main>
  );
}
