"use client";

import liff from "@line/liff";

let initialization: Promise<void> | null = null;

/** Initialize LIFF once per browser runtime, including across App Router navigation. */
export function initializeLiff(): Promise<void> {
  if (initialization) return initialization;

  const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
  if (!liffId) return Promise.reject(new Error("LINEログインの設定がありません"));

  // Another page may already have initialized LIFF before this shared helper was loaded.
  try {
    liff.isLoggedIn();
    initialization = Promise.resolve();
    return initialization;
  } catch {
    // Not initialized yet; initialize below.
  }

  initialization = liff.init({ liffId, withLoginOnExternalBrowser: true }).catch((error) => {
    initialization = null;
    throw error;
  });
  return initialization;
}
