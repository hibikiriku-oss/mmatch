"use client";

import { useCallback, useEffect, useState } from "react";
import { getAdminAuthorizationHeaders } from "@/lib/admin-liff-auth";
import OperationResultModal from "@/components/OperationResultModal";

type User = { id: string; member_id: string | null; display_name: string | null; user_type: string | null; coin_balance: number; created_at: string; restriction?: { restriction_level: "none" | "warning" | "partial" | "full"; expires_at: string | null; is_active: boolean } };
type Current = { restriction_level: "none" | "warning" | "partial" | "full"; reason: string | null; starts_at: string | null; expires_at: string | null; updated_by_line_user_id: string | null; updated_at: string | null; is_active: boolean };
type Log = { id: number; previous_level: string; new_level: string; reason: string; expires_at: string | null; admin_line_user_id: string; created_at: string };
const levelNames: Record<string, string> = { none: "制限なし", warning: "警告のみ", partial: "一部機能制限", full: "全面制限" };
const userTypeNames: Record<string, string> = { performer: "演奏者", facility: "施設" };
const restrictionStyles: Record<string, string> = {
  full: "bg-red-100 text-red-800 ring-red-200",
  partial: "bg-orange-100 text-orange-800 ring-orange-200",
  warning: "bg-amber-100 text-amber-800 ring-amber-200",
};
const restrictionPriority = (user: User) => {
  if (!user.restriction?.is_active) return 3;
  if (user.restriction.restriction_level === "full") return 0;
  if (user.restriction.restriction_level === "partial") return 1;
  if (user.restriction.restriction_level === "warning") return 2;
  return 3;
};

export default function AdminUserRestrictionsPage() {
  const [keyword, setKeyword] = useState("");
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState<User | null>(null);
  const [current, setCurrent] = useState<Current | null>(null);
  const [history, setHistory] = useState<Log[]>([]);
  const [level, setLevel] = useState<"warning" | "partial" | "full" | "none">("warning");
  const [reason, setReason] = useState("");
  const [expiry, setExpiry] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  const authHeaders = useCallback(async () => getAdminAuthorizationHeaders(), []);

  const loadUsers = useCallback(async (q = "") => {
    setLoading(true); setError("");
    try {
      const headers = await authHeaders();
      const response = await fetch(`/api/admin/user-restrictions?q=${encodeURIComponent(q)}`, { headers, cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "ユーザー一覧を取得できません。");
      const sortedUsers = (data.users ?? []).slice().sort((a: User, b: User) => restrictionPriority(a) - restrictionPriority(b));
      setUsers(sortedUsers);
    } catch (e) { setError(e instanceof Error ? e.message : "ユーザー一覧を取得できません。"); }
    finally { setLoading(false); }
  }, [authHeaders]);

  const loadSelected = useCallback(async (user: User) => {
    setSelected(user); setCurrent(null); setHistory([]); setError("");
    try {
      const headers = await authHeaders();
      const response = await fetch(`/api/admin/user-restrictions?userId=${encodeURIComponent(user.id)}`, { headers, cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "制限情報を取得できません。");
      setCurrent(data.current); setHistory(data.history ?? []);
      setLevel(data.current?.restriction_level === "none" ? "warning" : data.current.restriction_level);
      setReason(""); setExpiry("");
    } catch (e) { setError(e instanceof Error ? e.message : "制限情報を取得できません。"); }
  }, [authHeaders]);

  useEffect(() => { void loadUsers(); }, [loadUsers]);

  const save = async () => {
    if (!selected || !reason.trim()) { setError("対象ユーザーと理由を入力してください。"); return; }
    if (level !== "none" && expiry && new Date(expiry).getTime() <= Date.now()) { setError("終了日時は現在より後に設定してください。"); return; }
    const action = level === "none" ? "制限を解除" : levelNames[level] + "を適用";
    if (!window.confirm(`${selected.display_name || "名前未設定"} さんに「${action}」します。\n理由：${reason.trim()}\n\n実行しますか？`)) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const headers = await authHeaders();
      const response = await fetch("/api/admin/user-restrictions", {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ userId: selected.id, level, reason: reason.trim(), expiresAt: level === "none" || !expiry ? null : new Date(expiry).toISOString() })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "保存できませんでした。");
      setNotice("");
      setOperationResult({ kind: "success", title: level === "none" ? "制限を解除しました" : "利用制限を適用しました", message: `${selected.display_name || "対象ユーザー"} さんへの設定を保存しました。` });
      await loadSelected(selected);
    } catch (e) { const message = e instanceof Error ? e.message : "保存できませんでした。"; setError(message); setOperationResult({ kind: "error", title: "利用制限を保存できませんでした", message }); }
    finally { setSaving(false); }
  };

  return <main className="mx-auto min-h-screen w-full max-w-4xl px-4 py-8">
    <a href="/admin/coins" className="text-sm font-semibold text-blue-700">← 管理者メニューに戻る</a>
    <h1 className="mt-5 text-2xl font-bold">ユーザー利用制限</h1>
    <p className="mt-2 text-sm leading-6 text-slate-600">不適切な利用への警告・機能制限と、管理者による制限解除を行います。変更内容と理由は履歴に記録されます。</p>
    {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="mt-4 rounded-xl bg-green-50 p-3 text-sm text-green-700">{notice}</p>}
    <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    <section className="mt-6 rounded-2xl border bg-white p-5">
      <h2 className="font-bold">対象ユーザーを検索</h2>
      <form className="mt-3 flex gap-2" onSubmit={e => { e.preventDefault(); void loadUsers(keyword); }}>
        <input value={keyword} onChange={e => setKeyword(e.target.value)} placeholder="表示名または会員ID" maxLength={100} className="min-w-0 flex-1 rounded-xl border p-3" />
        <button disabled={loading} className="rounded-xl bg-slate-900 px-5 font-bold text-white disabled:opacity-50">検索</button>
      </form>
      {loading ? <p className="mt-4 text-sm text-slate-500">読み込み中…</p> : <div className="mt-4 divide-y">
        {users.map(user => <button type="button" key={user.id} onClick={() => void loadSelected(user)} className={`w-full rounded-lg px-2 py-3 text-left hover:bg-slate-50 ${selected?.id === user.id ? "bg-blue-50" : ""}`}>
          <span className="flex flex-wrap items-center gap-2 font-semibold">
            <span>{user.display_name || "名前未設定"}</span>
            <span className="text-xs font-normal text-slate-500">({userTypeNames[user.user_type ?? ""] || user.user_type || "未設定"})</span>
            {user.restriction?.is_active ? (
              <span className={`rounded-full px-2 py-0.5 text-xs font-bold ring-1 ${restrictionStyles[user.restriction.restriction_level] || "bg-slate-100 text-slate-700 ring-slate-200"}`}>
                {levelNames[user.restriction.restriction_level]}
              </span>
            ) : user.restriction && user.restriction.restriction_level !== "none" ? (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-500 ring-1 ring-slate-200">期限切れ：{levelNames[user.restriction.restriction_level]}</span>
            ) : (
              <span className="rounded-full bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-400 ring-1 ring-slate-200">制限なし</span>
            )}
          </span>
          <span className="text-xs text-slate-500">会員ID：{user.member_id || "未設定"} ・ 登録：{new Date(user.created_at).toLocaleDateString("ja-JP")}</span>
        </button>)}
        {!users.length && <p className="py-4 text-sm text-slate-500">該当するユーザーはいません。</p>}
      </div>}
    </section>
    {selected && <section className="mt-6 rounded-2xl border bg-white p-5">
      <h2 className="font-bold">制限設定：{selected.display_name || "名前未設定"}</h2>
      {current ? <p className="mt-2 text-sm">現在の状態：<strong>{levelNames[current.restriction_level]}</strong>{current.is_active ? "（有効）" : current.restriction_level !== "none" ? "（期限切れ）" : ""}</p> : <p className="mt-2 text-sm text-slate-500">制限情報を読み込み中…</p>}
      {current?.reason && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600">現在の理由：{current.reason}</p>}
      <label className="mt-5 block text-sm font-bold">設定する状態</label>
      <select value={level} onChange={e => setLevel(e.target.value as typeof level)} className="mt-2 w-full rounded-xl border p-3">
        <option value="warning">警告のみ（機能は停止しない）</option>
        <option value="partial">一部機能制限</option>
        <option value="full">全面制限</option>
        <option value="none">制限解除</option>
      </select>
      <label className="mt-4 block text-sm font-bold">理由・管理記録（必須）</label>
      <textarea value={reason} onChange={e => setReason(e.target.value)} maxLength={2000} rows={4} placeholder="対応理由を具体的に記録してください。" className="mt-2 w-full rounded-xl border p-3" />
      <label className="mt-4 block text-sm font-bold">制限終了日時（空欄なら期限なし）</label>
      <input type="datetime-local" value={expiry} onChange={e => setExpiry(e.target.value)} disabled={level === "none"} className="mt-2 w-full rounded-xl border p-3 disabled:bg-slate-100" />
      <p className="mt-1 text-xs text-slate-500">警告・一部制限・全面制限は、終了日時を設定できます。空欄の場合は管理者が解除するまで継続します。</p>
      <button type="button" onClick={() => void save()} disabled={saving || !current || !reason.trim()} className="mt-5 w-full rounded-xl bg-slate-900 p-3 font-bold text-white disabled:opacity-50">{saving ? "保存中…" : level === "none" ? "制限解除を確認して実行" : "制限の適用を確認して実行"}</button>
    </section>}
    {selected && <section className="mt-6 rounded-2xl border bg-white p-5">
      <h2 className="font-bold">変更履歴（直近100件）</h2>
      <div className="mt-3 space-y-3">
        {history.map(item => <article key={item.id} className="rounded-xl border p-3 text-sm">
          <p className="font-semibold">{levelNames[item.previous_level] || item.previous_level} → {levelNames[item.new_level] || item.new_level}</p>
          <p className="mt-1 whitespace-pre-wrap">{item.reason}</p>
          <p className="mt-1 text-xs text-slate-500">{new Date(item.created_at).toLocaleString("ja-JP")} ・ 管理者：{item.admin_line_user_id}</p>
          <p className="text-xs text-slate-500">終了：{item.expires_at ? new Date(item.expires_at).toLocaleString("ja-JP") : item.new_level === "none" ? "なし" : "期限なし"}</p>
        </article>)}
        {!history.length && <p className="text-sm text-slate-500">変更履歴はありません。</p>}
      </div>
    </section>}
  </main>;
}
