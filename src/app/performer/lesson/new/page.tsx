"use client";

import FloatingFormError from "@/components/FloatingFormError";
import OperationResultModal from "@/components/OperationResultModal";


import { instrumentOptions, genreOptions } from "@/lib/music-options";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { initializeLiff } from "@/lib/liff-client";
import liff from "@line/liff";
import MediaAssetManager from "@/components/MediaAssetManager";
import { compressMediaImage } from "@/lib/media-image";
import { LESSON_FEATURE_ENABLED } from "@/lib/feature-flags";
import LessonFeatureNotice from "@/components/LessonFeatureNotice";



const targetLevelOptions = ["初心者", "アマ", "プロ"];

const prefectures = [
  "北海道",
  "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
  "岐阜県", "静岡県", "愛知県", "三重県",
  "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
  "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県",
  "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県",
  "沖縄県",
];

const inputClass =
  "w-full border border-gray-200 rounded-xl px-4 py-3 bg-gray-50 text-gray-900 outline-none focus:bg-white focus:ring-2 focus:ring-black focus:border-transparent";

const checkboxClass =
  "flex items-center gap-2 rounded-xl border p-3 text-sm cursor-pointer";

function parseCustomValues(value: string) {
  return value
    .split(/[,、]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export default function NewLessonOfferPage() {
  const router = useRouter();
  const [createdOfferId, setCreatedOfferId] = useState("");
  const [selectedImages, setSelectedImages] = useState<File[]>([]);
  const [previousMedia, setPreviousMedia] = useState<{ id: string; slotIndex: number; url: string; width: number; height: number }[]>([]);
  const [selectedPreviousIds, setSelectedPreviousIds] = useState<string[]>([]);
  const [imageUploadError, setImageUploadError] = useState("");
  const [lineUserId, setLineUserId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  const [prefecture, setPrefecture] = useState("愛知県");
  const [municipality, setMunicipality] = useState("");
  const [address, setAddress] = useState("");
  const [instruments, setInstruments] = useState<string[]>([]);
  const [otherInstrument, setOtherInstrument] = useState("");
  const [genres, setGenres] = useState<string[]>([]);
  const [otherGenre, setOtherGenre] = useState("");

  const [targetLevels, setTargetLevels] = useState<string[]>([
    "初心者",
    "アマ",
    "プロ",
  ]);

  const [lessonDate, setLessonDate] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");

  const [lessonFee, setLessonFee] = useState("0");
  const [capacity, setCapacity] = useState("5");
  const [loading, setLoading] = useState(false);

  // 定員分の必要コイン見積もり（残高は仮押さえしない）
  const feeNumber = Number(lessonFee);
  const capacityNumber = Number(capacity);

  const validFee =
    lessonFee.trim() !== "" &&
    Number.isSafeInteger(feeNumber) &&
    feeNumber >= 0;

  const validCapacity =
    capacity.trim() !== "" &&
    Number.isInteger(capacityNumber) &&
    capacityNumber >= 1 &&
    capacityNumber <= 100;

  const [coinRates, setCoinRates] = useState({
    free_lesson_match_fee_coins: 5,
    lesson_match_fee_percent: 10,
    coin_purchase_yen_per_coin: 10,
  });

  const coinsPerPerson =
    validFee
      ? feeNumber === 0
        ? coinRates.free_lesson_match_fee_coins
        : Math.ceil(
            Math.ceil((feeNumber * coinRates.lesson_match_fee_percent) / 100) / coinRates.coin_purchase_yen_per_coin
          )
      : 0;

  const estimatedRequiredCoins =
    validFee && validCapacity
      ? coinsPerPerson * capacityNumber
      : null;

  const [formError, setFormError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const [redirectAfterResult, setRedirectAfterResult] = useState(false);


  useEffect(() => {
    async function initLiff() {
      try {
        await initializeLiff();

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const profile = await liff.getProfile();
        setLineUserId(profile.userId);
        const idToken = liff.getIDToken();
        if (idToken) {
          const mediaResponse = await fetch("/api/media-assets?scopeType=lesson_offer&previous=true", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" });
          const mediaData = await mediaResponse.json();
          if (mediaResponse.ok) {
            setPreviousMedia(mediaData.previousMedia ?? []);
            setSelectedPreviousIds((mediaData.previousMedia ?? []).map((item: { id: string }) => item.id));
          }
        }
      } catch (error) {
        console.error("レッスン登録LIFFエラー:", error);
        alert("LINE情報の取得に失敗しました。画面を開き直してください。");
      }
    }

    initLiff();
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadCoinRates() {
      try {
        const response = await fetch("/api/coin-rates", {
          cache: "no-store",
        });

        if (!response.ok) {
          throw new Error("料金設定の取得に失敗しました");
        }

        const data = (await response.json()) as {
          free_lesson_match_fee_coins?: number;
          lesson_match_fee_percent?: number;
          coin_purchase_yen_per_coin?: number;
        };

        const freeLessonFee = Number(data.free_lesson_match_fee_coins);
        const lessonMatchFeePercent = Number(data.lesson_match_fee_percent);
        const yenPerCoin = Number(data.coin_purchase_yen_per_coin);

        if (
          !Number.isSafeInteger(freeLessonFee) ||
          freeLessonFee < 0 ||
          !Number.isFinite(lessonMatchFeePercent) ||
          lessonMatchFeePercent < 0 ||
          lessonMatchFeePercent > 100 ||
          !Number.isSafeInteger(yenPerCoin) ||
          yenPerCoin <= 0
        ) {
          throw new Error("料金設定の値が不正です");
        }

        if (!cancelled) {
          setCoinRates({
            free_lesson_match_fee_coins: freeLessonFee,
            lesson_match_fee_percent: lessonMatchFeePercent,
            coin_purchase_yen_per_coin: yenPerCoin,
          });
        }
      } catch (error) {
        console.error("料金設定の読み込みに失敗しました:", error);
      }
    }

    void loadCoinRates();

    return () => {
      cancelled = true;
    };
  }, []);

  const toggleChoice = (
    value: string,
    selected: string[],
    setter: (values: string[]) => void
  ) => {
    setter(
      selected.includes(value)
        ? selected.filter((item) => item !== value)
        : [...selected, value]
    );
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError("");

    if (!title.trim()) {
      setFormError("レッスンタイトルを入力してください");
      return;
    }

    if (targetLevels.length === 0) {
      setFormError("対象ランクを1つ以上選択してください");
      return;
    }

    if (
      (lessonDate || startTime || endTime) &&
      (!lessonDate || !startTime || !endTime)
    ) {
      setFormError(
        "日時を設定する場合は、日付・開始時間・終了時間をすべて入力してください"
      );
      return;
    }

    if (startTime && endTime && startTime >= endTime) {
      setFormError("終了時間は開始時間より後にしてください");
      return;
    }

    if (!validFee) {
      setFormError("レッスン料は0円以上の整数で入力してください");
      return;
    }

    if (!validCapacity) {
      setFormError("定員は1〜100人で入力してください");
      return;
    }

    const idToken = liff.getIDToken();

    if (!idToken) {
      alert(
        "LINEの本人確認情報を取得できません。再ログインしてください。"
      );
      return;
    }

    const area = municipality.trim()
      ? `${prefecture}${municipality.trim()}`
      : "";

    const finalInstruments = Array.from(
      new Set([...instruments, ...parseCustomValues(otherInstrument)])
    );

    const finalGenres = Array.from(
      new Set([...genres, ...parseCustomValues(otherGenre)])
    );

    try {
      setLoading(true);

      const response = await fetch("/api/lesson-offers", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          instruments: finalInstruments,
          genres: finalGenres,
          targetLevels,
          area,
          address: address.trim(),
          lessonDate: lessonDate || null,          startTime: startTime || null,
          endTime: endTime || null,
          lessonFee: feeNumber,
          capacity: capacityNumber,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        let message = data.error || "レッスン募集の登録に失敗しました";

        if (
          Number.isFinite(Number(data.required_coins)) &&
          Number.isFinite(Number(data.available_coins))
        ) {
          message +=
            `\n\n必要なコイン：${Number(data.required_coins).toLocaleString()}コイン` +
            `\n利用可能なコイン：${Number(data.available_coins).toLocaleString()}コイン`;

          if (Number(data.required_coins) > Number(data.available_coins)) {
            message +=
              "\n\nコインが不足しています。定員を減らすか、コインを追加してから再度お試しください。";
          }
        }

        setFormError(message);
        return;
      }

      if (data.offer?.id) {
        try {
          for (let index = 0; index < selectedPreviousIds.length; index++) {
            const imageForm = new FormData();
            imageForm.set("scopeType", "lesson_offer");
            imageForm.set("scopeId", data.offer.id);
            imageForm.set("slotIndex", String(index));
            imageForm.set("sourceAssetId", selectedPreviousIds[index]);
            const imageResponse = await fetch("/api/media-assets", { method: "POST", headers: { Authorization: `Bearer ${idToken}` }, body: imageForm });
            const imageData = await imageResponse.json();
            if (!imageResponse.ok) throw new Error(imageData.error || "前回の画像を引き継げませんでした");
          }
          for (let index = 0; index < selectedImages.length; index++) {
            const slotIndex = selectedPreviousIds.length + index;
            const compressed = await compressMediaImage(selectedImages[index]);
            const imageForm = new FormData();
            imageForm.set("scopeType", "lesson_offer");
            imageForm.set("scopeId", data.offer.id);
            imageForm.set("slotIndex", String(slotIndex));
            imageForm.set("file", compressed);
            const imageResponse = await fetch("/api/media-assets", { method: "POST", headers: { Authorization: `Bearer ${idToken}` }, body: imageForm });
            const imageData = await imageResponse.json();
            if (!imageResponse.ok) throw new Error(imageData.error || "画像を保存できませんでした");
          }
        } catch (imageError) {
          setCreatedOfferId(data.offer.id);
          const detail = imageError instanceof Error ? imageError.message : "画像を保存できませんでした";
          setImageUploadError(detail);
          setOperationResult({
            kind: "success",
            title: "募集は登録されましたが、画像を保存できませんでした",
            message: "レッスン募集の登録は完了しています。画像の保存だけに失敗しました。募集画面の画像管理から追加・変更できます。詳細：" + detail,
          });
          return;
        }
        setCreatedOfferId(data.offer.id);
        setOperationResult({
          kind: "success",
          title: "レッスン募集を登録しました",
          message: "募集内容と選択した画像を保存しました。募集一覧から確認できます。",
        });
        return;
      }

      const requiredCoins = Number(data.required_coins);

      setRedirectAfterResult(true);
      setOperationResult({ kind: "success", title: "レッスン募集を登録しました", message: Number.isFinite(requiredCoins) ? `定員分の必要コイン目安は${requiredCoins.toLocaleString()}コインです。\nコインはマッチング成立時に徴収されます。` : "募集内容を保存しました。" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "レッスン募集の登録に失敗しました。もう一度お試しください。";
      setImageUploadError(message);
      console.error("レッスン募集登録エラー:", error);
      setOperationResult({ kind: "error", title: "レッスン募集の登録に失敗しました", message });
    } finally {
      setLoading(false);
    }
  };

  if (!LESSON_FEATURE_ENABLED) return <LessonFeatureNotice />;

  if (createdOfferId) {
    return <main className="min-h-screen bg-gray-50"><div className="mx-auto max-w-md space-y-4 px-4 py-8">
      <h1 className="text-xl font-bold">レッスン募集を登録しました</h1>
      <p className="text-sm text-gray-600">募集内容は登録済みです。画像の追加・変更もできます。</p>{imageUploadError && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">募集の登録は完了していますが、画像の保存に失敗しました。画像管理から追加してください。詳細：{imageUploadError}</p>}
      <MediaAssetManager scopeType="lesson_offer" scopeId={createdOfferId} title="レッスン募集画像" />
      <button type="button" onClick={() => { router.push("/performer/lesson"); }} className="w-full rounded-xl bg-black py-3 font-bold text-white">完了</button>
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </div></main>;
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 py-6">
        <header className="pb-6">
          <button
            type="button"
            onClick={() => {
              router.push("/performer/lesson");
            }}
            className="text-sm text-gray-500 mb-4"
          >
            ← レッスン募集一覧に戻る
          </button>

          <p className="text-sm font-medium text-gray-500">レッスン管理</p>

          <h1 className="text-2xl font-bold text-gray-900 mt-1">
            🎹 レッスンを募集
          </h1>

          <p className="text-sm text-gray-500 mt-2 leading-relaxed">
            得意な楽器や音楽の知識を活かして、レッスンの受講者を募集できます
          </p>
        </header>

        <form onSubmit={handleSubmit} className="space-y-4">
          <section className="bg-white border border-gray-200 rounded-2xl p-5 space-y-5">
            <div>
              <h2 className="font-bold text-gray-900 mb-2">募集内容</h2>
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                レッスンタイトル <span className="text-red-500">＊必須</span>
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例：ビギナー向けピアノレッスン"
                maxLength={120}
                className={inputClass}
                required
              />
            </div>

            <div>
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                レッスン内容・説明
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="対象レベル、教えられる内容、レッスン方法など"
                rows={5}
                className={`${inputClass} resize-none`}
              />
            </div>

            <div>
              <h3 className="font-bold text-sm text-gray-800 mb-2">
                対象ランク <span className="text-red-500">＊必須</span>
              </h3>
              <p className="text-xs text-gray-500 mb-3">
                このレッスンを受講できる演奏者のランクを選択してください。複数選択できます
              </p>

              <div className="grid grid-cols-3 gap-2">
                {targetLevelOptions.map((item) => (
                  <label
                    key={item}
                    className={`${checkboxClass} justify-center ${
                      targetLevels.includes(item)
                        ? "border-black bg-gray-100 font-bold"
                        : "border-gray-200"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={targetLevels.includes(item)}
                      onChange={() =>
                        toggleChoice(item, targetLevels, setTargetLevels)
                      }
                    />
                    <span>{item === "初心者" ? "ビギナー" : item}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                開催エリア
              </label>
              <select
                value={prefecture}
                onChange={(e) => setPrefecture(e.target.value)}
                className={inputClass}
              >
                {prefectures.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={municipality}
                onChange={(e) => setMunicipality(e.target.value)}
                placeholder="例：名古屋市千種区、豊田市"
                className={`${inputClass} mt-3`}
              />
              <label className="font-bold text-sm text-gray-800 mt-4 mb-2 block">
                詳しい開催住所（任意）
              </label>
              <p className="text-xs text-amber-700 leading-relaxed mb-2">
                入力した住所は、アプリ内のログイン済み利用者に公開されます。公開してよい住所だけを入力してください
              </p>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                maxLength={500}
                placeholder="例：○○市○○町1-2-3、○○音楽教室"
                className={inputClass}
              />
              <p className="text-xs text-gray-400 mt-2">
                オンラインレッスンの場合は、エリアを空欄にしても登録できます
              </p>
            </div>
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold text-gray-900 mb-2">レッスン日時</h2>
            <p className="text-xs text-gray-500 mb-4">
              日時が決まっている場合は入力してください。未定の場合は空欄で登録できます
            </p>

            <label className="font-bold text-sm text-gray-800 mb-2 block">
              日付
            </label>
            <input
              type="date"
              value={lessonDate}
              onChange={(e) => setLessonDate(e.target.value)}
              className={inputClass}
            />

            <div className="mt-4">
              <label className="font-bold text-sm text-gray-800 mb-2 block">
                開始・終了時間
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
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold text-gray-900 mb-4">教えられる楽器</h2>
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
                    onChange={() =>
                      toggleChoice(item, instruments, setInstruments)
                    }
                  />
                  <span>{item}</span>
                </label>
              ))}
            </div>

            <label className="block text-sm font-bold text-gray-800 mt-4 mb-2">
              その他の楽器
            </label>
            <input
              type="text"
              value={otherInstrument}
              onChange={(e) => setOtherInstrument(e.target.value)}
              placeholder="例：二胡、バンドネオン"
              className={inputClass}
            />
            <p className="text-xs text-gray-400 mt-2">
              複数ある場合は「,」または「、」で区切ってください
            </p>
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold text-gray-900 mb-4">音楽ジャンル</h2>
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
                    onChange={() =>
                      toggleChoice(item, genres, setGenres)
                    }
                  />
                  <span>{item}</span>
                </label>
              ))}
            </div>
            <p className="text-xs text-gray-500 mt-3">
              ダンスやジャグリング、マジックなど音楽と協調するパフォーマンスも大歓迎♫
            </p>

            <label className="block text-sm font-bold text-gray-800 mt-4 mb-2">
              その他のジャンル
            </label>
            <input
              type="text"
              value={otherGenre}
              onChange={(e) => setOtherGenre(e.target.value)}
              placeholder="例：ボサノバ、タンゴ"
              className={inputClass}
            />
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold text-gray-900 mb-2">レッスン料金</h2>
            <p className="text-xs text-gray-500 mb-4">
              1回分のレッスン料金です。無料の場合は0円にしてください
            </p>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min="0"
                step="1"
                value={lessonFee}
                onChange={(e) => setLessonFee(e.target.value)}
                className={inputClass}
                required
              />
              <span className="font-bold text-gray-600">円</span>
            </div>
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold text-gray-900 mb-2">募集定員</h2>
            <p className="text-xs text-gray-500 mb-4">
              この募集で受け入れる受講者の最大人数です。
            </p>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min="1"
                max="100"
                step="1"
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
                className={inputClass}
                required
              />
              <span className="font-bold text-gray-600">人</span>
            </div>
          </section>

          <section className="bg-blue-50 border border-blue-100 rounded-2xl p-5">
            <h2 className="font-bold text-gray-900 mb-2">
              定員分の必要コイン目安
            </h2>

            {estimatedRequiredCoins === null ? (
              null
            ) : (
              <>
                <p className="text-3xl font-bold text-gray-900">
                  {estimatedRequiredCoins.toLocaleString()}
                  <span className="text-base ml-1">コイン</span>
                </p>
                <p className="text-sm text-gray-600 mt-2">
                  1人あたり {coinsPerPerson.toLocaleString()} コイン × 定員{" "}
                  {capacityNumber} 人
                </p>
                <p className="text-xs text-gray-500 mt-3 leading-relaxed">
                  {feeNumber === 0
                    ? `無料レッスンは、成立1人あたり${coinRates.free_lesson_match_fee_coins}コインです。`
                    : `有料レッスンは、講師手数料${coinRates.lesson_match_fee_percent}%を円単位で切り上げ、1コイン${coinRates.coin_purchase_yen_per_coin}円で換算した額（コイン端数も切り上げ）が成立1人あたりの手数料です。`}
                  これは定員分の必要コインの目安です。募集登録時にコインは差し引かれず、マッチング成立時に1人分ずつ徴収されます。
                </p>
              </>
            )}
          </section>

          <section className="rounded-2xl border border-gray-200 bg-white p-5 space-y-2">
            <h2 className="font-bold text-gray-900">募集画像</h2>
            <p className="text-xs text-gray-500">前回の画像は初期選択されています。不要な画像はチェックを外せます。新しい画像も追加できます。</p>
            {previousMedia.map((item) => <label key={item.id} className="flex items-center gap-3 text-sm"><input type="checkbox" checked={selectedPreviousIds.includes(item.id)} onChange={(e) => setSelectedPreviousIds((current) => e.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} /><img src={item.url} alt="前回の募集画像" className="h-14 w-14 rounded-lg object-cover" /><span>前回の画像</span></label>)}
            <input type="file" accept="image/*" multiple onChange={(e) => setSelectedImages(Array.from(e.target.files ?? []).slice(0, Math.max(0, 5 - selectedPreviousIds.length)))} className="block w-full text-sm" />
            {selectedImages.length > 0 && <p className="text-xs text-gray-600">{selectedImages.map((file) => file.name).join("、")}</p>}
          </section>
          <div className="pt-1 pb-6">
            <button
              type="submit"
              disabled={loading || !lineUserId}
              className="w-full bg-black text-white rounded-2xl p-4 font-bold shadow-sm active:scale-[0.99] transition disabled:bg-gray-300 disabled:text-gray-500"
            >
              {loading ? "登録中..." : "🎹 レッスン募集を登録する"}
            </button>
            <p className="text-center text-xs text-gray-400 mt-3 leading-relaxed">
              登録した募集はレッスン一覧から確認できます。
            </p>
          </div>
        </form>
      </div>
    <FloatingFormError message={formError} onDismiss={() => setFormError("")} />
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const shouldRedirect = redirectAfterResult; setOperationResult(null); setRedirectAfterResult(false); if (shouldRedirect) router.push("/performer/lesson"); }} />
    </main>
  );
}