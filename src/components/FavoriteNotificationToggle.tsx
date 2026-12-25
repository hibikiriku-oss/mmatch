"use client";

import { useState } from "react";
import liff from "@line/liff";

export default function FavoriteNotificationToggle({
  favoriteId,
  initialEnabled,
}: {
  favoriteId: string;
  initialEnabled: boolean;
}) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [saving, setSaving] = useState(false);

  async function toggle() {
    if (saving) return;
    const next = !enabled;
    try {
      setSaving(true);
      const token = liff.getAccessToken();
      if (!token) throw new Error("LINEの認証情報を取得できません。再ログインしてください。");
      const response = await fetch("/api/favorites", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ favoriteId, notificationEnabled: next }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "通知設定を変更できませんでした");
      setEnabled(next);
    } catch (error) {
      alert(error instanceof Error ? error.message : "通知設定を変更できませんでした");
    } finally {
      setSaving(false);
    }
  }

  return (
    <button type="button" onClick={toggle} disabled={saving} className="w-full rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800 disabled:opacity-50">
      {saving ? "通知設定を変更中…" : enabled ? "🔔 この相手の新着通知：ON" : "🔕 この相手の新着通知：OFF"}
    </button>
  );
}
