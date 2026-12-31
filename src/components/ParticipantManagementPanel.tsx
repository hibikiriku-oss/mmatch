"use client";

import { useCallback, useEffect, useState } from "react";
import liff from "@line/liff";
import QRCode from "@/components/QRCode";

type CaseType = "performance_request" | "live_event" | "lesson_offer";
type Member = {
  performer_id: string;
  name: string;
  member_id: string | null;
  picture_url: string | null;
  avatar_type: string | null;
  avatar_emoji: string | null;
};
type Participant = {
  id: string;
  case_category: string;
  source_type: "normal" | "same_day_qr";
  participation_type: "individual" | "band";
  band_name_snapshot: string | null;
  participant_snapshot_available: boolean;
  attendance_checked: boolean;
  payment_checked: boolean;
  performance_count: number;
  members: Member[];
};

type Props = { caseType: CaseType; caseId: string };

export default function ParticipantManagementPanel({ caseType, caseId }: Props) {
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [caseCategory, setCaseCategory] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [qrBusy, setQrBusy] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelReasons, setCancelReasons] = useState<Record<string, string>>({});
  const isSession = caseType === "performance_request" && caseCategory === "session";
  const qrAllowed = caseType !== "performance_request" || ["live", "festival", "session", "rental"].includes(caseCategory);

  const getToken = useCallback(async () => {
    const token = liff.getIDToken();
    if (!token) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
    return token;
  }, []);

  const load = useCallback(async () => {
    const token = await getToken();
    const response = await fetch(
      `/api/participant-management/${caseType}/${encodeURIComponent(caseId)}`,
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
    );
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "参加者管理情報を取得できませんでした。");
    setParticipants(data.participants ?? []);
    setCaseCategory(data.caseCategory ?? "");
  }, [caseId, caseType, getToken]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await load();
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "参加者管理情報を取得できませんでした。");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [load]);

  async function issueQr() {
    if (qrBusy) return;
    setQrBusy(true);
    setError("");
    setNotice("");
    try {
      const token = await getToken();
      const response = await fetch(
        `/api/participant-management/${caseType}/${encodeURIComponent(caseId)}/qr`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "同日参加QRを発行できませんでした。");
      setQrUrl(data.joinUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : "同日参加QRを発行できませんでした。");
    } finally {
      setQrBusy(false);
    }
  }

  async function revokeQr() {
    if (qrBusy) return;
    setQrBusy(true);
    setError("");
    setNotice("");
    try {
      const token = await getToken();
      const response = await fetch(
        `/api/participant-management/${caseType}/${encodeURIComponent(caseId)}/qr`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "同日参加QRを失効できませんでした。");
      setQrUrl("");
      setNotice(data.revoked ? "同日参加QRを無効にしました。" : "有効なQRはありません。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "同日参加QRを失効できませんでした。");
    } finally {
      setQrBusy(false);
    }
  }

  async function cancelQrParticipant(participantId: string) {
    if (cancellingId) return;
    if (!window.confirm("このQR参加者を例外的にキャンセルしますか？通常の返金ルールが適用されます。")) return;
    setCancellingId(participantId);
    setError("");
    setNotice("");
    try {
      const token = await getToken();
      const response = await fetch(
        `/api/participant-management/${caseType}/${encodeURIComponent(caseId)}/cancel`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ participantManagementId: participantId, reason: cancelReasons[participantId] || "" }),
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "参加者をキャンセルできませんでした。");
      setNotice(
        data.refundPendingAmount > 0
          ? `キャンセルしました。返金 ${data.refundAmount ?? 0} コイン、返金保留 ${data.refundPendingAmount} コインです。`
          : `キャンセルしました。返金額：${data.refundAmount ?? 0} コイン。`
      );
      setParticipants((current) => current.filter((item) => item.id !== participantId));
      setCancelReasons((current) => { const next = { ...current }; delete next[participantId]; return next; });
    } catch (e) {
      setError(e instanceof Error ? e.message : "参加者をキャンセルできませんでした。");
    } finally {
      setCancellingId(null);
    }
  }

  async function update(participantId: string, patch: Record<string, unknown>) {
    if (savingId) return;
    setSavingId(participantId);
    setError("");
    try {
      const token = await getToken();
      const response = await fetch(
        `/api/participant-management/${caseType}/${encodeURIComponent(caseId)}`,
        {
          method: "PATCH",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ participantId, ...patch }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "参加者情報を更新できませんでした。");
      setParticipants((current) => current.map((item) =>
        item.id === participantId ? { ...item, ...data.participant } : item
      ));
    } catch (e) {
      setError(e instanceof Error ? e.message : "参加者情報を更新できませんでした。");
    } finally {
      setSavingId(null);
    }
  }

  return (
    <section className="mt-8 rounded-2xl border border-gray-200 bg-white p-5">
      <div className="flex items-center justify-between gap-3 border-b pb-3">
        <div>
          <h2 className="text-lg font-bold">参加者管理</h2>
          <p className="mt-1 text-xs text-gray-500">確定済みの参加者のみ表示しています。</p>
        </div>
        <span className="rounded-full bg-gray-100 px-3 py-1 text-sm font-bold">{participants.length}件</span>
      </div>
      {(caseType !== "performance_request" || ["live", "festival", "session", "rental"].includes(caseCategory)) && (
        <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-teal-900">同日参加QR</h3>
              <p className="mt-1 text-xs text-teal-800">読み取った演奏者は主催者の承認なしで参加確定します。</p>
            </div>
            <button type="button" onClick={() => void issueQr()} disabled={qrBusy}
              className="rounded-lg bg-teal-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">
              {qrBusy ? "処理中…" : qrUrl ? "QRを再発行" : "QRを発行"}
            </button>
          </div>
          {!qrUrl && (
            <button type="button" onClick={() => void revokeQr()} disabled={qrBusy}
              className="mt-3 rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50">
              発行済みQRを無効にする
            </button>
          )}
          {qrUrl && (
            <div className="mt-4 flex flex-col items-center rounded-lg bg-white p-3">
              <QRCode value={qrUrl} size={240} />
              <p className="mt-2 break-all text-center text-xs text-gray-500">{qrUrl}</p>
              <button type="button" onClick={() => void revokeQr()} disabled={qrBusy}
                className="mt-3 rounded-lg border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50">
                QRを無効にする
              </button>
            </div>
          )}
          <p className="mt-3 text-xs leading-5 text-teal-900">再発行すると以前のQRは無効になります。QR参加者は本人からキャンセル・再参加できません。</p>
        </div>
      )}
      {loading ? (
        <p className="py-6 text-center text-sm text-gray-500">参加者を読み込んでいます…</p>
      ) : error && participants.length === 0 ? (
        <p role="alert" className="py-5 text-sm text-red-700">{error}</p>
      ) : participants.length === 0 ? (
        <p className="py-6 text-center text-sm text-gray-500">確定済みの参加者はいません。</p>
      ) : (
        <div className="mt-4 space-y-4">
          {participants.map((participant) => (
            <article key={participant.id} className="rounded-xl border border-gray-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold">
                    {participant.participation_type === "band"
                      ? participant.band_name_snapshot || "バンド参加"
                      : participant.members[0]?.name || "参加者"}
                  </p>
                  <p className="mt-1 text-xs text-gray-500">
                    {participant.participation_type === "band" ? "バンド参加・1組単位で管理" : "個人参加"}
                    {" · "}
                    {participant.source_type === "same_day_qr" ? "同日QR参加" : "通常参加"}
                  </p>
                </div>
              </div>
              {participant.participation_type === "band" && (
                <div className="mt-3 rounded-lg bg-gray-50 p-3">
                  <p className="mb-2 text-xs font-bold text-gray-500">参加時点のメンバー</p>
                  {participant.participant_snapshot_available ? (
                    <ul className="space-y-2">
                      {participant.members.map((member) => (
                        <li key={member.performer_id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <span>{member.name}</span>
                          <span className="font-mono text-xs text-gray-600">会員ID：{member.member_id || "未取得"}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-amber-800">過去の参加記録のため、参加時点のメンバー情報を確認できません。</p>
                  )}
                </div>
              )}
              {participant.participation_type === "individual" && participant.members[0] && (
                <p className="mt-2 font-mono text-xs text-gray-600">
                  MMatch会員ID：{participant.members[0].member_id || "未取得"}
                </p>
              )}
              {participant.source_type === "same_day_qr" && (
                <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <p className="text-xs font-semibold text-amber-900">同日QR参加の例外キャンセル</p>
                  <textarea
                    value={cancelReasons[participant.id] || ""}
                    onChange={(event) => setCancelReasons((current) => ({ ...current, [participant.id]: event.target.value.slice(0, 500) }))}
                    placeholder="キャンセル理由（任意）"
                    rows={2}
                    className="mt-2 w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
                  />
                  <button type="button" onClick={() => void cancelQrParticipant(participant.id)}
                    disabled={cancellingId === participant.id}
                    className="mt-2 rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50">
                    {cancellingId === participant.id ? "キャンセル処理中…" : "主催者としてキャンセル"}
                  </button>
                </div>
              )}
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={participant.attendance_checked}
                    disabled={savingId === participant.id}
                    onChange={(event) => void update(participant.id, { attendanceChecked: event.target.checked })}
                    className="h-5 w-5"
                  />
                  <span className="font-semibold">出欠確認済み</span>
                </label>
                <label className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={participant.payment_checked}
                    disabled={savingId === participant.id}
                    onChange={(event) => void update(participant.id, { paymentChecked: event.target.checked })}
                    className="h-5 w-5"
                  />
                  <span className="font-semibold">入金確認済み</span>
                </label>
              </div>
              {isSession && participant.case_category === "session" && (
                <div className="mt-4 flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2">
                  <span className="text-sm font-semibold">演奏回数</span>
                  <div className="flex items-center gap-3">
                    <button type="button" aria-label="演奏回数を減らす" disabled={savingId === participant.id || participant.performance_count <= 0}
                      onClick={() => void update(participant.id, { performanceCount: participant.performance_count - 1 })}
                      className="h-9 w-9 rounded-lg border bg-white text-lg disabled:opacity-40">−</button>
                    <span className="min-w-8 text-center text-lg font-bold tabular-nums">{participant.performance_count}</span>
                    <button type="button" aria-label="演奏回数を増やす" disabled={savingId === participant.id}
                      onClick={() => void update(participant.id, { performanceCount: participant.performance_count + 1 })}
                      className="h-9 w-9 rounded-lg border bg-white text-lg disabled:opacity-40">＋</button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      {notice && <p role="status" className="mt-3 rounded-lg bg-green-50 p-3 text-sm text-green-800">{notice}</p>}
      {error && participants.length > 0 && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      <p className="mt-4 text-xs leading-5 text-gray-500">
        入金確認は実際の受領を主催者が手動で記録します。Stripeなどの決済状況とは連動しません。
      </p>
    </section>
  );
}
