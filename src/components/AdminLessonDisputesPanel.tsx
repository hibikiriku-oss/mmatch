"use client";

import { useCallback, useEffect, useState } from "react";
import {
  getAdminAuthorizationHeaders,
  recoverAdminLiffAfterUnauthorized,
  clearAdminLiffUnauthorizedRecovery,
} from "@/lib/admin-liff-auth";
import OperationResultModal from "@/components/OperationResultModal";

type Action = { id: string; action_type: "started" | "note" | "hold" | "incomplete" | "completed"; note: string; created_at: string };
type Dispute = {
  id: string;
  status: "in_progress" | "resolved";
  dispute_reason: string;
  disputed_at: string;
  created_at: string;
  lesson_completion_dispute_admin_actions: Action[];
  lesson_application: null | {
    id: string;
    teacher_completion_reported_at: string | null;
    student_completion_reported_at: string | null;
    completed_at: string | null;
    completion_disputed_at: string | null;
    offer: null | { title: string; lesson_date: string | null };
    teacher_name: string | null;
    student_name: string | null;
  };
};

type Props = { token: string };
type Filter = "in_progress" | "resolved" | "all";
const ACTION_LABELS: Record<Action["action_type"], string> = {
  started: "対応開始", note: "記録", hold: "保留", incomplete: "未完了に戻す", completed: "完了として確定",
};

async function adminFetch(url: string, init: RequestInit = {}) {
  const auth = await getAdminAuthorizationHeaders();
  const headers = new Headers(init.headers);
  for (const [key, value] of Object.entries(auth)) headers.set(key, value);
  const response = await fetch(url, { ...init, headers, cache: "no-store" });
  if (response.status === 401) recoverAdminLiffAfterUnauthorized();
  else if (response.ok) clearAdminLiffUnauthorizedRecovery();
  return response;
}

export default function AdminLessonDisputesPanel({ token: _token }: Props) {
  const [items, setItems] = useState<Dispute[]>([]);
  const [filter, setFilter] = useState<Filter>("in_progress");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await adminFetch(`/api/admin/lesson-disputes?status=${filter}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "レッスン異議申し立てを取得できませんでした。");
      setItems(data.disputes ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "取得に失敗しました。");
      setItems([]);
    } finally { setLoading(false); }
  }, [filter]);

  useEffect(() => { void load(); }, [load]);

  const act = async (item: Dispute, actionType: Action["action_type"]) => {
    const note = (drafts[item.id] ?? "").trim();
    if (!note) { setError("対応内容を入力してください。"); return; }
    const confirmText = actionType === "completed"
      ? "このレッスンを完了として確定します。コイン手数料の徴収は行いません。"
      : actionType === "incomplete"
        ? "双方の完了報告をリセットし、異議申し立てを解除します。"
        : actionType === "hold" ? "異議申し立てを保留のまま維持します。" : "";
    if (confirmText && !window.confirm(confirmText)) return;
    setSaving(item.id); setError(""); setNotice("");
    try {
      const response = await adminFetch(`/api/admin/lesson-disputes/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actionType, note }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "案件を更新できませんでした。");
      setDrafts(prev => ({ ...prev, [item.id]: "" }));
      setNotice("");
      setOperationResult({ kind: "success", title: actionType === "completed" ? "完了として確定しました" : actionType === "incomplete" ? "未完了に戻しました" : actionType === "hold" ? "保留を記録しました" : "対応を記録しました", message: actionType === "completed" ? "レッスンを完了として確定しました。コイン手数料の徴収は行っていません。" : "対応内容を履歴に保存しました。" });
      await load();
    } catch (e) { const message = e instanceof Error ? e.message : "更新に失敗しました。"; setError(message); setOperationResult({ kind: "error", title: "レッスン異議申し立てを更新できませんでした", message }); }
    finally { setSaving(""); }
  };

  const date = (value: string | null) => value ? new Date(value).toLocaleString("ja-JP") : "—";

  return <div className="space-y-4">
    <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    <section className="rounded-2xl bg-white p-4 shadow-sm">
      <h2 className="mb-3 text-lg font-bold">レッスン異議申し立て管理</h2>
      <div className="flex flex-wrap gap-2">
        {([["in_progress","対応中"],["resolved","解決済み"],["all","すべて"]] as const).map(([value,label]) =>
          <button key={value} type="button" onClick={() => setFilter(value)} className={`rounded-xl px-4 py-2 text-sm font-bold ${filter===value ? "bg-black text-white" : "bg-gray-100 text-gray-700"}`}>{label}</button>
        )}
      </div>
      <p className="mt-3 text-sm text-gray-500">表示件数：{items.length}件（最大100件）</p>
    </section>
    {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
    {notice && <div role="status" className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-800">{notice}</div>}
    {loading ? <p className="py-8 text-center text-sm text-gray-500">読み込み中…</p> : items.length===0 ? <p className="rounded-xl bg-white p-6 text-center text-sm text-gray-500">該当する案件はありません。</p> :
      items.map(item => {
        const app = item.lesson_application;
        return <article key={item.id} className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div><h3 className="font-bold">{app?.offer?.title ?? "レッスン募集"}</h3><p className="text-sm text-gray-600">{app?.offer?.lesson_date ?? "日程不明"} / 先生：{app?.teacher_name ?? "不明"} / 生徒：{app?.student_name ?? "不明"}</p></div>
            <span className={`rounded-full px-3 py-1 text-xs font-bold ${item.status==="in_progress" ? "bg-amber-100 text-amber-800" : "bg-gray-100 text-gray-700"}`}>{item.status==="in_progress" ? "対応中" : "解決済み"}</span>
          </div>
          <div className="rounded-xl bg-gray-50 p-3 text-sm"><p className="font-semibold">申立て理由</p><p className="whitespace-pre-wrap">{item.dispute_reason}</p><p className="mt-2 text-xs text-gray-500">申立日時：{date(item.disputed_at)}</p></div>
          <div className="grid grid-cols-2 gap-2 text-xs text-gray-600"><p>先生の報告：{date(app?.teacher_completion_reported_at ?? null)}</p><p>生徒の報告：{date(app?.student_completion_reported_at ?? null)}</p></div>
          {item.lesson_completion_dispute_admin_actions?.length>0 && <div className="space-y-1 text-xs text-gray-500">{item.lesson_completion_dispute_admin_actions.map(a => <p key={a.id}>{date(a.created_at)}・{ACTION_LABELS[a.action_type]}：{a.note}</p>)}</div>}
          {item.status==="in_progress" && <><textarea value={drafts[item.id] ?? ""} onChange={e => setDrafts(prev=>({...prev,[item.id]:e.target.value}))} maxLength={2000} rows={2} placeholder="管理者の対応内容・判断理由" className="w-full rounded-xl border border-gray-300 p-3 text-sm" />
            <div className="flex flex-wrap gap-2">
              {(["started","note","hold","incomplete","completed"] as const).map(action => <button key={action} type="button" disabled={saving===item.id} onClick={()=>void act(item,action)} className="rounded-lg bg-gray-100 px-3 py-2 text-xs font-bold text-gray-800 disabled:opacity-50">{ACTION_LABELS[action]}</button>)}
            </div></>}
        </article>;
      })
    }
  </div>;
}
