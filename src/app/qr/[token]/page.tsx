"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import liff from "@line/liff";
import { initializeLiff } from "@/lib/liff-client";

type QrDetails = {
  success: boolean;
  caseType: "performance_request" | "live_event" | "lesson_offer";
  caseId: string;
  title: string;
  category: string;
  details: Record<string, string | number | null>;
  bandAllowed: boolean;
  eligibleBands: Array<{ id: string; name: string }>;
  applicantFee: string;
};

export default function SameDayQrJoinPage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const [details, setDetails] = useState<QrDetails | null>(null);
  const [bandId, setBandId] = useState("");
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState("");
  const [complete, setComplete] = useState(false);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        await initializeLiff();
        if (!liff.isLoggedIn()) {
          liff.login({ redirectUri: window.location.href });
          return;
        }
        const idToken = liff.getIDToken();
        if (!idToken) throw new Error("LINEの本人確認情報を取得できません。LINEアプリからQRを開き直してください。");
        const response = await fetch(`/api/same-day-qr/${encodeURIComponent(token)}`, {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "参加情報を取得できませんでした。");
        if (alive) setDetails(data);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "参加情報を取得できませんでした。");
      } finally {
        if (alive) setLoading(false);
      }
    }
    void load();
    return () => { alive = false; };
  }, [token]);

  async function join() {
    if (joining || !details) return;
    setJoining(true);
    setError("");
    try {
      const idToken = liff.getIDToken();
      if (!idToken) throw new Error("LINEの本人確認情報がありません。再ログインしてください。");
      const response = await fetch(`/api/same-day-qr/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ bandId: bandId || null }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "参加を確定できませんでした。");
      setComplete(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "参加を確定できませんでした。");
    } finally {
      setJoining(false);
    }
  }

  if (loading) return <main className="mx-auto max-w-md p-6"><p className="py-12 text-center text-sm text-gray-600">参加情報を確認しています…</p></main>;
  if (complete) return <main className="mx-auto max-w-md p-6"><section className="rounded-2xl border bg-white p-6 text-center shadow-sm"><div className="text-4xl">✓</div><h1 className="mt-3 text-xl font-bold">参加が確定しました</h1><p className="mt-2 text-sm text-gray-600">{details?.title}</p><p className="mt-4 text-sm">主催者に参加が通知されました。このQR参加は参加者側からキャンセルできません。</p></section></main>;
  if (error && !details) return <main className="mx-auto max-w-md p-6"><div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">{error}</div></main>;
  if (!details) return null;

  const categoryLabel = details.caseType === "live_event" ? "主催者ライブ" :
    details.caseType === "lesson_offer" ? "レッスン" :
    details.category === "session" ? "セッション募集" :
    details.category === "rental" ? "施設レンタル" : "イベント募集";

  return (
    <main className="mx-auto max-w-md p-5">
      <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
        <p className="text-xs font-bold tracking-wide text-teal-700">MMatch · 同日QR参加</p>
        <p className="mt-2 text-sm text-gray-500">{categoryLabel}</p>
        <h1 className="mt-1 text-xl font-bold">{details.title}</h1>
        <dl className="mt-4 space-y-2 text-sm">
          {Object.entries(details.details).filter(([, value]) => value).map(([key, value]) => (
            <div key={key} className="flex justify-between gap-3 border-b border-gray-100 pb-2">
              <dt className="text-gray-500">{({
                date: "日付", startTime: "開始", endTime: "終了", area: "エリア",
                address: "住所", venue: "会場", lessonFee: "レッスン料金",
              } as Record<string, string>)[key] || key}</dt>
              <dd className="text-right font-medium">{value}</dd>
            </div>
          ))}
        </dl>
        {details.bandAllowed && details.eligibleBands.length > 0 && (
          <div className="mt-5">
            <label htmlFor="qr-band" className="mb-2 block text-sm font-bold">参加方法</label>
            <select id="qr-band" value={bandId} onChange={(e) => setBandId(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white p-3 text-sm">
              <option value="">個人で参加</option>
              {details.eligibleBands.map((band) => <option key={band.id} value={band.id}>バンド：{band.name}</option>)}
            </select>
            <p className="mt-2 text-xs text-gray-500">バンド参加は参加時点のメンバー構成を保存し、1組として管理します。</p>
          </div>
        )}
        <p className="mt-5 rounded-lg bg-gray-50 p-3 text-xs leading-5 text-gray-600">{details.applicantFee}</p>
        <p className="mt-3 text-xs text-gray-500">参加を確定すると、参加者側からのキャンセル・再参加はできません。</p>
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        <button type="button" onClick={() => void join()} disabled={joining}
          className="mt-5 w-full rounded-xl bg-teal-700 px-4 py-3 font-bold text-white disabled:opacity-50">
          {joining ? "参加を確定しています…" : "参加を確定する"}
        </button>
      </section>
    </main>
  );
}
