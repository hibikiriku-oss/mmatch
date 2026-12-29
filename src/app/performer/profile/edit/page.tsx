
"use client";

import FloatingFormError from "@/components/FloatingFormError";
import WithdrawalPreflight from "@/components/WithdrawalPreflight";
import OperationResultModal from "@/components/OperationResultModal";

import { instrumentOptions, genreOptions } from "@/lib/music-options";
import ProfileVideoManager from "@/components/ProfileVideoManager";
import { requireLineIdToken } from "@/lib/require-line-id-token";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import MediaAssetManager from "@/components/MediaAssetManager";

type StatusLevel = "beginner" | "amateur" | "pro" | "";

type AreaInput = {
  prefecture: string;
  municipality: string;
};

type ReviewSummary = {
  average_rating: number;
  review_count: number;
};

const prefectures = [
  "北海道",
  "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
  "岐阜県", "静岡県", "愛知県", "三重県",
  "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
  "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県",
  "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県",
  "鹿児島県", "沖縄県",
];

const statusLevelOptions: {
  value: Exclude<StatusLevel, "">;
  label: string;
  shortLabel: string;
  description: string;
  colorClass: string;
  borderClass: string;
  textClass: string;
}[] = [
  {
    value: "beginner",
    label: "ビギナー",
    shortLabel: "BEGINNER",
    description: "やったことが無い、または経験の少ない方",
    colorClass: "bg-green-50",
    borderClass: "border-green-200",
    textClass: "text-green-700",
  },
  {
    value: "amateur",
    label: "アマチュア",
    shortLabel: "AMATEUR",
    description:
      "人前での演奏は度々こなしているが、有料チケットを購入してもらえるほどの腕前ではない",
    colorClass: "bg-blue-50",
    borderClass: "border-blue-200",
    textClass: "text-blue-700",
  },
  {
    value: "pro",
    label: "プロ",
    shortLabel: "PRO",
    description: "演奏料やレッスン代金を生活の糧にしている",
    colorClass: "bg-violet-200",
    borderClass: "border-violet-400",
    textClass: "text-violet-900",
  },
];

const inputClass =
  "w-full border border-gray-200 rounded-xl px-4 py-3 bg-gray-50 text-gray-900 outline-none focus:bg-white focus:ring-2 focus:ring-black";

const checkboxClass =
  "flex items-center gap-2 rounded-xl border p-3 text-sm cursor-pointer";

function splitValues(value: string): string[] {
  return value
    .split(/[,、，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function parseArea(value: string): AreaInput {
  const prefecture = prefectures.find((item) =>
    value.startsWith(item)
  );

  if (prefecture) {
    return {
      prefecture,
      municipality: value.slice(prefecture.length).trim(),
    };
  }

  return {
    prefecture: "愛知県",
    municipality: value.trim(),
  };
}

function splitKnownAndCustom(
  values: unknown,
  options: string[]
): { selected: string[]; custom: string } {
  const list = Array.isArray(values)
    ? values.filter((item): item is string => typeof item === "string")
    : [];

  return {
    selected: list.filter((item) => options.includes(item)),
    custom: list.filter((item) => !options.includes(item)).join(", "),
  };
}

export default function PerformerProfileEditPage() {
  const router = useRouter();

  const getReturnPath = () =>
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("returnTo") === "mypage"
      ? "/performer/mypage"
      : "/performer/home?menu=other";

  const getReturnQuery = () =>
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("returnTo") === "mypage"
      ? "?returnTo=mypage"
      : "";

  const getReturnLabel = () =>
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("returnTo") === "mypage"
      ? "マイページに戻る"
      : "その他の機能に戻る";

  const [isProxyMode, setIsProxyMode] = useState(false);

  const [performerId, setPerformerId] = useState("");
  const [name, setName] = useState("");
  const [areas, setAreas] = useState<AreaInput[]>([
    { prefecture: "愛知県", municipality: "" },
  ]);

  const [instruments, setInstruments] = useState<string[]>([]);
  const [otherInstrument, setOtherInstrument] = useState("");
  const [genres, setGenres] = useState<string[]>([]);
  const [otherGenre, setOtherGenre] = useState("");

  const [bio, setBio] = useState("");
  const [statusLevel, setStatusLevel] = useState<StatusLevel>("");
  const [reviewSummary, setReviewSummary] =
    useState<ReviewSummary | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [error, setError] = useState("");
  const [withdrawError, setWithdrawError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const [redirectAfterResult, setRedirectAfterResult] = useState<"return" | "home" | null>(null);

  const getAuthorizationHeaders = (): HeadersInit => {
    if (isProxyMode) {
      return {};
    }

    return {
      Authorization: `Bearer ${requireLineIdToken(liff.getIDToken())}`,
    };
  };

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

  const updateArea = (
    index: number,
    field: keyof AreaInput,
    value: string
  ) => {
    setAreas((current) =>
      current.map((area, i) =>
        i === index ? { ...area, [field]: value } : area
      )
    );
  };

  const loadProfile = async () => {
    const headers = getAuthorizationHeaders();

    const response = await fetch("/api/performers/profile", {
      headers,
      cache: "no-store",
    });

    const data = await response.json();

    if (!response.ok || !data.performer) {
      throw new Error(data.error || "プロフィールを取得できませんでした");
    }

    const performer = data.performer;
    setPerformerId(performer.id);

    setName(performer.name || "");

    const storedAreas =
      Array.isArray(performer.areas) && performer.areas.length > 0
        ? performer.areas
        : performer.area
          ? [performer.area]
          : [];

    setAreas(
      storedAreas.length > 0
        ? storedAreas.map((area: string) => parseArea(area))
        : [{ prefecture: "愛知県", municipality: "" }]
    );

    const instrumentData = splitKnownAndCustom(
      performer.instruments,
      instrumentOptions
    );
    setInstruments(instrumentData.selected);
    setOtherInstrument(instrumentData.custom);

    const genreData = splitKnownAndCustom(
      performer.genres,
      genreOptions
    );
    setGenres(genreData.selected);
    setOtherGenre(genreData.custom);

    setBio(performer.bio || "");

    setStatusLevel(
      ["beginner", "amateur", "pro"].includes(performer.status_level)
        ? performer.status_level
        : ""
    );

    try {
      const reviewResponse = await fetch(
        `/api/performers/${encodeURIComponent(performer.id)}/reviews`,
        {
          headers: getAuthorizationHeaders(),
          cache: "no-store",
        }
      );

      if (reviewResponse.ok) {
        const reviewData = await reviewResponse.json();
        setReviewSummary({
          average_rating: Number(reviewData.average_rating) || 0,
          review_count: Number(reviewData.review_count) || 0,
        });
      }
    } catch (reviewError) {
      console.error("評価概要取得エラー:", reviewError);
    }
  };

  const [formError, setFormError] = useState("");


  useEffect(() => {
    let cancelled = false;

    async function initialize() {
      try {
        // 先に代理操作セッションを確認する。
        // 代理操作中はLIFFを初期化せず、管理者のLINE情報も使用しない。
        const sessionResponse = await fetch(
          "/api/proxy-operation/session",
          { cache: "no-store" }
        );

        const sessionData = await sessionResponse.json();

        if (!sessionResponse.ok) {
          throw new Error(
            sessionData.error || "代理操作状態を確認できませんでした"
          );
        }

        if (sessionData.active === true) {
          if (sessionData.role !== "performer") {
            throw new Error("演奏者アカウントで操作してください");
          }

          if (cancelled) return;

          setIsProxyMode(true);

          // state更新を待たず、代理モード用のCookie認証で取得する。
          const response = await fetch("/api/performers/profile", {
            cache: "no-store",
          });

// プロフィール未登録なら初期値のまま編集画面を表示する。
// PATCHで初回プロフィールを作成できるため、404はエラーにしない。
if (response.status === 404) {
  return;
}

const data = await response.json();

if (!response.ok || !data.performer) {
  throw new Error(
    data.error || "演奏者プロフィールを取得できませんでした"
  );
}

          if (cancelled) return;

          const performer = data.performer;

          setName(performer.name || "");

          const storedAreas =
            Array.isArray(performer.areas) && performer.areas.length > 0
              ? performer.areas
              : performer.area
                ? [performer.area]
                : [];

          setAreas(
            storedAreas.length > 0
              ? storedAreas.map((area: string) => parseArea(area))
              : [{ prefecture: "愛知県", municipality: "" }]
          );

          const instrumentData = splitKnownAndCustom(
            performer.instruments,
            instrumentOptions
          );
          setInstruments(instrumentData.selected);
          setOtherInstrument(instrumentData.custom);

          const genreData = splitKnownAndCustom(
            performer.genres,
            genreOptions
          );
          setGenres(genreData.selected);
          setOtherGenre(genreData.custom);

          setBio(performer.bio || "");

          setStatusLevel(
            ["beginner", "amateur", "pro"].includes(performer.status_level)
              ? performer.status_level
              : ""
          );

          try {
            const reviewResponse = await fetch(
              `/api/performers/${encodeURIComponent(performer.id)}/reviews`,
              { cache: "no-store" }
            );

            if (reviewResponse.ok) {
              const reviewData = await reviewResponse.json();

              if (!cancelled) {
                setReviewSummary({
                  average_rating: Number(reviewData.average_rating) || 0,
                  review_count: Number(reviewData.review_count) || 0,
                });
              }
            }
          } catch (reviewError) {
            console.error("評価概要取得エラー:", reviewError);
          }

          return;
        }

        // 通常のLINE利用時は従来のLIFF認証を維持する。
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error("NEXT_PUBLIC_LIFF_IDが設定されていません");
        }

        await liff.init({
          liffId,
          withLoginOnExternalBrowser: true,
        });

        if (cancelled) return;

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        await liff.getProfile();

        if (cancelled) return;

        await loadProfile();
      } catch (err) {
        console.error("プロフィール初期化エラー:", err);

        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "プロフィールの取得に失敗しました"
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    initialize();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();

    const finalAreas = unique(
      areas
        .map((area) =>
          `${area.prefecture}${area.municipality.trim()}`
        )
        .filter((area) => {
          const municipality = area.replace(
            new RegExp(`^(${prefectures.join("|")})`),
            ""
          );
          return municipality.trim().length > 0;
        })
    );

    const finalInstruments = unique([
      ...instruments,
      ...splitValues(otherInstrument),
    ]);

    const finalGenres = unique([
      ...genres,
      ...splitValues(otherGenre),
    ]);

    if (
      !name.trim() ||
      finalAreas.length === 0 ||
      finalInstruments.length === 0 ||
      finalGenres.length === 0 ||
      !statusLevel
    ) {
      setFormError(
        "名前・活動エリア・楽器・音楽ジャンル・演奏レベルを入力してください"
      );
      return;
    }

    try {
      setSaving(true);
      setError("");
      setFormError("");

      const response = await fetch("/api/performers/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...getAuthorizationHeaders(),
        },
        body: JSON.stringify({
          name: name.trim(),
          area: finalAreas[0],
          areas: finalAreas,
          instruments: finalInstruments,
          genres: finalGenres,
          bio,
          statusLevel,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "プロフィールの更新に失敗しました");
      }

      setRedirectAfterResult("return");
      setOperationResult({ kind: "success", title: "プロフィールを更新しました", message: "変更内容を保存しました。" });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "プロフィールの更新に失敗しました";
      setError(message);
      setOperationResult({ kind: "error", title: "プロフィールを更新できませんでした", message });
    } finally {
      setSaving(false);
    }
  };

  const handleWithdraw = async () => {
    // 代理操作では退会処理を絶対に実行しない。
    if (isProxyMode || saving || withdrawing) return;

    const confirmed = window.confirm(
      "本当に退会しますか？\n\n" +
      "・演奏者プロフィールは利用できなくなります。\n" +
      "・応募、マッチング、直接依頼、レッスン、ライブ募集などの未処理事項は、退会前にご自身で取り下げ・キャンセルしてください。\n" +
      "・未処理事項が残っている場合、退会は完了しません。退会処理による自動キャンセルや返金は行いません。\n" +
      "・完了済みの履歴やコイン取引記録は保持されます。\n" +
      "・退会後は同じLINEアカウントで再登録できます。\n\n" +
      "この操作を続けますか？"
    );

    if (!confirmed) return;

    try {
      setWithdrawing(true);
      setWithdrawError("");

      const idToken = requireLineIdToken(liff.getIDToken());

      const response = await fetch("/api/account/withdraw", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
        cache: "no-store",
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(
          data.error ||
          data.message ||
          "退会処理に失敗しました。時間をおいて再度お試しください。"
        );
      }

      setRedirectAfterResult("home");
      setOperationResult({ kind: "success", title: "退会手続きが完了しました", message: "ご利用ありがとうございました。" });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "退会処理に失敗しました";

      setWithdrawError(message);
      setOperationResult({ kind: "error", title: "退会処理に失敗しました", message });
      setWithdrawing(false);
    }
  };

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50 p-8 text-center">
        プロフィールを読み込んでいます…
      </main>
    );
  }

  if (error && !name) {
    return (
      <main className="min-h-screen bg-gray-50 p-6">
        <button onClick={() => router.push(getReturnPath())}>
          ← {getReturnLabel()}
        </button>
        <p className="mt-6 text-red-600">{error}</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 py-6 pb-10">
        {isProxyMode && (
          <div className="mb-5 rounded-xl border border-amber-300 bg-amber-50 p-3">
            <p className="text-sm font-bold text-amber-900">
              管理者代理操作中
            </p>
            <p className="text-xs text-amber-800 mt-1">
              この操作は対象の演奏者アカウントに反映されます
            </p>
          </div>
        )}

        <button
          type="button"
          onClick={() => router.push(getReturnPath())}
          className="text-sm text-gray-500"
          disabled={withdrawing}
        >
          ← {getReturnLabel()}
        </button>

        <header className="mt-6 mb-6">

          <h1 className="text-2xl font-bold mt-1">プロフィール編集</h1>
          <p className="text-sm text-gray-500 mt-2">
            施設に表示するプロフィールを編集できます
          </p>
        </header>

        <form onSubmit={handleSubmit} className="space-y-5">
          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <label className="font-bold text-sm block mb-2">
              名前 <span className="text-red-500">＊必須</span>
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例：山田太郎"
              className={inputClass}
              required
              disabled={saving || withdrawing}
            />
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold mb-2">
              活動エリア <span className="text-red-500">＊必須</span>
            </h2>
            <p className="text-xs text-gray-500 mb-4">
              都道府県を選び、市区町村を入力してください。複数登録できます
            </p>

            <div className="space-y-4">
              {areas.map((area, index) => (
                <div
                  key={index}
                  className="rounded-xl border border-gray-200 p-3"
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-bold">
                      活動エリア {index + 1}
                    </span>
                    {areas.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setAreas((current) =>
                            current.filter((_, i) => i !== index)
                          )
                        }
                        className="text-xs text-red-600"
                        disabled={saving || withdrawing}
                      >
                        削除
                      </button>
                    )}
                  </div>

                  <select
                    value={area.prefecture}
                    onChange={(e) =>
                      updateArea(index, "prefecture", e.target.value)
                    }
                    className={inputClass}
                    disabled={saving || withdrawing}
                  >
                    {prefectures.map((prefecture) => (
                      <option key={prefecture} value={prefecture}>
                        {prefecture}
                      </option>
                    ))}
                  </select>

                  <input
                    value={area.municipality}
                    onChange={(e) =>
                      updateArea(index, "municipality", e.target.value)
                    }
                    placeholder="例：名古屋市千種区、豊田市"
                    className={`${inputClass} mt-3`}
                    disabled={saving || withdrawing}
                  />

                  {area.municipality.trim() && (
                    <p className="text-xs text-gray-500 mt-2">
                      登録地域：{area.prefecture}{area.municipality.trim()}
                    </p>
                  )}
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() =>
                setAreas((current) => [
                  ...current,
                  { prefecture: "愛知県", municipality: "" },
                ])
              }
              className="w-full mt-3 rounded-xl border border-dashed border-gray-400 p-3 text-sm font-bold"
              disabled={saving || withdrawing}
            >
              ＋ 活動エリアを追加
            </button>
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold mb-3">
              楽器 <span className="text-red-500">＊必須</span>
            </h2>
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
                    disabled={saving || withdrawing}
                  />
                  <span>{item}</span>
                </label>
              ))}
            </div>

            <label className="block text-sm font-bold mt-4 mb-2">
              その他の楽器
            </label>
            <input
              value={otherInstrument}
              onChange={(e) => setOtherInstrument(e.target.value)}
              placeholder="例：二胡、バンドネオン"
              className={inputClass}
              disabled={saving || withdrawing}
            />
            <p className="text-xs text-gray-400 mt-2">
              複数ある場合は「,」または「、」で区切ってください。
            </p>
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold mb-3">
              音楽ジャンル <span className="text-red-500">＊必須</span>
            </h2>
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
                    disabled={saving || withdrawing}
                  />
                  <span>{item}</span>
                </label>
              ))}
            </div>
            <p className="text-xs text-gray-500 mt-3">
              ダンスやジャグリング、マジックなど音楽と協調するパフォーマンスも大歓迎♫
            </p>

            <label className="block text-sm font-bold mt-4 mb-2">
              その他のジャンル
            </label>
            <input
              value={otherGenre}
              onChange={(e) => setOtherGenre(e.target.value)}
              placeholder="例：ボサノバ、タンゴ"
              className={inputClass}
              disabled={saving || withdrawing}
            />
            <p className="text-xs text-gray-400 mt-2">
              複数ある場合は「,」または「、」で区切ってください。
            </p>
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <h2 className="font-bold mb-2">
              演奏レベル <span className="text-red-500">＊必須</span>
            </h2>
            <p className="text-xs text-gray-500 leading-5 mb-4">
              ご自身の判断で近いものを選択してください。このレベルは自己申告であり、運営による認定ではありません。
            </p>

            <div className="space-y-3">
              {statusLevelOptions.map((option) => {
                const selected = statusLevel === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setStatusLevel(option.value)}
                    disabled={saving || withdrawing}
                    className={`w-full text-left rounded-2xl border p-4 ${
                      selected
                        ? "border-black ring-2 ring-black/10"
                        : "border-gray-200"
                    } bg-white disabled:opacity-50`}
                  >
                    <div className="flex items-center gap-4">
                      <div
                        className={`shrink-0 w-[86px] h-[64px] flex flex-col items-center justify-center border-2 shadow-sm ${option.colorClass} ${option.borderClass} ${option.textClass}`}
                        style={{
                          clipPath:
                            "polygon(8% 0%, 92% 0%, 100% 12%, 100% 82%, 82% 82%, 50% 100%, 18% 82%, 0% 82%, 0% 12%)",
                        }}
                      >
                        <span className="text-[10px] font-black">
                          {option.shortLabel}
                        </span>
                        <span className="text-sm font-black mt-1">
                          {option.label}
                        </span>
                      </div>
                      <div className="flex-1">
                        <p className="font-bold">{option.label}</p>
                        <p className="text-xs text-gray-500 leading-5 mt-1">
                          {option.description}
                        </p>
                        {selected && (
                          <span className="inline-block mt-2 text-[10px] bg-black text-white px-2 py-1 rounded-full">
                            選択中
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <label className="font-bold block mb-2">自己紹介</label>
            <textarea
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="演奏経験や活動内容など"
              rows={6}
              className={`${inputClass} resize-none`}
              disabled={saving || withdrawing}
            />
          </section>

          <section className="bg-white border border-gray-200 rounded-2xl p-5">
            <button
              type="button"
              onClick={() => router.push(`/performer/profile/reviews${getReturnQuery()}`)}
              className="w-full text-left"
              disabled={withdrawing}
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-gray-400">
                    REVIEWS
                  </p>
                  <h2 className="font-bold mt-1">⭐ 受け取った評価</h2>
                  <p className="text-sm text-gray-500 mt-2">
                    個別の評価・コメントを確認する
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-2xl font-bold">
                    {reviewSummary && reviewSummary.review_count > 0
                      ? reviewSummary.average_rating.toFixed(1)
                      : "—"}
                  </p>
                  <p className="text-xs text-gray-500">平均評価</p>
                  <p className="text-xs text-gray-500 mt-1">
                    {reviewSummary?.review_count ?? 0}件
                  </p>
                </div>
                <span className="text-gray-400">›</span>
              </div>
            </button>
          </section>

          {error && (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-4">
              <p className="text-sm text-red-600">{error}</p>
            </div>
          )}

          <button
            type="submit"
            disabled={saving || withdrawing}
            className="w-full bg-black text-white rounded-2xl p-4 font-bold disabled:opacity-50"
          >
            {saving ? "更新しています..." : "プロフィールを更新する"}
          </button>

          <button
            type="button"
            onClick={() => router.push(getReturnPath())}
            disabled={saving || withdrawing}
            className="w-full border border-gray-200 text-gray-600 rounded-2xl p-4 font-bold bg-white disabled:opacity-50"
          >
            キャンセル
          </button>
        </form>

        {!isProxyMode && (
          <>
            {performerId && <><div className="mt-6"><MediaAssetManager scopeType="performer_profile" scopeId={performerId} title="プロフィール紹介画像" /></div><ProfileVideoManager profileType="performer" profileId={performerId} /></>}

            <section className="mt-10 bg-white border border-red-200 rounded-2xl p-5">
            <h2 className="font-bold text-red-700">
              退会手続き
            </h2>

            <p className="text-sm text-gray-600 leading-6 mt-3">
              退会前に、応募・マッチング・直接依頼・レッスン・ライブ募集などの未処理事項を、ご自身で取り下げ・キャンセルしてください。
              未処理事項が残っている場合は退会できません。退会処理による自動キャンセルや返金は行いません。
              完了済みの履歴やコイン取引記録は保持されます。
            </p>

            <p className="text-xs text-gray-500 leading-5 mt-2">
              退会前の確認で未処理項目が見つかった場合は、表示された案内に従って通常の機能から処理してください。
            </p>

            {withdrawError && (
              <div className="mt-4 bg-red-50 border border-red-200 rounded-xl p-3">
                <p className="text-sm text-red-700">
                  {withdrawError}
                </p>
              </div>
            )}

            <WithdrawalPreflight onProceed={handleWithdraw} disabled={saving || withdrawing} />
            </section>
          </>
        )}
      </div>
    <FloatingFormError message={formError} onDismiss={() => setFormError("")} />
    <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const redirect = redirectAfterResult; setOperationResult(null); setRedirectAfterResult(null); if (redirect === "return") router.push(getReturnPath()); if (redirect === "home") window.location.replace("/"); }} />
    </main>
  );
}
