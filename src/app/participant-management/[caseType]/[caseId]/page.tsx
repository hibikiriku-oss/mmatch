"use client";

import { useParams, useRouter, useSearchParams } from "next/navigation";
import ParticipantManagementPanel from "@/components/ParticipantManagementPanel";

type CaseType = "performance_request" | "live_event" | "lesson_offer";
const CASE_TYPES: CaseType[] = ["performance_request", "live_event", "lesson_offer"];

export default function ParticipantManagementPage() {
  const params = useParams<{ caseType: string; caseId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const caseType = params.caseType as CaseType;
  const caseId = params.caseId;
  const isValidCaseType = CASE_TYPES.includes(caseType);

  const fallbackReturnTo = caseType === "live_event"
    ? `/performer/live-events/${encodeURIComponent(caseId)}`
    : caseType === "lesson_offer"
      ? `/performer/lesson/${encodeURIComponent(caseId)}`
      : `/facility/requests/${encodeURIComponent(caseId)}`;
  const requestedReturnTo = searchParams.get("returnTo");
  const returnTo = requestedReturnTo && requestedReturnTo.startsWith("/") && !requestedReturnTo.startsWith("//")
    ? requestedReturnTo
    : fallbackReturnTo;

  if (!isValidCaseType || !caseId) {
    return (
      <main className="min-h-screen bg-gray-50 px-4 py-6">
        <div className="mx-auto max-w-md rounded-2xl border border-red-200 bg-white p-5">
          <h1 className="font-bold text-red-800">参加者管理を表示できません</h1>
          <p className="mt-2 text-sm text-gray-600">案件情報が正しく指定されていません。</p>
          <button type="button" onClick={() => router.back()} className="mt-4 w-full rounded-xl border px-4 py-3 font-bold">戻る</button>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-6">
      <div className="mx-auto max-w-md">
        <button type="button" onClick={() => router.push(returnTo)} className="mb-4 text-sm font-semibold text-blue-700">
          ← 案件詳細に戻る
        </button>
        <header className="rounded-2xl border border-gray-200 bg-white p-5">
          <h1 className="text-xl font-bold text-gray-900">参加者リスト・当日参加QR</h1>
          <p className="mt-2 text-sm leading-6 text-gray-600">参加者の出欠・入金確認と、当日参加用QRコードをまとめて管理できます。</p>
        </header>
        <ParticipantManagementPanel caseType={caseType} caseId={caseId} />
      </div>
    </main>
  );
}
