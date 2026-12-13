"use client";

import { useEffect, useState } from "react";
import liff from "@line/liff";

type RoleState = { available: boolean; enabled: boolean };
type RolePayload = { performer: RoleState; facility: RoleState; activeRole?: "performer" | "facility" | null };

export default function AdminRoleSelectPage() {
  const [idToken, setIdToken] = useState("");
  const [roles, setRoles] = useState<RolePayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load(token: string) {
    const response = await fetch("/api/admin/account/roles", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "管理者ロールを取得できません");
    setRoles(data as RolePayload);
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LIFF設定がありません");
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) { liff.login({ redirectUri: window.location.href }); return; }
        const token = liff.getIDToken();
        if (!token) throw new Error("LINE本人確認情報を取得できません");
        if (cancelled) return;
        setIdToken(token);
        await load(token);
      } catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : "読み込みに失敗しました"); }
    })();
    return () => { cancelled = true; };
  }, []);

  async function setEnabled(role: "performer" | "facility", enabled: boolean) {
    if (!idToken || busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/account/roles", { method: "PATCH", headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ role, enabled }), cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "ロール状態を更新できません");
      await load(idToken);
    } catch (e) { setError(e instanceof Error ? e.message : "更新に失敗しました"); }
    finally { setBusy(false); }
  }

  async function select(role: "performer" | "facility") {
    if (!idToken || busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/account/active-role", { method: "POST", headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ role }), cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "ロールを選択できません");
      window.location.replace(data.redirectTo || (role === "performer" ? "/performer/home" : "/facility/home"));
    } catch (e) { setError(e instanceof Error ? e.message : "切り替えに失敗しました"); setBusy(false); }
  }

  async function returnAdmin() {
    if (!idToken || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/admin/account/active-role", { method: "DELETE", headers: { Authorization: `Bearer ${idToken}` } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "管理者画面に戻れません");
      window.location.replace(data.redirectTo || "/");
    } catch (e) { setError(e instanceof Error ? e.message : "処理に失敗しました"); setBusy(false); }
  }

  return <main className="min-h-screen bg-gray-50 px-4 py-10"><section className="mx-auto max-w-lg rounded-2xl bg-white p-6 shadow-sm">
    <h1 className="text-xl font-bold">利用するロールを選択</h1>
    <p className="mt-2 text-sm text-gray-600">管理者アカウントは演奏者・施設の両方を利用できます。通常ユーザーのロールには影響しません</p>
    {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {!roles ? <p className="mt-6 text-sm text-gray-500">確認中...</p> : <div className="mt-6 space-y-4">
      {(["performer", "facility"] as const).map((role) => {
        const label = role === "performer" ? "演奏者" : "施設";
        const state = roles[role];
        return <div key={role} className="rounded-xl border p-4">
          <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold">{label}</h2><p className="mt-1 text-xs text-gray-500">{state.available ? "プロフィール登録済み" : "プロフィール未登録"}</p></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={state.enabled} disabled={busy} onChange={(e) => setEnabled(role, e.target.checked)} />利用する</label>
          </div>
          <button type="button" disabled={busy || !state.enabled} onClick={() => select(role)} className="mt-4 w-full rounded-lg bg-blue-600 px-4 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:bg-gray-300">{label}として利用</button>
        </div>;
      })}
    </div>}
    <button type="button" onClick={returnAdmin} disabled={busy || !idToken} className="mt-6 w-full rounded-lg border px-4 py-3 text-sm font-semibold disabled:opacity-50">管理者画面に戻る</button>
  </section></main>;
}
