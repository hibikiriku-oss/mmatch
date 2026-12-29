
"use client";

import FloatingFormError from "@/components/FloatingFormError";
import OperationResultModal from "@/components/OperationResultModal";


import { instrumentOptions, genreOptions } from "@/lib/music-options";
import { requireLineIdToken } from "@/lib/require-line-id-token";
import { useEffect, useState } from "react";
import liff from "@line/liff";

type StatusLevel = "beginner" | "amateur" | "pro";



const statusLevelOptions: {
  value: StatusLevel;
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

const avatarEmojis = [
  "🎸", "🎹", "🎤", "🥁", "🎷",
  "🎺", "🎻", "🎼", "🎵", "🎶",
  "🌟", "😊", "🌸", "🐱", "🐶",
];

const inputClass =
  "w-full border border-gray-200 rounded-2xl px-4 py-3 bg-gray-50 text-gray-900 outline-none focus:bg-white focus:border-black";

export default function PerformerPage() {
  const [lineUserId, setLineUserId] = useState("");
  const [name, setName] = useState("");

  const [avatarType, setAvatarType] = useState<"line" | "emoji">("line");
  const [avatarEmoji, setAvatarEmoji] = useState("🎸");

  const [areas, setAreas] = useState<string[]>([]);
  const [areaInput, setAreaInput] = useState("");

  const [instruments, setInstruments] = useState<string[]>([]);
  const [otherInstrument, setOtherInstrument] = useState("");

  const [genres, setGenres] = useState<string[]>([]);
  const [otherGenre, setOtherGenre] = useState("");

  const [statusLevel, setStatusLevel] = useState<StatusLevel | "">("");

  const [bio, setBio] = useState("");
  const [loading, setLoading] = useState(false);
  const [isSimulatorPreview, setIsSimulatorPreview] = useState(false);
  const [checkingAccount, setCheckingAccount] = useState(true);
  const [accountCheckError, setAccountCheckError] = useState("");

  const [formError, setFormError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);


  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("simulatorPreview") === "1") { setIsSimulatorPreview(true); setCheckingAccount(false); return; }
    async function initLiff() {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error("NEXT_PUBLIC_LIFF_IDが設定されていません");
        }

        await liff.init({
          liffId,
          withLoginOnExternalBrowser: true,
        });

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const idToken = liff.getIDToken();
        if (!idToken) throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
        const accountResponse = await fetch("/api/users", {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        if (accountResponse.status === 404) {
          window.location.replace("/");
          return;
        }
        const accountData = await accountResponse.json().catch(() => ({}));
        if (!accountResponse.ok || !accountData.user) {
          throw new Error(accountData.error || "アカウント状態を確認できません。");
        }
        if (accountData.user.account_status === "pending_approval") {
          window.location.replace("/lobby");
          return;
        }
        const adminRolesResponse = await fetch("/api/admin/account/roles", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" });
        const adminRoles = adminRolesResponse.ok ? await adminRolesResponse.json().catch(() => ({})) : null;
        const isAdminPerformer = adminRoles?.activeRole === "performer";
        if (adminRoles?.activeRole === "facility") { window.location.replace("/facility/home"); return; }
        if (accountData.user.user_type === "performer" || isAdminPerformer) {
          // 管理者承認とプロフィール登録は別工程。
          // 承認直後にプロフィール未登録のままホームへ進まないよう確認する。
          const performerResponse = await fetch("/api/performers/profile", {
            headers: { Authorization: `Bearer ${idToken}` },
            cache: "no-store",
          });
          if (performerResponse.ok) {
            window.location.replace("/performer/home");
            return;
          }
          if (performerResponse.status !== 404) {
            const performerData = await performerResponse.json().catch(() => ({}));
            throw new Error(performerData.error || "演奏者プロフィールを確認できません。");
          }
          // 404はプロフィール未登録。登録フォームを表示する。
        }
        if (accountData.user.user_type === "facility" && !isAdminPerformer) {
          window.location.replace("/facility/home");
          return;
        }
        const profile = await liff.getProfile();
        setLineUserId(profile.userId);
        setCheckingAccount(false);
      } catch (error) {
        console.error("LIFF ERROR:", error);
        setAccountCheckError("LINE情報・アカウントの確認に失敗しました。再読み込みしてください。");
        setCheckingAccount(false);
      }
    }

    initLiff();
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

  const addArea = () => {
    const area = areaInput.trim().replace(/\s+/g, " ");

    if (!area) {
      setFormError("活動エリアを入力してください。");
      return;
    }

    if (
      areas.some(
        (item) => item.toLocaleLowerCase() === area.toLocaleLowerCase()
      )
    ) {
      setFormError("この活動エリアはすでに追加されています。");
      return;
    }

    setAreas((current) => [...current, area]);
    setFormError("");
    setAreaInput("");
  };

  const handleSubmit = async (
    e: React.FormEvent<HTMLFormElement>
  ) => {
    e.preventDefault();
    setFormError("");

    const inputArea = areaInput.trim().replace(/\s+/g, " ");
    const finalAreas = [...areas];

    if (
      inputArea &&
      !finalAreas.some(
        (item) => item.toLocaleLowerCase() === inputArea.toLocaleLowerCase()
      )
    ) {
      finalAreas.push(inputArea);
    }

    const finalInstruments = [
      ...instruments,
      ...(otherInstrument.trim()
        ? otherInstrument.split(/[,、]/).map((item) => item.trim()).filter(Boolean)
        : []),
    ];

    const finalGenres = [
      ...genres,
      ...(otherGenre.trim()
        ? otherGenre.split(/[,、]/).map((item) => item.trim()).filter(Boolean)
        : []),
    ];

    const missingFields = {
      name: !name.trim(),
      areas: finalAreas.length === 0,
      instruments: finalInstruments.length === 0,
      genres: finalGenres.length === 0,
      statusLevel: !statusLevel,
    };

    if (
      missingFields.name ||
      missingFields.areas ||
      missingFields.instruments ||
      missingFields.genres ||
      missingFields.statusLevel
    ) {
      setFormError(
        `入力不足の項目：${
          [
            missingFields.name && "名前",
            missingFields.areas && "活動エリア",
            missingFields.instruments && "楽器",
            missingFields.genres && "音楽ジャンル",
            missingFields.statusLevel && "演奏レベル",
          ]
            .filter(Boolean)
            .join("・")
        }`
      );
      return;
    }

    if (!lineUserId) {
      alert("LINEユーザー情報を取得中です。少し待ってから再度お試しください。");
      return;
    }

    if (!statusLevel) {
      return;
    }

    try {
      setLoading(true);

      const response = await fetch("/api/performers", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${requireLineIdToken(liff.getIDToken())}`,
        },
        body: JSON.stringify({
          name: name.trim(),
          areas: finalAreas,
          area: finalAreas[0],
          instruments: [...new Set(finalInstruments)],
          genres: [...new Set(finalGenres)],
          status_level: statusLevel,
          bio,
          avatarType,
          avatarEmoji: avatarType === "emoji" ? avatarEmoji : null,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        setOperationResult({ kind: "error", title: "プロフィールを登録できませんでした", message: data.error || "登録に失敗しました" });
        return;
      }

      setOperationResult({ kind: "success", title: "プロフィールを登録しました", message: "演奏者プロフィールを登録しました。ホーム画面へ進みます。" });
    } catch (error) {
      console.error("登録エラー:", error);
      setOperationResult({ kind: "error", title: "プロフィールを登録できませんでした", message: error instanceof Error ? error.message : "通信エラーが発生しました" });
    } finally {
      setLoading(false);
    }
  };

  if (checkingAccount) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
        <p className="text-sm text-gray-500">しばらくお待ちください</p>
      </main>
    );
  }

  if (accountCheckError) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
        <p className="text-sm text-red-600">{accountCheckError}</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 pt-6 pb-10">
        <div className="mb-6">
          <div className="w-14 h-14 rounded-2xl bg-black text-white flex items-center justify-center text-3xl mb-4">
            🎸
          </div>
          <p className="text-xs font-bold tracking-wider text-gray-400 mb-2">
            演奏者として登録
          </p>
          <h1 className="text-2xl font-bold text-gray-900">
            演奏者プロフィール
          </h1>
          <p className="text-sm text-gray-500 mt-2 leading-6">
            活動できる地域や得意な楽器を登録すると、施設からオファーを受けやすくなります
          </p>
        </div>

{isSimulatorPreview && <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">シミュレーションモード：入力・選択項目は実際と同じように操作できます。登録処理とLINE認証は実行されません。</div>}
        <form onSubmit={(event) => { if (isSimulatorPreview) { event.preventDefault(); return; } void handleSubmit(event); }}
          className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden"
        >
          <div className="p-5 space-y-6">
            <section>
              <h2 className="font-bold text-gray-900 mb-4">👤 基本情報</h2>

              <label className="block text-sm font-bold text-gray-800 mb-2">
                名前 <span className="text-red-500">*</span>
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例：山田太郎"
                className={inputClass}
                required
              />

              <div className="mt-5">
                <label className="block text-sm font-bold text-gray-800 mb-3">
                  プロフィールアイコン
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAvatarType("line")}
                    className={`rounded-xl border p-3 text-sm font-bold ${
                      avatarType === "line"
                        ? "border-black bg-gray-100"
                        : "border-gray-200"
                    }`}
                  >
                    LINEプロフィール画像
                  </button>
                  <button
                    type="button"
                    onClick={() => setAvatarType("emoji")}
                    className={`rounded-xl border p-3 text-sm font-bold ${
                      avatarType === "emoji"
                        ? "border-black bg-gray-100"
                        : "border-gray-200"
                    }`}
                  >
                    絵文字アイコン
                  </button>
                </div>

                {avatarType === "emoji" && (
                  <div className="mt-4">
                    <p className="text-xs text-gray-500 mb-3">
                      使用する絵文字を1つ選択してください。
                    </p>
                    <div className="grid grid-cols-5 gap-2">
                      {avatarEmojis.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => setAvatarEmoji(emoji)}
                          aria-label={`アイコン ${emoji}`}
                          aria-pressed={avatarEmoji === emoji}
                          className={`aspect-square rounded-xl border text-2xl ${
                            avatarEmoji === emoji
                              ? "border-black bg-gray-100"
                              : "border-gray-200 bg-white"
                          }`}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                    <p className="text-center text-3xl mt-3">
                      {avatarEmoji}
                    </p>
                  </div>
                )}
              </div>

              <div className="mt-5">
                <label className="block text-sm font-bold text-gray-800 mb-2">
                  活動エリア <span className="text-red-500">*</span>
                </label>

                <p className="text-xs text-gray-500 mb-3">
                  活動できる地域を自由に入力して、複数追加できます
                </p>

                <div className="flex gap-2 mt-3">
                  <input
                    value={areaInput}
                    onChange={(e) => setAreaInput(e.target.value)}
                    placeholder="例：名古屋市、東三河、愛知県全域"
                    className={inputClass}
                    maxLength={100}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addArea();
                      }
                    }}
                  />

                  <button
                    type="button"
                    onClick={addArea}
                    className="shrink-0 rounded-2xl bg-gray-900 text-white px-4 font-bold"
                  >
                    追加
                  </button>
                </div>

                <p className="text-xs text-gray-400 mt-2">
                  市区町村や複数の市、地域名などを入力できます
                </p>

                {areas.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {areas.map((item) => (
                      <div
                        key={item}
                        className="flex items-center justify-between gap-2 bg-blue-50 border border-blue-100 rounded-xl px-3 py-2"
                      >
                        <span className="text-sm text-gray-800">{item}</span>

                        <button
                          type="button"
                          onClick={() =>
                            setAreas((current) =>
                              current.filter((area) => area !== item)
                            )
                          }
                          className="text-sm text-red-600 font-bold"
                          aria-label="活動エリアを削除"
                        >
                          削除
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <div className="border-t border-gray-100" />

            <section>
              <h2 className="font-bold text-gray-900 mb-2">🎵 楽器</h2>
              <p className="text-xs text-gray-500 mb-3">
                該当する楽器をすべて選択してください
              </p>
              <div className="grid grid-cols-2 gap-2">
                {instrumentOptions.map((item) => (
                  <label
                    key={item}
                    className={`flex items-center gap-2 rounded-xl border p-3 text-sm ${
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
                    {item}
                  </label>
                ))}
              </div>

              <label className="block text-sm font-bold text-gray-800 mt-4 mb-2">
                その他の楽器（任意）
              </label>
              <input
                value={otherInstrument}
                onChange={(e) => setOtherInstrument(e.target.value)}
                placeholder="例：二胡、バンドネオン"
                className={inputClass}
              />
              <p className="text-xs text-gray-400 mt-2">
                複数ある場合は「,」または「、」で区切れます。
              </p>
            </section>

            <div className="border-t border-gray-100" />

            <section>
              <h2 className="font-bold text-gray-900 mb-2">🎼 音楽ジャンル</h2>
              <p className="text-xs text-gray-500 mb-3">
                得意なジャンルをすべて選択してください
              </p>
              <div className="grid grid-cols-2 gap-2">
                {genreOptions.map((item) => (
                  <label
                    key={item}
                    className={`flex items-center gap-2 rounded-xl border p-3 text-sm ${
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
                    {item}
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
                value={otherGenre}
                onChange={(e) => setOtherGenre(e.target.value)}
                placeholder="例：ボサノバ、タンゴ"
                className={inputClass}
              />
              <p className="text-xs text-gray-400 mt-2">
                複数ある場合は「,」または「、」で区切れます。
              </p>
            </section>

            <div className="border-t border-gray-100" />

            <section>
              <h2 className="font-bold text-gray-900 mb-2">
                🎖️ 演奏レベル <span className="text-red-500">*</span>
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
                      disabled={loading}
                      aria-pressed={selected}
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

            <div className="border-t border-gray-100" />

            <section>
              <h2 className="font-bold text-gray-900 mb-3">💬 自己紹介</h2>
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="演奏経験や活動内容などを入力してください"
                rows={5}
                className={`${inputClass} resize-none leading-6`}
              />
            </section>
          </div>

          <div className="bg-gray-50 border-t border-gray-100 p-5">
            <div className="bg-white border border-gray-100 rounded-2xl p-4 mb-4">
              <p className="text-xs text-gray-500 leading-5">
                活動エリア・楽器・音楽ジャンル・演奏レベルは、施設が演奏者を探す際の条件として利用できるようにします。
              </p>
            </div>
            <button
              type="submit"
              disabled={loading || isSimulatorPreview}
              aria-disabled={loading || isSimulatorPreview}
              className={isSimulatorPreview ? "w-full bg-gray-300 text-gray-500 rounded-2xl py-4 font-bold cursor-not-allowed" : "w-full bg-black text-white rounded-2xl py-4 font-bold disabled:opacity-50 disabled:cursor-not-allowed"}
            >
              {isSimulatorPreview ? "プロフィールを登録する（シミュレーションでは無効）" : loading ? "登録中..." : "プロフィールを登録する"}
            </button>
          </div>
        </form>
      </div>
    <FloatingFormError message={formError} onDismiss={() => setFormError("")} />
    <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const succeeded = operationResult?.kind === "success"; setOperationResult(null); if (succeeded) window.location.href = "/performer/home"; }} />
    </main>
  );
}
