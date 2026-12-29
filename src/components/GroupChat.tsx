"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import OperationResultModal from "@/components/OperationResultModal";

type ScopeType = "live_event" | "lesson_offer";
type Message = {
  id: string;
  message: string;
  created_at: string;
  sender_name: string;
  isMine: boolean;
  edited_at?: string | null;
  deleted_at?: string | null;
};

type Props = {
  scopeType: ScopeType;
  scopeId: string;
  title: string;
  backPath: string;
};

function token() {
  const value = liff.getIDToken();
  if (!value) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
  return value;
}

function formatTime(value: string) {
  return new Date(value).toLocaleString("ja-JP", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export default function GroupChat({ scopeType, scopeId, title, backPath }: Props) {
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([]);
  const [messageText, setMessageText] = useState("");
  const [canPost, setCanPost] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [updatingMessage, setUpdatingMessage] = useState(false);
  const [error, setError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async (initial = false) => {
    try {
      const response = await fetch(
        `/api/group-chats/${scopeType}/${scopeId}`,
        { headers: { Authorization: `Bearer ${token()}` }, cache: "no-store" },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "チャットを取得できませんでした。");
      const container = containerRef.current;
      const nearBottom = !container || container.scrollHeight - container.scrollTop - container.clientHeight < 140;
      setMessages((previous) => {
        const incoming = Array.isArray(data.messages) ? data.messages as Message[] : [];
        const map = new Map(previous.map((item) => [item.id, item]));
        for (const item of incoming) map.set(item.id, item);
        return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      });
      setCanPost(data.canPost === true);
      if (initial) setHasMore(data.hasMore === true);
      setError("");
      if (initial || nearBottom) requestAnimationFrame(() => endRef.current?.scrollIntoView({ behavior: initial ? "auto" : "smooth" }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "チャットを取得できませんでした。");
    } finally {
      if (initial) setLoading(false);
    }
  }, [scopeType, scopeId]);

  useEffect(() => {
    let active = true;
    let interval: ReturnType<typeof setInterval> | undefined;
    (async () => {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LINEログインの設定がありません。");
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) { liff.login(); return; }
        if (!active) return;
        await load(true);
        if (active) interval = setInterval(() => { void load(false); }, 3000);
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : "チャットを初期化できませんでした。");
          setLoading(false);
        }
      }
    })();
    return () => { active = false; if (interval) clearInterval(interval); };
  }, [load]);

  async function loadOlder() {
    if (loadingOlder || !hasMore || messages.length === 0) return;
    const oldest = messages[0];
    const container = containerRef.current;
    const previousHeight = container?.scrollHeight ?? 0;
    setLoadingOlder(true);
    try {
      const response = await fetch(
        `/api/group-chats/${scopeType}/${scopeId}?before=${encodeURIComponent(oldest.created_at)}&beforeId=${encodeURIComponent(oldest.id)}`,
        { headers: { Authorization: `Bearer ${token()}` }, cache: "no-store" },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "過去のメッセージを取得できませんでした。");
      const older = Array.isArray(data.messages) ? data.messages as Message[] : [];
      setMessages((previous) => {
        const map = new Map(older.map((item) => [item.id, item]));
        for (const item of previous) map.set(item.id, item);
        return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      });
      setHasMore(data.hasMore === true);
      requestAnimationFrame(() => {
        if (container) container.scrollTop += container.scrollHeight - previousHeight;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "過去のメッセージを取得できませんでした。");
    } finally {
      setLoadingOlder(false);
    }
  }

  async function changeMessage(messageId: string, action: "edit" | "delete", message = "") {
    if (updatingMessage) return;
    if (action === "delete" && !window.confirm("このメッセージを削除しますか？")) return;
    setUpdatingMessage(true);
    setError("");
    try {
      const response = await fetch(`/api/group-chats/${scopeType}/${scopeId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token()}` },
        body: JSON.stringify({ messageId, action, message }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "メッセージを変更できませんでした。");
      const updated = data.message as Message;
      setMessages((previous) => previous.map((item) => item.id === messageId ? { ...item, ...updated } : item));
      setEditingMessageId(null);
      setEditingText("");
      setOperationResult({ kind: "success", title: action === "edit" ? "編集しました" : "削除しました", message: action === "edit" ? "メッセージを更新しました。" : "メッセージを削除しました。" });
    } catch (e) {
      const message = e instanceof Error ? e.message : "メッセージを変更できませんでした。";
      setError(message);
      setOperationResult({ kind: "error", title: "変更できませんでした", message });
    } finally {
      setUpdatingMessage(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = messageText.trim();
    if (!message || sending || !canPost) return;
    setSending(true);
    setError("");
    try {
      const response = await fetch(`/api/group-chats/${scopeType}/${scopeId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token()}` },
        body: JSON.stringify({ message }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "メッセージを送信できませんでした。");
      setMessageText("");
      await load(false);
      setOperationResult({ kind: "success", title: "送信しました", message: "メッセージを送信しました。" });
    } catch (e) {
      const message = e instanceof Error ? e.message : "メッセージを送信できませんでした。";
      setError(message);
      setOperationResult({ kind: "error", title: "送信できませんでした", message });
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col bg-gray-50 text-gray-900">
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-black px-4 pb-4 pt-3 text-white">
        <button type="button" onClick={() => router.push(backPath)} className="py-2 text-sm text-gray-300">← 詳細に戻る</button>
        <h1 className="mt-2 text-xl font-bold">💬 {title}</h1>
        <p className="mt-1 text-xs text-gray-400">主催者・講師・参加確定者で共有するグループチャット</p>
      </header>

      {error && <p role="alert" className="mx-4 mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-gray-500">チャットを読み込み中…</div>
      ) : (
        <div ref={containerRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-5 pb-32">
          {hasMore && (
            <div className="text-center">
              <button type="button" onClick={loadOlder} disabled={loadingOlder} className="rounded-full border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-600 disabled:opacity-50">
                {loadingOlder ? "読み込み中…" : "過去のメッセージを読み込む"}
              </button>
            </div>
          )}
          {messages.length === 0 ? (
            <div className="flex min-h-[50vh] items-center justify-center text-center">
              <div><div className="text-4xl">💬</div><p className="mt-3 font-semibold">まだメッセージはありません</p><p className="mt-1 text-sm text-gray-500">確認したいことや質問を共有しましょう。</p></div>
            </div>
          ) : messages.map((item) => (
            <div key={item.id} className={`flex ${item.isMine ? "justify-end" : "justify-start"}`}>
              <div className="flex max-w-[85%] flex-col">
                {!item.isMine && <p className="mb-1 px-1 text-xs text-gray-500">{item.sender_name}</p>}
                <div className={`rounded-2xl px-4 py-3 shadow-sm ${item.isMine ? "rounded-br-md bg-black text-white" : "rounded-bl-md border border-gray-100 bg-white"}`}>
                  {editingMessageId === item.id ? (
                    <div className="w-full min-w-52">
                      <textarea value={editingText} onChange={(event) => setEditingText(event.target.value)} maxLength={1000} rows={3} disabled={updatingMessage} className="w-full rounded-lg bg-white p-2 text-sm text-gray-900" />
                      <div className="mt-2 flex justify-end gap-2">
                        <button type="button" onClick={() => { setEditingMessageId(null); setEditingText(""); }} disabled={updatingMessage} className="rounded-lg border border-white/40 px-3 py-1 text-xs">キャンセル</button>
                        <button type="button" onClick={() => void changeMessage(item.id, "edit", editingText)} disabled={updatingMessage || !editingText.trim()} className="rounded-lg bg-white px-3 py-1 text-xs font-bold text-black">{updatingMessage ? "保存中…" : "保存"}</button>
                      </div>
                    </div>
                  ) : (
                    <p className="whitespace-pre-wrap break-words text-sm leading-6">{item.message}</p>
                  )}
                </div>
                {item.isMine && canPost && !item.deleted_at && editingMessageId !== item.id && (
                  <div className="mt-1 flex justify-end gap-3 px-1">
                    <button type="button" onClick={() => { setEditingMessageId(item.id); setEditingText(item.message); }} className="text-[11px] text-blue-600">編集</button>
                    <button type="button" onClick={() => void changeMessage(item.id, "delete")} disabled={updatingMessage} className="text-[11px] text-red-600">削除</button>
                  </div>
                )}
                <p className={`mt-1 px-1 text-[11px] text-gray-400 ${item.isMine ? "text-right" : ""}`}>{formatTime(item.created_at)}{item.edited_at && !item.deleted_at ? " ・ 編集済み" : ""}</p>
              </div>
            </div>
          ))}
          <div ref={endRef} />
        </div>
      )}

      {canPost ? (
        <form onSubmit={submit} className="fixed bottom-0 left-0 right-0 border-t border-gray-200 bg-white/95 p-3 backdrop-blur">
          <div className="mx-auto flex max-w-xl items-end gap-2">
            <div className="flex-1 rounded-2xl border border-gray-200 bg-gray-50 px-3 py-2">
              <textarea value={messageText} onChange={(event) => setMessageText(event.target.value)} rows={1} maxLength={1000} disabled={sending} placeholder="メッセージを入力…" className="max-h-32 w-full resize-y bg-transparent text-sm outline-none" />
              <p className="text-right text-[10px] text-gray-400">{messageText.length}/1000</p>
            </div>
            <button type="submit" disabled={sending || !messageText.trim()} className="h-12 rounded-2xl bg-black px-4 font-bold text-white disabled:bg-gray-300">{sending ? "送信中…" : "送信"}</button>
          </div>
        </form>
      ) : !loading ? (
        <div className="border-t border-gray-200 bg-white px-4 py-4 text-center text-sm text-gray-500">このチャットは閲覧のみ利用できます。</div>
      ) : null}
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </main>
  );
}
