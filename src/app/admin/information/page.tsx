"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  getAdminAuthorizationHeaders,
  recoverAdminLiffAfterUnauthorized,
  clearAdminLiffUnauthorizedRecovery,
} from "@/lib/admin-liff-auth";
import OperationResultModal from "@/components/OperationResultModal";

type Category = "guide" | "attention" | "question";
type Image = { path: string; url: string };
type Post = {
  id: string;
  title: string;
  body: string;
  category: Category;
  is_published: boolean;
  created_at: string;
  images: Image[];
};

const CATEGORY_LABELS: Record<Category, string> = {
  guide: "i：ご案内",
  attention: "!：注意",
  question: "?：クエスチョン",
};

export default function AdminInformationPage() {
  const [items, setItems] = useState<Post[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [category, setCategory] = useState<Category>("guide");
  const [published, setPublished] = useState(true);
  const [kept, setKept] = useState<Image[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [editing, setEditing] = useState("");
  const [openItemId, setOpenItemId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getAdminAuthorizationHeaders();
      const response = await fetch("/api/admin/information", { headers, cache: "no-store" });
      if (response.status === 401) recoverAdminLiffAfterUnauthorized();
      else if (response.ok) clearAdminLiffUnauthorizedRecovery();
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "情報一覧を取得できません");
      setItems(data.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "読み込みに失敗しました");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function reset() {
    setTitle("");
    setBody("");
    setCategory("guide");
    setPublished(true);
    setKept([]);
    setFiles([]);
    setEditing("");
    const input = document.getElementById("info-files") as HTMLInputElement | null;
    if (input) input.value = "";
  }

  function edit(post: Post) {
    setEditing(post.id);
    setTitle(post.title);
    setBody(post.body);
    setCategory(post.category ?? "guide");
    setPublished(post.is_published);
    setKept(post.images ?? []);
    setFiles([]);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (kept.length + files.length > 5) {
      setError("画像は合計5枚までです");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const form = new FormData();
      form.set("title", title);
      form.set("body", body);
      form.set("category", category);
      form.set("isPublished", String(published));
      form.set("existingImagePaths", JSON.stringify(kept.map((image) => image.path)));
      if (editing) form.set("id", editing);
      files.forEach((file) => form.append("images", file));
      const headers = await getAdminAuthorizationHeaders();
      const response = await fetch("/api/admin/information", {
        method: editing ? "PUT" : "POST",
        headers,
        body: form,
        cache: "no-store",
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) recoverAdminLiffAfterUnauthorized();
      if (!response.ok) throw new Error(data.error || "保存できません");
      setNotice("");
      setOperationResult({ kind: "success", title: editing ? "情報を更新しました" : "情報を登録しました", message: `「${title}」を${published ? "公開情報" : "下書き"}として保存しました。` });
      reset();
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : "保存に失敗しました";
      setError(message);
      setOperationResult({ kind: "error", title: "情報を保存できませんでした", message });
    } finally {
      setSaving(false);
    }
  }

  async function remove(post: Post) {
    if (!window.confirm("この情報を削除しますか？")) return;
    try {
      const headers = await getAdminAuthorizationHeaders();
      const response = await fetch("/api/admin/information", {
        method: "DELETE",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ id: post.id }),
        cache: "no-store",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "削除できません");
      setNotice("");
      setOperationResult({ kind: "success", title: "情報を削除しました", message: `「${post.title}」を削除しました。` });
      if (editing === post.id) reset();
      if (openItemId === post.id) setOpenItemId(null);
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : "削除に失敗しました";
      setError(message);
      setOperationResult({ kind: "error", title: "情報を削除できませんでした", message });
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 p-4 sm:p-6">
      <div className="mx-auto max-w-3xl space-y-5">
        <Link href="/admin/coins" className="text-sm font-semibold text-gray-600">← 管理者メニューへ戻る</Link>
        <header>
          <h1 className="text-2xl font-bold">インフォメーション管理</h1>
          <p className="mt-2 text-sm text-gray-600">公開した情報は区分ごとにタブ表示され、各区分内では登録日の新しい順に表示されます。</p>
        </header>
        {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="rounded-xl bg-green-50 p-3 text-sm text-green-800">{notice}</p>}
        <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />

        <form onSubmit={save} className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
          <h2 className="font-bold">{editing ? "情報を編集" : "新しい情報を登録"}</h2>
          <label className="block text-sm font-bold">
            区分
            <select value={category} onChange={(event) => setCategory(event.target.value as Category)} disabled={saving} className="mt-2 w-full rounded-xl border bg-white p-3">
              <option value="guide">i：ご案内</option>
              <option value="attention">!：注意</option>
              <option value="question">?：クエスチョン</option>
            </select>
          </label>
          <label className="block text-sm font-bold">
            タイトル
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} required className="mt-2 w-full rounded-xl border p-3" />
          </label>
          <label className="block text-sm font-bold">
            本文
            <textarea value={body} onChange={(event) => setBody(event.target.value)} maxLength={10000} rows={7} required className="mt-2 w-full rounded-xl border p-3 leading-6" />
          </label>
          <div>
            <label htmlFor="info-files" className="block text-sm font-bold">画像（JPEG・PNG・WebP、最大5枚、各1MB以内）</label>
            <input id="info-files" type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={saving} onChange={(event) => setFiles(Array.from(event.target.files ?? []))} className="mt-2 w-full text-sm" />
            {kept.length > 0 && <div className="mt-3 grid grid-cols-3 gap-2">{kept.map((image) => <div key={image.path}><img src={image.url} alt="" className="aspect-square w-full rounded-lg object-cover" /><button type="button" onClick={() => setKept((value) => value.filter((item) => item.path !== image.path))} className="mt-1 w-full text-xs text-red-700">画像を外す</button></div>)}</div>}
            {files.length > 0 && <p className="mt-2 text-xs text-gray-500">選択中：{files.map((file) => file.name).join("、")}</p>}
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={published} onChange={(event) => setPublished(event.target.checked)} />公開する（未チェックは下書き）</label>
          <div className="flex gap-2">
            <button disabled={saving} className="flex-1 rounded-xl bg-black p-3 font-bold text-white disabled:opacity-50">{saving ? "保存中…" : editing ? "変更を保存" : "登録する"}</button>
            {editing && <button type="button" onClick={reset} className="rounded-xl border p-3">キャンセル</button>}
          </div>
        </form>

        <section className="space-y-3">
          <div className="flex justify-between">
            <h2 className="font-bold">登録済み情報</h2>
            <button type="button" onClick={() => void load()} disabled={loading} className="text-sm text-blue-700">再読み込み</button>
          </div>
          {loading ? <p className="rounded-xl bg-white p-5 text-center text-sm text-gray-500">読み込み中…</p> : items.length === 0 ? <p className="rounded-xl bg-white p-5 text-center text-sm text-gray-500">登録済み情報はありません。</p> : items.map((post) => (
            <article key={post.id} className="rounded-xl bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-gray-500">{CATEGORY_LABELS[post.category] ?? CATEGORY_LABELS.guide}</span>
                <span className="text-xs font-bold">{post.is_published ? "公開中" : "下書き"}</span>
              </div>
              <button type="button" aria-expanded={openItemId === post.id} onClick={() => setOpenItemId(openItemId === post.id ? null : post.id)} className="mt-2 flex w-full items-center justify-between gap-3 text-left">
                <span className="font-bold text-gray-900">{post.title}</span>
                <span aria-hidden="true" className="shrink-0 text-gray-500">{openItemId === post.id ? "−" : "＋"}</span>
              </button>
              {openItemId === post.id && <>
                <p className="mt-2 text-xs text-gray-500">登録日：{new Date(post.created_at).toLocaleString("ja-JP")}</p>
                <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-gray-700">{post.body}</p>
                {post.images?.length > 0 && <div className="mt-3 grid grid-cols-3 gap-2">{post.images.map((image) => <img key={image.path} src={image.url} alt="" className="aspect-square w-full rounded-lg object-cover" />)}</div>}
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => edit(post)} className="flex-1 rounded-lg border p-2 text-sm">編集</button>
                  <button type="button" onClick={() => void remove(post)} className="flex-1 rounded-lg border border-red-200 p-2 text-sm text-red-700">削除</button>
                </div>
              </>}
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}
