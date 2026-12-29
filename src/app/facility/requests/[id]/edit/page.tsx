"use client";

import FloatingFormError from "@/components/FloatingFormError";
import OperationResultModal from "@/components/OperationResultModal";


import { instrumentOptions, genreOptions } from "@/lib/music-options";
import MediaAssetManager from "@/components/MediaAssetManager";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import liff from "@line/liff";

type PerformanceRequest = {
  id: string;
  title: string;
  description: string | null;
  performance_date: string;
  application_deadline: string;
  start_time: string;
  end_time: string;
  area: string | null;
  venue_address: string | null;
  instruments: string[];
  genres: string[];
  reward: number | null;
  request_type: string;
  max_participants: number | null;
  min_participants: number | null;
  participation_fee: number | null;
  rental_fee: number | null;
  target_levels: string[] | null;
  status: "open" | "matched" | "closed";
};

function getJapanToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function formatDate(date: string): string {
  if (!date) return "";
  const [year, month, day] = date.split("-");
  return `${year}年${Number(month)}月${Number(day)}日`;
}

const PARTICIPATION_TYPES = ["live", "festival", "session"];



const statusLevelOptions = [
  { value: "beginner", label: "ビギナー", description: "やったことが無い、または経験の少ない方" },
  { value: "amateur", label: "アマチュア", description: "趣味や経験を活かして演奏する方" },
  { value: "pro", label: "プロ", description: "演奏を仕事として活動している方" },
];

const checkboxClass =
  "flex items-center gap-2 rounded-xl border p-3 text-sm cursor-pointer";

function parseCustomValues(value: string): string[] {
  return value
    .split(/[,、]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function toggleChoice(
  value: string,
  current: string[],
  setCurrent: (next: string[]) => void
) {
  setCurrent(
    current.includes(value)
      ? current.filter((item) => item !== value)
      : [...current, value]
  );
}

export default function FacilityRequestEditPage() {
  const params = useParams();
  const router = useRouter();
  const requestId = params.id as string;

  const [request, setRequest] =
    useState<PerformanceRequest | null>(null);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [performanceDate, setPerformanceDate] = useState("");
  const [applicationDeadline, setApplicationDeadline] =
    useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [area, setArea] = useState("");
  const [venueAddress, setVenueAddress] = useState("");
  const [registeredFacilityAddress, setRegisteredFacilityAddress] = useState("");
  const [instruments, setInstruments] = useState<string[]>([]);
  const [otherInstrument, setOtherInstrument] = useState("");
  const [genres, setGenres] = useState<string[]>([]);
  const [otherGenre, setOtherGenre] = useState("");
  const [reward, setReward] = useState("");
  const [participationFee, setParticipationFee] = useState("");
  const [rentalFee, setRentalFee] = useState("");
  const [maxParticipants, setMaxParticipants] = useState("");
  const [minParticipants, setMinParticipants] = useState("");
  const [targetLevels, setTargetLevels] = useState<string[]>([
    "beginner",
    "amateur",
    "pro",
  ]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const isParticipationType =
    !!request && PARTICIPATION_TYPES.includes(request.request_type);
  const isRental = request?.request_type === "rental";
  const isSession = request?.request_type === "session";

  const [formError, setFormError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);


  useEffect(() => {
    if (requestId) {
      void loadRequest();
    }
  }, [requestId]);

  async function loadRequest() {
    try {
      setLoading(true);
      setError("");

      await liff.init({
        liffId: process.env.NEXT_PUBLIC_LIFF_ID!,
        withLoginOnExternalBrowser: true,
      });

      if (!liff.isLoggedIn()) {
        liff.login();
        return;
      }

      const idToken = liff.getIDToken();

      if (!idToken) {
        throw new Error(
          "LINEの本人確認情報を取得できません。再ログインしてください。"
        );
      }

      const response = await fetch(
        `/api/performance-requests/${requestId}`,
        {
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
          cache: "no-store",
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "オファー情報を取得できませんでした"
        );
      }

      const loadedRequest =
        data.request as PerformanceRequest;

      setRequest(loadedRequest);
      setMaxParticipants(loadedRequest.max_participants?.toString() || "");
      setMinParticipants(loadedRequest.min_participants?.toString() || "1");

      try {
        const facilityResponse = await fetch("/api/facilities", {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        if (facilityResponse.ok) {
          const facilityData = await facilityResponse.json();
          setRegisteredFacilityAddress(
            typeof facilityData.facility?.address === "string"
              ? facilityData.facility.address
              : ""
          );
        }
      } catch {
        // 住所のコピー補助が使えない場合も、開催場所住所は手入力できる。
      }

      if (loadedRequest.status !== "open") {
        setError(
          "マッチング済みまたは募集終了のオファーは編集できません。"
        );
        return;
      }

      setTitle(loadedRequest.title || "");
      setDescription(loadedRequest.description || "");
      setPerformanceDate(loadedRequest.performance_date || "");
      setApplicationDeadline(
        loadedRequest.application_deadline || ""
      );
      setStartTime(
        loadedRequest.start_time
          ? loadedRequest.start_time.slice(0, 5)
          : ""
      );
      setEndTime(
        loadedRequest.end_time
          ? loadedRequest.end_time.slice(0, 5)
          : ""
      );
      setArea(loadedRequest.area || "");
      setVenueAddress(loadedRequest.venue_address || "");
      const savedInstruments = Array.isArray(loadedRequest.instruments)
        ? loadedRequest.instruments
        : [];
      setInstruments(savedInstruments.filter((item) => instrumentOptions.includes(item)));
      setOtherInstrument(
        savedInstruments.filter((item) => !instrumentOptions.includes(item)).join(", ")
      );

      const savedGenres = Array.isArray(loadedRequest.genres)
        ? loadedRequest.genres
        : [];
      setGenres(savedGenres.filter((item) => genreOptions.includes(item)));
      setOtherGenre(
        savedGenres.filter((item) => !genreOptions.includes(item)).join(", ")
      );
      setReward(
        loadedRequest.reward !== null &&
          loadedRequest.reward !== undefined
          ? String(loadedRequest.reward)
          : ""
      );
      setParticipationFee(
        loadedRequest.participation_fee !== null &&
          loadedRequest.participation_fee !== undefined
          ? String(loadedRequest.participation_fee)
          : ""
      );
      setRentalFee(
        loadedRequest.rental_fee !== null &&
          loadedRequest.rental_fee !== undefined
          ? String(loadedRequest.rental_fee)
          : ""
      );

      // 旧案件で募集対象ランクが未設定の場合は、全ランクを選択する。
      const allTargetLevels = ["beginner", "amateur", "pro"];
      const eligibleTargetLevels =
        Number(loadedRequest.reward ?? 0) > 0
          ? allTargetLevels.filter((level) => level !== "beginner")
          : allTargetLevels;
      const savedTargetLevels = Array.isArray(loadedRequest.target_levels)
        ? loadedRequest.target_levels.filter((level) =>
            eligibleTargetLevels.includes(level)
          )
        : [];

      setTargetLevels(
        savedTargetLevels.length > 0
          ? Array.from(new Set(savedTargetLevels))
          : eligibleTargetLevels
      );
    } catch (err) {
      console.error(err);
      setError(
        err instanceof Error
          ? err.message
          : "オファー情報を取得できませんでした"
      );
    } finally {
      setLoading(false);
    }
  }

  function validateOptionalFee(
    value: string,
    label: string
  ): number | null {
    if (value.trim() === "") return null;

    const number = Number(value);

    if (!Number.isInteger(number) || number < 0) {
      throw new Error(`${label}は0以上の整数で入力してください`);
    }

    return number;
  }

  async function handleSave() {
    setError("");
    setFormError("");

    if (!title.trim()) {
      setFormError("オファータイトルを入力してください");
      return;
    }

    if (!isRental && targetLevels.length === 0) {
      setFormError("募集対象ランクを1つ以上選択してください");
      return;
    }

    if (!performanceDate) {
      setFormError("開催日を入力してください");
      return;
    }

    if (!applicationDeadline) {
      setFormError("募集期限を入力してください");
      return;
    }

    if (performanceDate <= getJapanToday()) {
      setFormError("開催日は明日以降の日付を指定してください");
      return;
    }

    if (applicationDeadline < getJapanToday()) {
      setFormError("募集期限は今日以降の日付を指定してください");
      return;
    }

    if (isSession ? applicationDeadline > performanceDate : applicationDeadline >= performanceDate) {
      setFormError(isSession ? "セッションの募集期限は開催日当日までに設定してください" : "募集期限は開催日の前日までに設定してください");
      return;
    }

    if (isParticipationType) {
      const maxGroups = Number(maxParticipants);
      const minGroups = Number(minParticipants);
      if (
        !Number.isInteger(maxGroups) || maxGroups < 1 ||
        !Number.isInteger(minGroups) || minGroups < 1 ||
        minGroups > maxGroups
      ) {
        setFormError("最低開催組数と最大募集組数を確認してください");
        return;
      }
    }

    if (!startTime || !endTime) {
      setFormError("開始時間と終了時間を入力してください");
      return;
    }

    if (!isRental && !isSession && reward.trim() !== "") {
      const rewardNumber = Number(reward);

      if (!Number.isInteger(rewardNumber) || rewardNumber < 0) {
        setFormError("謝礼は0以上の整数で入力してください");
        return;
      }
    }

    let participationFeeNumber: number | null = null;
    let rentalFeeNumber: number | null = null;

    try {
      if (isParticipationType) {
        participationFeeNumber = validateOptionalFee(
          participationFee,
          "参加費"
        );
      }

      if (isRental) {
        rentalFeeNumber = validateOptionalFee(
          rentalFee,
          "レンタル利用料金"
        );
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "料金の入力を確認してください"
      );
      return;
    }

    const finalInstruments = Array.from(
      new Set([...instruments, ...parseCustomValues(otherInstrument)])
    );
    const finalGenres = Array.from(
      new Set([...genres, ...parseCustomValues(otherGenre)])
    );

    try {
      setSaving(true);

      await liff.init({
        liffId: process.env.NEXT_PUBLIC_LIFF_ID!,
      });

      if (!liff.isLoggedIn()) {
        liff.login();
        return;
      }

      const idToken = liff.getIDToken();

      if (!idToken) {
        throw new Error(
          "LINEの本人確認情報を取得できません。再ログインしてください。"
        );
      }

      const response = await fetch(
        `/api/performance-requests/${requestId}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            title: title.trim(),
            description: description.trim(),
            performance_date: performanceDate,
            application_deadline: applicationDeadline,
            start_time: startTime,
            end_time: endTime,
            area: area.trim(),
            venue_address: venueAddress.trim() || null,
            instruments: isRental ? [] : finalInstruments,
            genres: isRental ? [] : finalGenres,
            reward:
              isRental || isSession || reward.trim() === "" ? null : Number(reward),
            participation_fee: participationFeeNumber,
            rental_fee: rentalFeeNumber,
            max_participants: isParticipationType ? Number(maxParticipants) : isRental ? 1 : null,
            min_participants: isParticipationType ? Number(minParticipants) : null,
            target_levels: isRental ? ["beginner", "amateur", "pro"] : targetLevels,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "オファーの更新に失敗しました"
        );
      }

      setOperationResult({ kind: "success", title: "オファーを更新しました", message: "募集内容を保存しました。" });
    } catch (err) {
      console.error(err);
      const message = err instanceof Error ? err.message : "オファーの更新に失敗しました";
      setError(message);
      setOperationResult({ kind: "error", title: "オファーを更新できませんでした", message });
    } finally {
      setSaving(false);
    }
  }

  const inputClass =
    "w-full border border-gray-200 rounded-xl px-4 py-3 bg-gray-50 outline-none focus:bg-white focus:ring-2 focus:ring-black focus:border-transparent";

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto px-4 py-6">
          <h1 className="text-2xl font-bold text-gray-900 mb-6">
            ✏️ オファーを編集
          </h1>
          <div className="bg-white border border-gray-200 rounded-2xl p-8 text-center">
            オファー情報を読み込んでいます…
          </div>
        </div>
      </main>
    );
  }

  if (!request || request.status !== "open") {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto px-4 py-6">
          <button
            type="button"
            onClick={() => router.push(`/facility/requests/${requestId}`)}
            className="text-sm text-gray-500 mb-5"
          >
            ← オファー詳細に戻る
          </button>
          <div className="bg-white border border-gray-200 rounded-2xl p-6">
            <h1 className="text-xl font-bold text-gray-900">
              オファーを編集できません
            </h1>
            <p className="text-sm text-red-600 mt-3">
              {error || "オファーが見つかりませんでした"}
            </p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 py-6">
        <header className="pb-6">
          <button
            type="button"
            onClick={() =>
              router.push(`/facility/requests/${requestId}`)
            }
            className="text-sm text-gray-500 mb-4"
          >
            ← オファー詳細に戻る
          </button>

          <p className="text-sm font-medium text-gray-500">
            オファー管理
          </p>
          <h1 className="text-2xl font-bold text-gray-900 mt-1">
            ✏️ オファーを編集
          </h1>
          <p className="text-sm text-gray-500 mt-2">
            オファーの内容・料金・募集期限を変更できます
          </p>
        </header>

        {error && (
          <div className="mb-4 bg-red-50 border border-red-100 rounded-2xl p-4">
            <p className="text-sm font-bold text-red-700">
              入力内容を確認してください
            </p>
            <p className="text-sm text-red-600 mt-1 leading-relaxed">
              {error}
            </p>
          </div>
        )}

        <div className="space-y-4">
          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold text-gray-900">
              基本情報
            </h2>
            <p className="text-xs text-gray-400 mt-1 mb-5">
              オファーの基本的な情報を入力してください。
            </p>
            
            {isParticipationType && (
              <div className="mb-5 rounded-xl border border-blue-100 bg-blue-50 p-4">
                <label className="block text-sm font-bold text-gray-800">
                  最大募集組数（必須）
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={maxParticipants}
                  onChange={(e) => setMaxParticipants(e.target.value)}
                  className={inputClass + " mt-2"}
                  required
                />
                <p className="mt-1 text-xs text-gray-600">
                  個人応募・バンド応募ともに、成立したマッチング1件を1組として数えます。
                </p>
                <label className="mt-4 block text-sm font-bold text-gray-800">
                  最低開催組数（必須）
                </label>
                <input
                  type="number"
                  min="1"
                  max={maxParticipants || undefined}
                  step="1"
                  value={minParticipants}
                  onChange={(e) => setMinParticipants(e.target.value)}
                  className={inputClass + " mt-2"}
                  required
                />
                <p className="mt-1 text-xs text-gray-600">
                  募集期限終了時に不足している場合、開催中止となり成立済みマッチングもキャンセルされます。
                </p>
              </div>
            )}

            <div>
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                オファータイトル（必須）
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例：施設でのピアノ演奏"
                className={inputClass}
              />
            </div>

            <div className="mt-5">
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                開催日・利用日（必須）
              </label>
              <input
                type="date"
                value={performanceDate}
                min={getJapanToday()}
                onChange={(e) => setPerformanceDate(e.target.value)}
                className={inputClass}
              />
            </div>

            <div className="mt-5 rounded-xl bg-amber-50 border border-amber-200 p-4">
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                ⏳ 募集期限（必須）
              </label>
              <input
                type="date"
                value={applicationDeadline}
                min={getJapanToday()}
                max={
                  performanceDate
                    ? (() => {
                        const d = new Date(
                          `${performanceDate}T00:00:00Z`
                        );
                        isSession ? d : d.setUTCDate(d.getUTCDate() - 1);
                        return d.toISOString().slice(0, 10);
                      })()
                    : undefined
                }
                onChange={(e) =>
                  setApplicationDeadline(e.target.value)
                }
                className={inputClass}
              />
              <p className="text-xs text-gray-600 mt-2">
                現在の募集期限：
                {formatDate(request.application_deadline) || "未設定"}
              </p>
              <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                今日以降、{isSession ? "開催日当日まで" : "開催日の前日まで"}を指定してください。
                募集期限を過ぎると演奏者は応募できなくなります。
              </p>
            </div>

            <div className="mt-5">
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                開始時間・終了時間（必須）
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="flex-1 min-w-0 border border-gray-200 rounded-xl px-3 py-3 bg-gray-50"
                />
                <span className="text-gray-400">〜</span>
                <input
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="flex-1 min-w-0 border border-gray-200 rounded-xl px-3 py-3 bg-gray-50"
                />
              </div>
            </div>

            <div className="mt-5">
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                エリア
              </label>
              <input
                type="text"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                placeholder="例：名古屋市"
                className={inputClass}
              />
            </div>

            <div className="mt-5">
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                開催場所の住所（任意）
              </label>
              <p className="text-xs text-amber-700 leading-relaxed mb-3">
  入力した住所は、募集中の案件を閲覧できる有効な演奏者全員に公開されます。施設登録住所は自動では公開されません。「施設登録住所を開催場所に使用」を押すと、その住所も公開対象になります。公開して問題のない住所だけを入力してください。
              </p>
              {registeredFacilityAddress && (
                <button
                  type="button"
                  onClick={() => setVenueAddress(registeredFacilityAddress)}
                  className="mb-3 rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-700"
                >
                  施設登録住所を開催場所に使用
                </button>
              )}
              <textarea
                value={venueAddress}
                onChange={(e) => setVenueAddress(e.target.value)}
                maxLength={500}
                rows={3}
                placeholder="公開する開催場所の住所を入力してください"
                className={`${inputClass} resize-y`}
              />
              <p className="text-xs text-gray-400 mt-1 text-right">
                {venueAddress.length}/500文字
              </p>
            </div>
          </section>

          {!isRental && (
          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <div className="mb-5">
              <h2 className="font-bold text-gray-900">希望する演奏</h2>
              <p className="text-xs text-gray-400 mt-1">
                希望する楽器や音楽ジャンルを選択してください。複数選べます。
              </p>
            </div>

            <div>
              <h3 className="font-bold text-sm text-gray-800 mb-3">
                希望する楽器
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {instrumentOptions.map((item) => (
                  <label
                    key={item}
                    className={`${checkboxClass} ${
                      instruments.includes(item)
                        ? "border-black bg-gray-100"
                        : "border-gray-200"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={instruments.includes(item)}
                      onChange={() => toggleChoice(item, instruments, setInstruments)}
                    />
                    <span>{item}</span>
                  </label>
                ))}
              </div>

              <label className="block text-sm font-bold text-gray-800 mt-4 mb-2">
                その他の楽器（任意）
              </label>
              <input
                type="text"
                value={otherInstrument}
                onChange={(e) => setOtherInstrument(e.target.value)}
                placeholder="例：二胡、バンドネオン"
                className={inputClass}
              />
              <p className="text-xs text-gray-400 mt-2">
                複数ある場合は「,」または「、」で区切れます。
              </p>
            </div>

            <div className="mt-6 border-t border-gray-100 pt-5">
              <h3 className="font-bold text-sm text-gray-800 mb-3">
                希望する音楽ジャンル
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {genreOptions.map((item) => (
                  <label
                    key={item}
                    className={`${checkboxClass} ${
                      genres.includes(item)
                        ? "border-black bg-gray-100"
                        : "border-gray-200"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={genres.includes(item)}
                      onChange={() => toggleChoice(item, genres, setGenres)}
                    />
                    <span>{item}</span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-gray-500 mt-3">
                ダンスやジャグリング、マジックなど音楽と協調するパフォーマンスも大歓迎♫
              </p>

              <label className="block text-sm font-bold text-gray-800 mt-4 mb-2">
                その他のジャンル（任意）
              </label>
              <input
                type="text"
                value={otherGenre}
                onChange={(e) => setOtherGenre(e.target.value)}
                placeholder="例：ボサノバ、タンゴ"
                className={inputClass}
              />
              <p className="text-xs text-gray-400 mt-2">
                複数ある場合は「,」または「、」で区切れます。
              </p>
            </div>
          </section>
          )}

          {!isRental && (
          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <div className="mb-5">
              <h2 className="font-bold text-gray-900">募集対象ランク</h2>
              <p className="text-xs text-gray-400 mt-1">
                応募できる演奏者のランクを選択してください。複数選べます。
              </p>
            </div>

            <div className="space-y-2">
              {statusLevelOptions.map((item) => (
                <label
                  key={item.value}
                  className={`flex items-start gap-3 rounded-xl border p-4 cursor-pointer transition ${
                    targetLevels.includes(item.value)
                      ? "border-black bg-gray-100"
                      : "border-gray-200 bg-white"
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={
                      item.value === "beginner" &&
                      reward.trim() !== "" &&
                      Number(reward) > 0
                    }
                    checked={targetLevels.includes(item.value)}
                    onChange={() =>
                      toggleChoice(item.value, targetLevels, setTargetLevels)
                    }
                  />
                  <span>
                    <span className="block text-sm font-bold text-gray-900">
                      {item.label}
                    </span>
                    <span className="block text-xs text-gray-500 mt-1">
                      {item.description}
                    </span>
                  </span>
                </label>
              ))}
            </div>

            <p className="text-xs text-gray-500 mt-3">
              選択中：
              {statusLevelOptions
                .filter((item) => targetLevels.includes(item.value))
                .map((item) => item.label)
                .join("・") || "未選択"}
            </p>
          </section>
          )}

          {!isRental && !isSession && (
            <section className="bg-white border border-gray-200 rounded-2xl p-5">
              <h2 className="font-bold text-gray-900 mb-5">
                演奏者への謝礼
              </h2>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={reward}
                  onChange={(e) => {
                    const value = e.target.value;
                    setReward(value);
                    if (value.trim() !== "" && Number(value) > 0) {
                      setTargetLevels((current) =>
                        current.filter((level) => level !== "beginner")
                      );
                    }
                  }}
                  placeholder="例：5000"
                  className={inputClass}
                />
                <span className="font-bold text-gray-600">円</span>
              </div>
              <p className="text-xs text-gray-400 mt-2">
                未入力の場合は「応相談」として保存されます。
              </p>
            </section>
          )}

          {isParticipationType && (
            <section className="bg-white border border-gray-200 rounded-2xl p-5">
              <h2 className="font-bold text-gray-900 mb-2">
                参加費
              </h2>
              <p className="text-xs text-gray-500 mb-4">
                参加者が支払う料金を設定できます。
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={participationFee}
                  onChange={(e) =>
                    setParticipationFee(e.target.value)
                  }
                  placeholder="例：1000"
                  className={inputClass}
                />
                <span className="font-bold text-gray-600">円</span>
              </div>
              <p className="text-xs text-gray-400 mt-2">
                未入力の場合は参加費未設定として保存されます。
              </p>
            </section>
          )}

          {isRental && (
            <section className="bg-white border border-gray-200 rounded-2xl p-5">
              <h2 className="font-bold text-gray-900 mb-2">
                レンタル利用料金
              </h2>
              <p className="text-xs text-gray-500 mb-4">
                施設を利用するための料金を設定できます。
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={rentalFee}
                  onChange={(e) => setRentalFee(e.target.value)}
                  placeholder="例：3000"
                  className={inputClass}
                />
                <span className="font-bold text-gray-600">円</span>
              </div>
              <p className="text-xs text-gray-400 mt-2">
                未入力の場合はレンタル利用料金未設定として保存されます。
              </p>
            </section>
          )}

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold text-gray-900 mb-2">
              オファー内容
            </h2>
            <p className="text-xs text-gray-400 mt-1 mb-5">
              オファーの詳細やイベント、施設利用について記入してください。
            </p>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={6}
              placeholder="オファーの詳細を入力してください"
              className={`${inputClass} resize-none`}
            />
          </section>
        </div>

        <div className="mt-5 pb-6">
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() =>
                router.push(`/facility/requests/${requestId}`)
              }
              disabled={saving}
              className="rounded-2xl border border-gray-200 bg-white px-4 py-3.5 font-bold text-gray-700 disabled:opacity-50"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="rounded-2xl bg-black px-4 py-3.5 font-bold text-white disabled:bg-gray-300"
            >
              {saving ? "保存中..." : "変更を保存"}
            </button>
          </div>
          <p className="text-center text-xs text-gray-400 mt-3">
            変更内容を確認してから保存してください。
          </p>
        </div>

        <MediaAssetManager scopeType="performance_request" scopeId={requestId} title="募集画像" />

        <p className="text-center text-xs text-gray-400 pb-4">
          演奏者と施設をつなぐ、演奏マッチング
        </p>
      </div>
    <FloatingFormError message={formError} onDismiss={() => setFormError("")} />
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const succeeded = operationResult?.kind === "success"; setOperationResult(null); if (succeeded) router.push(`/facility/requests/${requestId}`); }} />
    </main>
  );
}