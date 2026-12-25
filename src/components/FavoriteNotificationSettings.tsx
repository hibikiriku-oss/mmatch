"use client";

import { useState } from "react";
import liff from "@line/liff";

type Conditions = {
  areas?: string[];
  genres?: string[];
  instruments?: string[];
  request_types?: string[];
};

type Props = {
  initialEnabled?: boolean;
  initialConditions?: Conditions;
  returnTo: "performer" | "facility";
};

const REQUEST_TYPES = [
  { value: "performer_request", label: "演奏者募集" },
  { value: "live", label: "ライブ" },
  { value: "lesson", label: "レッスン" },
] as const;

function join(values?: string[]) {
  return (values ?? []).join("、");
}

function split(value: string) {
  return Array.from(new Set(value.split(/[、,，\n]/).map((item) => item.trim()).filter(Boolean))).slice(0, 30);
}

export default function FavoriteNotificationSettings({
  initialEnabled = false,
  initialConditions = {},
  returnTo,
}: Props) {
  const visibleRequestTypes = returnTo === "facility" ? REQUEST_TYPES.filter((item) => item.value !== "performer_request") : REQUEST_TYPES;
  const [enabled, setEnabled] = useState(initialEnabled);
  const [areas, setAreas] = useState(join(initialConditions.areas));
  const [genres, setGenres] = useState(join(initialConditions.genres));
  const [instruments, setInstruments] = useState(join(initialConditions.instruments));
  const [requestTypes, setRequestTypes] = useState<string[]>(initialConditions.request_types ?? []);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  async function save() {
    try {
      setSaving(true);
      setMessage("");
      const token = liff.getAccessToken();
      if (!token) throw new Error("LINEの認証情報を取得できません。再ログインしてください。");
      const response = await fetch("/api/favorites", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          enabled,
          conditions: {
            areas: split(areas),
            genres: split(genres),
            instruments: split(instruments),
            request_types: requestTypes,
          },
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "通知条件を保存できませんでした");
      setMessage("通知条件を保存しました。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存に失敗しました。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-5 rounded-2xl border border-blue-100 bg-white p-4 shadow-sm">
      <h2 className="font-bold text-gray-900">条件に合う新着情報の通知</h2>
      <p className="mt-1 text-xs leading-5 text-gray-600">お気に入り登録とは別に、希望条件に合う新着情報をLINEで受け取れます。複数入力する場合は「、」で区切ってください。通知をONにする場合は条件を1つ以上設定してください。</p>
      <label className="mt-3 flex items-center gap-3 text-sm font-semibold text-gray-800">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} className="h-5 w-5 rounded" />
        条件一致通知を受け取る
      </label>
      <div className="mt-3 space-y-3">
        <label className="block text-sm text-gray-700">{returnTo === "facility" ? "活動エリア" : "希望エリア"}
          <input value={areas} onChange={(event) => setAreas(event.target.value)} placeholder="例：愛知県、名古屋市" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
        </label>
        <label className="block text-sm text-gray-700">ジャンル
          <input value={genres} onChange={(event) => setGenres(event.target.value)} placeholder="例：ジャズ、クラシック" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
        </label>
        <label className="block text-sm text-gray-700">楽器
          <input value={instruments} onChange={(event) => setInstruments(event.target.value)} placeholder="例：ピアノ、サックス" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
        </label>
        <fieldset>
          <legend className="text-sm text-gray-700">案件の種類</legend>
          <div className="mt-2 flex flex-wrap gap-3">
            {visibleRequestTypes.map((item) => (
              <label key={item.value} className="flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={requestTypes.includes(item.value)} onChange={(event) => setRequestTypes((current) => event.target.checked ? [...current, item.value] : current.filter((value) => value !== item.value))} className="h-4 w-4 rounded" />
                {item.label}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <button type="button" onClick={save} disabled={saving} className="mt-4 w-full rounded-xl bg-blue-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">
        {saving ? "保存中…" : "通知条件を保存"}
      </button>
      {message && <p role="status" className="mt-2 text-xs text-gray-600">{message}</p>}
      <div className="mt-4 rounded-xl bg-green-50 p-3">
        <p className="text-sm font-semibold text-gray-800">LINE通知を受け取るには友だち追加が必要です</p>
        <p className="mt-1 text-xs leading-5 text-gray-600">MMatch公式LINEを友だち追加していない場合、通知は届きません。</p>
        <a href={`/information?returnTo=${returnTo}`} className="mt-2 inline-block text-sm font-semibold text-blue-700 underline">インフォメーションで友だち追加方法を確認</a>
      </div>
    </section>
  );
}
