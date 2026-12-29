import type { Metadata } from "next";
import ShortcutPageClient from "./ShortcutPageClient";

export const metadata: Metadata = {
  title: "MMatchをホーム画面に追加",
  description: "iPhone・Androidのホーム画面にMMatchを追加する方法。",
  robots: { index: false, follow: false },
};

export default function ShortcutPage() {
  return <ShortcutPageClient />;
}
