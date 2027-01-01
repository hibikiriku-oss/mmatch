
"use client";

import { useCallback, useEffect, useState } from "react";
import PublicProfileVideo from "@/components/PublicProfileVideo";
import PublicMediaGallery from "@/components/PublicMediaGallery";
import { useParams, useRouter } from "next/navigation";
import { LESSON_FEATURE_ENABLED } from "@/lib/feature-flags";
import liff from "@line/liff";
import OperationResultModal from "@/components/OperationResultModal";

type Performer = {
  id: string;
  name?: string | null;
  area?: string | null;
  areas?: string[] | null;
  instruments?: string[] | null;
  genres?: string[] | null;
  bio?: string | null;
  status_level?: string | null;
  users?: {
    display_name?: string | null;
    picture_url?: string | null;
  } | null;
};

type LessonOffer = {
  id: string;
  performer_id: string;
  title: string;
  description?: string | null;
  instruments?: string[] | null;
  genres?: string[] | null;
  area?: string | null;
  address?: string | null;
  lesson_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  lesson_fee: number;
  capacity: number;
  target_levels?: string[] | null;
  status: string;
  created_at?: string;
  is_mine: boolean;
  my_application_status?: string | null;
  performers?: Performer | Performer[] | null;
};

type LessonApplicant = {
  id: string;
  name: string;
  instruments: string[];
  genres: string[];
  area: string | null;
  areas: string[];
  statusLevel: string | null;
  pictureUrl: string | null;
  avatarType: string | null;
  avatarEmoji: string | null;
};

type LessonApplication = {
  id: string;
  lessonOfferId: string;
  message: string | null;
  status: string;
  matchedAt: string | null;
  createdAt: string;
  applicant: LessonApplicant | null;
  teacherCompletionReportedAt?: string | null;
  studentCompletionReportedAt?: string | null;
  completedAt?: string | null;
  completionDisputedAt?: string | null;
  completionDisputeReason?: string | null;
  withdrawalRequest?: {
    id: string;
    reason: string;
    status: string;
    requestedAt: string;
    responseNote: string | null;
  } | null;
};

function levelLabel(value: string) {
  const normalized = value.trim().toLowerCase();
  if (["beginner", "初心者", "初級", "初級者"].includes(normalized)) return "ビギナー";
  if (["amateur", "アマ", "アマチュア"].includes(normalized)) return "アマチュア";
  if (["pro", "プロ", "プロフェッショナル"].includes(normalized)) return "プロ";
  return value;
}

function listText(values?: string[] | null) {
  return values?.length ? values.join("、") : "指定なし";
}

function formatDate(value?: string | null) {
  if (!value) return "未設定";

  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;

  return date.toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

function formatDateTime(value?: string | null) {
  if (!value) return "未設定";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  return date.toLocaleString("ja-JP", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function applicationStatusLabel(status: string) {
  switch (status) {
    case "pending":
      return "応募受付";
    case "accepted":
      return "承認済み";
    case "matched":
      return "マッチング成立";
    case "rejected":
      return "見送り";
    case "cancelled":
      return "キャンセル";
    case "completed":
      return "完了";
    default:
      return status || "状態未設定";
  }
}

function applicationStatusClass(status: string) {
  switch (status) {
    case "matched":
    case "accepted":
      return "bg-green-100 text-green-800";
    case "rejected":
    case "cancelled":
      return "bg-gray-100 text-gray-600";
    default:
      return "bg-blue-100 text-blue-800";
  }
}

export default function LessonDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const offerId = params.id;
  const [returnToMyEvents, setReturnToMyEvents] = useState(false);

  useEffect(() => {
    setReturnToMyEvents(new URLSearchParams(window.location.search).get("returnTo") === "/performer/my-events");
  }, []);

  const handleBack = () => {
    const returnTo = new URLSearchParams(window.location.search).get("returnTo");
    router.push(
      returnTo === "/performer/my-events"
        ? "/performer/my-events"
        : "/performer/lesson"
    );
  };

  const [offer, setOffer] = useState<LessonOffer | null>(null);
  const [lineUserId, setLineUserId] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const [applications, setApplications] = useState<LessonApplication[]>([]);
  const [myApplication, setMyApplication] = useState<LessonApplication | null>(null);
  const [completionActionId, setCompletionActionId] = useState("");
  const [cancellationActionId, setCancellationActionId] = useState("");
  const [withdrawalReason, setWithdrawalReason] = useState("");
  const [withdrawalActionId, setWithdrawalActionId] = useState("");
  const [applicationsLoading, setApplicationsLoading] = useState(false);
  const [applicationsError, setApplicationsError] = useState("");

  const loadApplications = useCallback(
    async (lessonOfferId: string) => {
      if (!lessonOfferId) return;

      setApplicationsLoading(true);
      setApplicationsError("");

      try {
        const idToken = liff.getIDToken();

        if (!idToken) {
          throw new Error(
            "LINEの本人確認情報を取得できません。再ログインしてください。"
          );
        }

        const response = await fetch(
          `/api/lesson-offers/${lessonOfferId}/applications`,
          {
            headers: {
              Authorization: `Bearer ${idToken}`,
            },
            cache: "no-store",
          }
        );

        const data = await response.json();

        if (!response.ok || !data.success) {
          throw new Error(
            data.error || "レッスン応募者を取得できませんでした"
          );
        }

        setApplications(
          Array.isArray(data.applications) ? data.applications : []
        );
      } catch (e) {
        setApplicationsError(
          e instanceof Error
            ? e.message
            : "レッスン応募者を取得できませんでした"
        );
        setApplications([]);
      } finally {
        setApplicationsLoading(false);
      }
    },
    []
  );

  const loadOffer = useCallback(async () => {
    try {
      const idToken = liff.getIDToken();

      if (!idToken) {
        throw new Error(
          "LINEの本人確認情報を取得できません。再ログインしてください。"
        );
      }

      const response = await fetch(
        `/api/lesson-offers/${offerId}`,
        {
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
          cache: "no-store",
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(
          data.error || "レッスン募集を取得できませんでした"
        );
      }

      setOffer(data.offer);
      setMyApplication(data.offer.my_application ?? null);

      if (data.offer?.is_mine) {
        await loadApplications(data.offer.id);
      } else {
        setApplications([]);
        setApplicationsError("");
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "レッスン募集を取得できませんでした"
      );
    } finally {
      setLoading(false);
    }
  }, [offerId, loadApplications]);

  useEffect(() => {
    let cancelled = false;

    async function initialize() {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error("LIFF IDが設定されていません");
        }

        await liff.init({ liffId });

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const profile = await liff.getProfile();

        if (cancelled) return;

        setLineUserId(profile.userId);
        await loadOffer();
      } catch (e) {
        if (cancelled) return;

        setError(
          e instanceof Error
            ? e.message
            : "初期化に失敗しました"
        );
        setLoading(false);
      }
    }

    initialize();

    return () => {
      cancelled = true;
    };
  }, [loadOffer]);

  async function handleApply() {
    if (!offer || !lineUserId || applying) return;

    if (offer.is_mine) {
      setError("自分が募集したレッスンには応募できません");
      return;
    }

    if (offer.status !== "open") {
      setError("このレッスンは現在募集していません");
      return;
    }

    setApplying(true);
    setError("");
    setNotice("");

    try {
      const idToken = liff.getIDToken();

      if (!idToken) {
        throw new Error(
          "LINEの本人確認情報を取得できません。再ログインしてください。"
        );
      }

      const response = await fetch(
        `/api/lesson-offers/${offer.id}/applications`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ message: message.trim() }),
        }
      );

      const data = await response.json();

      if (!response.ok || data.success === false) {
        throw new Error(
          data.error || "応募できませんでした"
        );
      }

      setNotice("レッスンに応募しました！");
      setOperationResult({ kind: "success", title: "レッスンに応募しました", message: "応募を受け付けました。募集者からの回答をお待ちください。" });
      setMessage("");
    } catch (e) {
      const message = e instanceof Error ? e.message : "応募に失敗しました";
      setError(message);
      setOperationResult({ kind: "error", title: "レッスンに応募できませんでした", message });
    } finally {
      setApplying(false);
    }
  }

  function handleEdit() {
    if (!offer?.is_mine || offer.status !== "open") {
      setError("募集中の自分のレッスンだけ編集できます");
      return;
    }

    router.push(`/performer/lesson/${offer.id}/edit`);
  }

  async function handleWithdraw() {
    if (!offer || !offer.is_mine || (offer.status !== "open" && offer.status !== "withdrawn") || withdrawing) {
      return;
    }

    const isAlreadyWithdrawn = offer.status === "withdrawn";
    const confirmed = window.confirm(
      isAlreadyWithdrawn
        ? "この募集は既に取り下げ済みです。\n\n残っている未完了の成立済みレッスンを自動キャンセルしますか？\n既存の返金ルールに従って返金し、相手にも通知します。\n完了済み・異議申し立て中のレッスンは対象外です。"
        : "このレッスン募集を取り下げますか？\n\n" +
          "未成立の応募は見送りになります。\n" +
          "成立済みで未完了のレッスンは、既存の返金ルールに従って自動キャンセルされます。\n" +
          "完了済み・異議申し立て中のレッスンは自動キャンセルされません。\n\n" +
          "取り下げ後、この募集への新しい応募はできなくなります。"
    );

    if (!confirmed) return;

    setWithdrawing(true);
    setError("");
    setNotice("");

    try {
      const idToken = liff.getIDToken();

      if (!idToken) {
        throw new Error(
          "LINEの本人確認情報を取得できません。再ログインしてください。"
        );
      }

      const response = await fetch(
        `/api/lesson-offers/${offer.id}/withdraw`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
          cache: "no-store",
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(
          data.error || "レッスン募集を取り下げできませんでした"
        );
      }

      const cancelledCount = Number(data.cancelledCount ?? 0);
      const refundTotal = Number(data.refundTotal ?? 0);
      const withdrawMessage =
        (data.alreadyWithdrawn
          ? "この募集は既に取り下げ済みです。"
          : "レッスン募集を取り下げました。") +
        (cancelledCount > 0
          ? " 未完了の成立済みレッスンを" + cancelledCount + "件キャンセルしました。"
          : data.alreadyWithdrawn
            ? " 自動キャンセルの対象となるレッスンはありませんでした。"
            : "") +
        (refundTotal > 0 ? " 返金合計：" + refundTotal + "コイン。" : "");
      setNotice(withdrawMessage);
      setOperationResult({ kind: "success", title: "レッスン募集の取り下げが完了しました", message: withdrawMessage });
      await loadOffer();
    } catch (e) {
      const message = e instanceof Error ? e.message : "レッスン募集の取り下げに失敗しました";
      setError(message);
      setOperationResult({ kind: "error", title: "レッスン募集を取り下げできませんでした", message });
    } finally {
      setWithdrawing(false);
    }
  }

  async function handleRequestLessonWithdrawal() {
    if (!myApplication || withdrawalActionId || !withdrawalReason.trim()) return;
    if (myApplication.status !== "matched" || myApplication.completedAt || myApplication.completionDisputedAt) return;
    setWithdrawalActionId(myApplication.id);
    try {
      const idToken = liff.getIDToken();
      if (!idToken) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
      const response = await fetch(`/api/lesson-applications/${myApplication.id}/withdrawal-request`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ action: "request", reason: withdrawalReason.trim() }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "取り下げ申請を送信できませんでした。");
      const message = data.notificationPending
        ? "取り下げ申請を先生に送信しました。LINE通知は配信待ちです。"
        : "取り下げ申請を先生に送信しました。先生の確認・回答をお待ちください。";
      setOperationResult({ kind: "success", title: "取り下げを申請しました", message });
      setWithdrawalReason("");
      await loadOffer();
    } catch (e) {
      const message = e instanceof Error ? e.message : "取り下げ申請を送信できませんでした。";
      setOperationResult({ kind: "error", title: "取り下げ申請に失敗しました", message });
    } finally {
      setWithdrawalActionId("");
    }
  }

  async function handleWithdrawalDecision(applicationId: string, requestId: string, approve: boolean) {
    if (withdrawalActionId) return;
    const confirmed = window.confirm(
      approve
        ? "取り下げ申請を承認しますか？\\n承認するとレッスンがキャンセルされ、既存の返金ルールに従って返金処理されます。"
        : "取り下げ申請を却下しますか？\\n応募・成立状態は維持されます。"
    );
    if (!confirmed) return;
    setWithdrawalActionId(applicationId);
    try {
      const idToken = liff.getIDToken();
      if (!idToken) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
      const responseNote = approve ? "" : (window.prompt("応募者に伝える回答（任意・1000文字以内）") ?? "");
      if (responseNote.length > 1000) throw new Error("回答は1000文字以内で入力してください。");
      const response = await fetch(`/api/lesson-applications/${applicationId}/withdrawal-request`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ action: approve ? "approve" : "reject", requestId, responseNote }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "申請への回答に失敗しました。");
      const message = approve
        ? `取り下げ申請を承認し、レッスンをキャンセルしました。返金額：${Number(data.refundAmount ?? 0)}コイン。`
        : "取り下げ申請を却下しました。レッスンの成立状態は維持されています。";
      setOperationResult({ kind: "success", title: approve ? "取り下げを承認しました" : "取り下げを却下しました", message });
      await loadOffer();
    } catch (e) {
      const message = e instanceof Error ? e.message : "申請への回答に失敗しました。";
      setOperationResult({ kind: "error", title: "申請への回答に失敗しました", message });
    } finally {
      setWithdrawalActionId("");
    }
  }

  async function handleLessonCancellation(applicationId: string) {
    if (cancellationActionId) return;
    const confirmed = window.confirm(
      "募集者がレッスン募集を取り下げています。\n\n" +
      "この成立済みレッスンをキャンセルしますか？\n" +
      "キャンセル処理では、既存の返金ルールに従って支払済みレッスン手数料を返金します。"
    );
    if (!confirmed) return;

    setCancellationActionId(applicationId);
    setError("");
    setNotice("");

    try {
      const idToken = liff.getIDToken();
      if (!idToken) {
        throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
      }
      const response = await fetch(`/api/lesson-applications/${applicationId}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${idToken}` },
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || "レッスンをキャンセルできませんでした。");
      }
      const refundAmount = Number(data.refundAmount ?? 0);
      const refundPendingAmount = Number(data.refundPendingAmount ?? 0);
      const cancellationMessage = data.alreadyCancelled
        ? "このレッスンは既にキャンセルされています。"
        : data.refundPending && refundPendingAmount > 0
          ? `レッスンをキャンセルしました。返金対象の${refundPendingAmount}コインは返金処理待ちです。`
          : refundAmount > 0
            ? `レッスンをキャンセルしました。支払者に${refundAmount}コインを返金しました。`
            : "レッスンをキャンセルしました。";
      setNotice(cancellationMessage);
      setOperationResult({ kind: "success", title: "レッスンをキャンセルしました", message: cancellationMessage });
      await loadOffer();
    } catch (e) {
      const message = e instanceof Error ? e.message : "レッスンのキャンセルに失敗しました。";
      setError(message);
      setOperationResult({ kind: "error", title: "レッスンをキャンセルできませんでした", message });
    } finally {
      setCancellationActionId("");
    }
  }

  async function handleCompletionReport(applicationId: string) {
    if (completionActionId) return;
    const confirmed = window.confirm("このレッスンの実施が完了したことを報告しますか？\n双方が報告すると直ちに完了となり、片方のみの場合は7日後に自動完了します。");
    if (!confirmed) return;
    setCompletionActionId(applicationId); setError(""); setNotice("");
    try {
      const idToken = liff.getIDToken();
      if (!idToken) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
      const response = await fetch(`/api/lesson-applications/${applicationId}/completion`, {
        method: "POST", headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "完了報告できませんでした。");
      const completionMessage = data.completed ? "双方の完了報告が揃い、レッスンが完了しました。" : "完了報告を受け付けました。相手の報告後、または7日後に完了します。";
      setNotice(completionMessage);
      setOperationResult({ kind: "success", title: data.completed ? "レッスン完了" : "完了報告を受け付けました", message: completionMessage });
      await loadOffer();
    } catch (e) { const message = e instanceof Error ? e.message : "完了報告に失敗しました。"; setError(message); setOperationResult({ kind: "error", title: "完了報告に失敗しました", message }); }
    finally { setCompletionActionId(""); }
  }

  async function handleCompletionDispute(applicationId: string) {
    if (completionActionId) return;
    const reason = window.prompt("異議申し立ての理由を入力してください（2000文字以内）。");
    if (!reason || !reason.trim()) return;
    setCompletionActionId(applicationId); setError(""); setNotice("");
    try {
      const idToken = liff.getIDToken();
      if (!idToken) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
      const response = await fetch(`/api/lesson-applications/${applicationId}/dispute`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ reason: reason.trim() }), cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "異議申し立てできませんでした。");
      const disputeMessage = "異議申し立てを受け付けました。管理者が確認するまで完了処理を保留します。";
      setNotice(disputeMessage);
      setOperationResult({ kind: "success", title: "異議申し立てを受け付けました", message: disputeMessage });
      await loadOffer();
    } catch (e) { const message = e instanceof Error ? e.message : "異議申し立てに失敗しました。"; setError(message); setOperationResult({ kind: "error", title: "異議申し立てに失敗しました", message }); }
    finally { setCompletionActionId(""); }
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-xl p-4">
        <p className="py-12 text-center">読み込み中…</p>
      </main>
    );
  }

  if (!offer) {
    return (
      <main className="mx-auto max-w-xl p-4">
        <button
          type="button"
          onClick={() => handleBack()}
          className="mb-4 rounded-lg border px-4 py-2"
        >
          {returnToMyEvents ? "← マイイベントに戻る" : "← レッスン一覧に戻る"}
        </button>
        <p className="rounded-lg bg-red-50 p-4 text-red-700">
          {error || "レッスン募集が見つかりません"}
        </p>
      </main>
    );
  }

  const performer = Array.isArray(offer.performers)
    ? offer.performers[0]
    : offer.performers;

  const teacherName = performer?.name || "先生";

  const isOpen = offer.status === "open";

  const offerStatusLabel =
    offer.status === "withdrawn"
      ? "取り下げ済み"
      : isOpen
        ? "募集中"
        : "募集終了";

  return (
    <main className="mx-auto max-w-xl space-y-4 p-4 pb-10">
      <button
        type="button"
        onClick={() => handleBack()}
        className="rounded-lg border px-4 py-2 text-sm"
      >
        {returnToMyEvents ? "← マイイベントに戻る" : "← レッスン一覧に戻る"}
      </button>

      {error && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}

      {notice && (
        <p className="rounded-lg bg-green-50 p-3 text-sm text-green-800">
          {notice}
        </p>
      )}

      <section className="space-y-4 rounded-2xl border bg-white p-5 shadow-sm">
        <div className="flex flex-wrap gap-2">
          {(offer.target_levels ?? []).length > 0 ? (
            offer.target_levels!.map((level) => (
              <span
                key={level}
                className="rounded-full bg-blue-50 px-3 py-1 text-sm text-blue-700"
              >
                {levelLabel(level)}
              </span>
            ))
          ) : (
            <span className="rounded-full bg-gray-100 px-3 py-1 text-sm text-gray-600">
              対象レベル指定なし
            </span>
          )}

          <span
            className={`rounded-full px-3 py-1 text-sm ${
              isOpen
                ? "bg-green-50 text-green-700"
                : "bg-gray-100 text-gray-600"
            }`}
          >
            {offerStatusLabel}
          </span>
        </div>

        <h1 className="text-2xl font-bold">{offer.title}</h1>

        <div className="rounded-xl bg-gray-50 p-4">
          <p className="text-sm text-gray-500">レッスン料金</p>
          <p className="text-2xl font-bold">
            {offer.lesson_fee === 0
              ? "無料"
              : `¥${offer.lesson_fee.toLocaleString("ja-JP")}`}
          </p>
        </div>

        <div className="space-y-3">
          <div>
            <p className="text-sm text-gray-500">先生</p>
            <p className="font-semibold">{teacherName}</p>
            {performer?.status_level && (
              <p className="mt-1 text-sm text-gray-600">
                レベル：{levelLabel(performer.status_level)}
              </p>
            )}
            {performer?.bio && (
              <p className="mt-2 whitespace-pre-wrap text-sm leading-6">
                {performer.bio}
              </p>
            )}
            {performer?.id && <PublicProfileVideo profileType="performer" profileId={performer.id} />}
            {performer?.id && <PublicMediaGallery scopeType="performer_profile" scopeId={performer.id} title="プロフィール画像" />}
          </div>

          <div>
            <p className="text-sm text-gray-500">楽器</p>
            <p>{listText(offer.instruments)}</p>
          </div>

          <div>
            <p className="text-sm text-gray-500">ジャンル</p>
            <p>{listText(offer.genres)}</p>
          </div>

          <div>
            <p className="text-sm text-gray-500">開催エリア</p>
            <p>{offer.area || "未設定"}</p>
          </div>

          {offer.address && (
            <div>
              <p className="text-sm text-gray-500">詳しい開催住所</p>
              <p>{offer.address}</p>
            </div>
          )}

          <div>
            <p className="text-sm text-gray-500">開催日</p>
            <p>{formatDate(offer.lesson_date)}</p>
          </div>

          <div>
            <p className="text-sm text-gray-500">時間</p>
            <p>
              {offer.start_time || "未設定"}
              {" ～ "}
              {offer.end_time || "未設定"}
            </p>
          </div>

          <div>
            <p className="text-sm text-gray-500">募集人数</p>
            <p>{offer.capacity}人</p>
          </div>

          <div>
            <p className="text-sm text-gray-500">レッスン内容</p>
            <p className="whitespace-pre-wrap leading-7">
              {offer.description || "説明はありません"}
            </p>
          </div>
        </div>
      </section>

      <PublicMediaGallery scopeType="lesson_offer" scopeId={offer.id} title="募集画像" />

      {((offer.is_mine && applications.some((application) => application.status === "matched")) ||
        (!offer.is_mine && offer.my_application_status === "matched")) && (
        <button
          type="button"
          onClick={() => router.push(`/performer/lesson/${offer.id}/chat`)}
          className="w-full rounded-xl bg-black px-4 py-3 font-bold text-white"
        >
          💬 レッスンのグループチャットを開く
        </button>
      )}

      {!offer.is_mine && myApplication?.status === "matched" && (
        <section className="space-y-3 rounded-2xl border border-blue-200 bg-blue-50 p-4">
          <h2 className="font-bold text-blue-900">レッスンの実施状況</h2>
          <p className="text-sm text-blue-800">
            先生の完了報告：{myApplication.teacherCompletionReportedAt ? formatDateTime(myApplication.teacherCompletionReportedAt) : "未報告"}<br />
            あなたの完了報告：{myApplication.studentCompletionReportedAt ? formatDateTime(myApplication.studentCompletionReportedAt) : "未報告"}
          </p>
          {myApplication.completedAt ? (
            <p className="font-semibold text-green-700">レッスン完了：{formatDateTime(myApplication.completedAt)}</p>
          ) : myApplication.completionDisputedAt ? (
            <p className="font-semibold text-amber-800">異議申し立て中です。完了処理は保留されています。</p>
          ) : (
            <button type="button" disabled={completionActionId===myApplication.id} onClick={() => void handleCompletionReport(myApplication.id)} className="w-full rounded-xl bg-blue-700 px-4 py-3 font-bold text-white disabled:opacity-50">
              {completionActionId===myApplication.id ? "処理中…" : "レッスン完了を報告する"}
            </button>
          )}
          {!myApplication.completionDisputedAt && !myApplication.completedAt && (
            <button type="button" disabled={completionActionId===myApplication.id} onClick={() => void handleCompletionDispute(myApplication.id)} className="w-full rounded-xl border border-amber-400 bg-white px-4 py-2 text-sm font-semibold text-amber-800 disabled:opacity-50">
              完了状況に異議を申し立てる
            </button>
          )}
          {offer.status === "withdrawn" && !myApplication.completedAt && !myApplication.completionDisputedAt && (
            <button
              type="button"
              disabled={Boolean(cancellationActionId)}
              onClick={() => void handleLessonCancellation(myApplication.id)}
              className="w-full rounded-xl border border-red-300 bg-white px-4 py-3 text-sm font-bold text-red-700 disabled:opacity-50"
            >
              {cancellationActionId === myApplication.id ? "キャンセル処理中…" : "取り下げ済みのレッスンをキャンセルする"}
            </button>
          )}
        </section>
      )}

      {!offer.is_mine && myApplication?.status === "matched" && !myApplication.completedAt && !myApplication.completionDisputedAt && (
        <section className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="font-bold text-amber-900">レッスンの取り下げ申請</h2>
          {myApplication.withdrawalRequest?.status === "pending" ? (
            <p className="text-sm leading-6 text-amber-900">取り下げ申請を送信済みです。先生の確認・回答をお待ちください。</p>
          ) : myApplication.withdrawalRequest?.status === "rejected" ? (
            <div className="space-y-2 text-sm text-amber-900">
              <p>前回の申請は先生に承認されませんでした。</p>
              {myApplication.withdrawalRequest.responseNote && <p className="whitespace-pre-wrap">先生からの回答：{myApplication.withdrawalRequest.responseNote}</p>}
              <p>必要に応じて理由を改めて入力し、再申請できます。</p>
            </div>
          ) : (
            <p className="text-sm leading-6 text-amber-900">やむを得ずレッスンを取り下げたい場合は、理由を入力して先生に申請してください。先生が承認するまでは成立状態と予約内容は変わりません。</p>
          )}
          {myApplication.withdrawalRequest?.status !== "pending" && (
            <>
              <textarea value={withdrawalReason} onChange={(event) => setWithdrawalReason(event.target.value)} maxLength={2000} rows={3} placeholder="取り下げを希望する理由を入力してください（必須）" className="w-full rounded-lg border border-amber-200 bg-white p-3 text-sm" />
              <button type="button" disabled={!withdrawalReason.trim() || Boolean(withdrawalActionId)} onClick={() => void handleRequestLessonWithdrawal()} className="w-full rounded-xl bg-amber-700 px-4 py-3 font-bold text-white disabled:opacity-50">
                {withdrawalActionId === myApplication.id ? "申請中…" : "理由を添えて取り下げを申請する"}
              </button>
            </>
          )}
        </section>
      )}

      {offer.is_mine ? (
        <>
          <section className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm leading-6 text-amber-900">
              これはあなたが募集しているレッスンです。
              {isOpen
                ? "募集中のレッスンは編集または取り下げができます。"
                : offer.status === "withdrawn"
                  ? "この募集は取り下げ済みです。"
                  : "この募集は終了しています。"}
            </p>

            {LESSON_FEATURE_ENABLED && isOpen && (
              <button
                type="button"
                onClick={handleEdit}
                className="w-full rounded-xl bg-black px-4 py-3 font-bold text-white"
              >
                ✏️ 募集内容を編集する
              </button>
            )}

            {(isOpen || offer.status === "withdrawn") && (
              <button
                type="button"
                onClick={handleWithdraw}
                disabled={withdrawing || applicationsLoading || Boolean(applicationsError)}
                className="w-full rounded-xl border border-red-300 bg-white px-4 py-3 font-bold text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {withdrawing
                  ? "キャンセル処理中…"
                  : applicationsLoading
                    ? "応募状況を確認中…"
                    : applicationsError
                      ? "応募状況を確認できないため操作できません"
                      : offer.status === "withdrawn"
                        ? "未完了の成立済みレッスンを整理する"
                        : "募集を取り下げる"}
              </button>
            )}
          </section>

          <button type="button"
            onClick={() => router.push(`/participant-management/lesson_offer/${encodeURIComponent(offer.id)}?returnTo=${encodeURIComponent(`/performer/lesson/${offer.id}`)}`)}
            className="w-full rounded-xl border-2 border-blue-300 bg-blue-50 px-4 py-3.5 text-sm font-bold text-blue-800 shadow-sm">
            👥 参加者リスト・当日QRチケット
          </button>

          <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-gray-900">
                  応募者一覧
                </h2>
                <p className="mt-1 text-sm text-gray-500">
                  このレッスンへの応募内容を確認できます。
                </p>
              </div>
              <span className="shrink-0 rounded-full bg-blue-50 px-3 py-1 text-sm font-bold text-blue-700">
                {applications.length}人
              </span>
            </div>

            <button
              type="button"
              onClick={() => loadApplications(offer.id)}
              disabled={applicationsLoading || !lineUserId}
              className="w-full rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 disabled:opacity-50"
            >
              {applicationsLoading ? "更新中…" : "応募者一覧を更新"}
            </button>

            {applicationsError && (
              <div
                role="alert"
                className="rounded-xl bg-red-50 p-3 text-sm leading-6 text-red-700"
              >
                {applicationsError}
              </div>
            )}

            {applicationsLoading && applications.length === 0 ? (
              <p className="py-6 text-center text-sm text-gray-500">
                応募者を読み込み中…
              </p>
            ) : applications.length === 0 ? (
              <div className="rounded-xl bg-gray-50 p-5 text-center">
                <p className="font-semibold text-gray-700">
                  まだ応募はありません
                </p>
                <p className="mt-2 text-sm leading-6 text-gray-500">
                  応募が届くと、ここに応募者とメッセージが表示されます。
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {applications.map((application) => {
                  const applicant = application.applicant;
                  const areas = applicant?.areas?.length
                    ? applicant.areas
                    : applicant?.area
                      ? [applicant.area]
                      : [];

                  return (
                    <article
                      key={application.id}
                      className="rounded-xl border border-gray-200 p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          {applicant?.avatarType === "emoji" && applicant.avatarEmoji ? (
                            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gray-100 text-2xl">
                              {applicant.avatarEmoji}
                            </div>
                          ) : applicant?.avatarType !== "emoji" && applicant?.pictureUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={applicant.pictureUrl}
                              alt=""
                              className="h-12 w-12 shrink-0 rounded-full object-cover"
                            />
                          ) : (
                            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gray-100 text-xl">
                              🎹
                            </div>
                          )}
                          <div className="min-w-0">
                            <h3 className="break-words font-bold text-gray-900">
                              {applicant?.name || "応募者情報を取得できません"}
                            </h3>
                            <p className="mt-1 text-xs text-gray-500">
                              応募日時：{formatDateTime(application.createdAt)}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${applicationStatusClass(application.status)}`}
                        >
                          {applicationStatusLabel(application.status)}
                        </span>
                      </div>

                      {applicant && (
                        <div className="mt-3 space-y-2 text-sm text-gray-600">
                          <p>
                            <span className="font-semibold text-gray-700">
                              楽器：
                            </span>
                            {listText(applicant.instruments)}
                          </p>
                          <p>
                            <span className="font-semibold text-gray-700">
                              ジャンル：
                            </span>
                            {listText(applicant.genres)}
                          </p>
                          <p>
                            <span className="font-semibold text-gray-700">
                              エリア：
                            </span>
                            {areas.length ? areas.join("、") : "未設定"}
                          </p>
                          {applicant.statusLevel && (
                            <p>
                              <span className="font-semibold text-gray-700">
                                レベル：
                              </span>
                              {applicant.statusLevel}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="mt-4 rounded-lg bg-gray-50 p-3">
                        <p className="text-xs font-bold text-gray-500">
                          応募メッセージ
                        </p>
                        <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-gray-700">
                          {application.message || "メッセージはありません。"}
                        </p>
                      </div>

                      {application.matchedAt && (
                        <p className="mt-3 text-xs text-green-700">
                          マッチング日時：{formatDateTime(application.matchedAt)}
                        </p>
                      )}
                      {application.withdrawalRequest?.status === "pending" && (
                        <div className="mt-3 space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                          <p className="font-bold text-amber-900">生徒から取り下げ申請が届いています</p>
                          <p className="whitespace-pre-wrap text-sm leading-6 text-amber-900">{application.withdrawalRequest.reason}</p>
                          <p className="text-xs text-amber-800">申請日時：{formatDateTime(application.withdrawalRequest.requestedAt)}</p>
                          <div className="grid grid-cols-2 gap-2">
                            <button type="button" disabled={Boolean(withdrawalActionId)} onClick={() => void handleWithdrawalDecision(application.id, application.withdrawalRequest!.id, true)} className="rounded-lg bg-red-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">承認してキャンセル</button>
                            <button type="button" disabled={Boolean(withdrawalActionId)} onClick={() => void handleWithdrawalDecision(application.id, application.withdrawalRequest!.id, false)} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-gray-800 disabled:opacity-50">却下する</button>
                          </div>
                        </div>
                      )}
                      {application.status === "matched" && (
                        <div className="mt-3 space-y-2 rounded-lg bg-blue-50 p-3">
                          <p className="text-xs text-blue-900">
                            先生の完了報告：{application.teacherCompletionReportedAt ? formatDateTime(application.teacherCompletionReportedAt) : "未報告"} / 生徒の完了報告：{application.studentCompletionReportedAt ? formatDateTime(application.studentCompletionReportedAt) : "未報告"}
                          </p>
                          {application.completedAt ? (
                            <p className="text-sm font-bold text-green-700">レッスン完了：{formatDateTime(application.completedAt)}</p>
                          ) : application.completionDisputedAt ? (
                            <p className="text-sm font-bold text-amber-800">異議申し立て中・完了保留</p>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              <button type="button" disabled={completionActionId===application.id} onClick={() => void handleCompletionReport(application.id)} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">完了を報告</button>
                              <button type="button" disabled={completionActionId===application.id} onClick={() => void handleCompletionDispute(application.id)} className="rounded-lg border border-amber-400 bg-white px-3 py-2 text-xs font-bold text-amber-800 disabled:opacity-50">異議申し立て</button>
                            </div>
                          )}
                          {offer.status === "withdrawn" && !application.completedAt && !application.completionDisputedAt && (
                            <button
                              type="button"
                              disabled={Boolean(cancellationActionId)}
                              onClick={() => void handleLessonCancellation(application.id)}
                              className="w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-700 disabled:opacity-50"
                            >
                              {cancellationActionId === application.id ? "キャンセル処理中…" : "取り下げ済みのレッスンをキャンセルする"}
                            </button>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      ) : isOpen && LESSON_FEATURE_ENABLED ? (
        <section className="space-y-3 rounded-2xl border p-5">
          <h2 className="text-lg font-bold">このレッスンに応募する</h2>
          <p className="text-sm leading-6 text-gray-600">
            先生へのメッセージを入力できます（任意）。
          </p>

          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            maxLength={1000}
            rows={4}
            placeholder="例：ピアノを始めたばかりです。基礎から教えていただきたいです。"
            className="w-full rounded-lg border p-3 text-sm"
          />

          <button
            type="button"
            onClick={handleApply}
            disabled={applying || !lineUserId}
            className="w-full rounded-xl bg-blue-600 px-4 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {applying ? "応募中…" : "このレッスンに応募する"}
          </button>

          <p className="text-xs leading-5 text-gray-500">
            応募時に、応募者側のコインが差し引かれることはありません。
          </p>
        </section>
      ) : (
        <section className="rounded-xl border bg-gray-50 p-4 text-sm text-gray-600">
          {offer.status === "withdrawn"
            ? "このレッスン募集は取り下げられました。"
            : LESSON_FEATURE_ENABLED
              ? "このレッスンは現在応募できません。"
              : "レッスンの応募機能は現在停止しています。"}
        </section>
      )}
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </main>
  );
}
