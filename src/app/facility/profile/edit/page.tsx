
"use client";

import FloatingFormError from "@/components/FloatingFormError";
import WithdrawalPreflight from "@/components/WithdrawalPreflight";
import OperationResultModal from "@/components/OperationResultModal";

import { useEffect, useState } from "react";
import ProfileVideoManager from "@/components/ProfileVideoManager";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import MediaAssetManager from "@/components/MediaAssetManager";

const prefectures = [
  "北海道",
  "青森県",
  "岩手県",
  "宮城県",
  "秋田県",
  "山形県",
  "福島県",
  "茨城県",
  "栃木県",
  "群馬県",
  "埼玉県",
  "千葉県",
  "東京都",
  "神奈川県",
  "新潟県",
  "富山県",
  "石川県",
  "福井県",
  "山梨県",
  "長野県",
  "岐阜県",
  "静岡県",
  "愛知県",
  "三重県",
  "滋賀県",
  "京都府",
  "大阪府",
  "兵庫県",
  "奈良県",
  "和歌山県",
  "鳥取県",
  "島根県",
  "岡山県",
  "広島県",
  "山口県",
  "徳島県",
  "香川県",
  "愛媛県",
  "高知県",
  "福岡県",
  "佐賀県",
  "長崎県",
  "熊本県",
  "大分県",
  "宮崎県",
  "鹿児島県",
  "沖縄県"
];

const avatarEmojis = [
  "🎸", "🎹", "🎤", "🥁", "🎷",
  "🎺", "🎻", "🎼", "🎵", "🎶",
  "🌟", "😊", "🌸", "🐱", "🐶",
];

type AvatarType = "line" | "emoji" | "media";

export default function FacilityProfileEditPage() {
  const router = useRouter();

  const [facilityId, setFacilityId] = useState("");
  const [name, setName] = useState("");
  const [facilityType, setFacilityType] = useState("");
  const [prefecture, setPrefecture] = useState("");
  const [addressDetail, setAddressDetail] = useState("");
  const [description, setDescription] = useState("");

  const [avatarType, setAvatarType] =
    useState<AvatarType>("line");
  const [linePictureUrl, setLinePictureUrl] = useState<string | null>(null);
  const [avatarEmoji, setAvatarEmoji] = useState("🏢");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawError, setWithdrawError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const [redirectAfterResult, setRedirectAfterResult] = useState<"mypage" | "home" | null>(null);

  const [formError, setFormError] = useState("");


  useEffect(() => {
    async function loadProfile() {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error(
            "NEXT_PUBLIC_LIFF_IDが設定されていません"
          );
        }

        await liff.init({
          liffId,
          withLoginOnExternalBrowser: true,
        });

        // LINE画像の保存値が欠落している既存アカウントでも、
        // LINEから現在のプロフィール画像URLを取得して復元できるようにする。
        const lineProfile = await liff.getProfile().catch(() => null);
        setLinePictureUrl(
          typeof lineProfile?.pictureUrl === "string" ? lineProfile.pictureUrl : null
        );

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

        const response = await fetch("/api/facilities", {
          method: "GET",
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
          cache: "no-store",
        });

        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            data.error || "施設プロフィールの取得に失敗しました"
          );
        }

        const facility = data.facility;
        setFacilityId(facility.id);

        setName(facility.name ?? "");
        setFacilityType(facility.facility_type ?? "");
        const savedAddress = String(facility.address ?? "");
        const matchedPrefecture = prefectures.find((item) => savedAddress.startsWith(item));
        setPrefecture(matchedPrefecture ?? (savedAddress ? "その他" : ""));
        setAddressDetail(matchedPrefecture ? savedAddress.slice(matchedPrefecture.length) : savedAddress);
        setDescription(facility.description ?? "");

        setAvatarType(
          facility.avatar_type === "emoji" ? "emoji" : facility.avatar_type === "media" ? "media" : "line"
        );

        setAvatarEmoji(facility.avatar_emoji ?? "🏢");
      } catch (error) {
        console.error("施設プロフィール取得エラー:", error);

        alert(
          error instanceof Error
            ? error.message
            : "施設プロフィールの取得に失敗しました"
        );

        router.replace("/facility/home");
      } finally {
        setLoading(false);
      }
    }

    loadProfile();
    const handleAvatarUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ avatarType?: AvatarType }>).detail;
      if (detail?.avatarType) setAvatarType(detail.avatarType);
    };
    window.addEventListener("profile-avatar-updated", handleAvatarUpdate);
    return () => window.removeEventListener("profile-avatar-updated", handleAvatarUpdate);
  }, [router]);

  const handleSubmit = async (
    e: React.FormEvent<HTMLFormElement>
  ) => {
    e.preventDefault();
    setFormError("");

    if (!name.trim() || !facilityType || !addressDetail.trim() || !prefecture) {
      setFormError("施設名・施設種類・住所は必須項目です");
      return;
    }

    if (avatarType === "emoji" && !avatarEmoji.trim()) {
      setFormError("絵文字アイコンを選択してください");
      return;
    }

    const idToken = liff.getIDToken();

    if (!idToken) {
      alert(
        "LINEの本人確認情報を取得できません。再ログインしてください。"
      );
      return;
    }

    try {
      setSaving(true);

      const response = await fetch("/api/facilities", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          name,
          facilityType,
          address: `${prefecture === "その他" ? "" : prefecture}${addressDetail.trim()}`,
          description,
          avatarType,
          avatarEmoji:
            avatarType === "emoji" ? avatarEmoji : null,
          linePictureUrl,
        }),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.error || "プロフィールの更新に失敗しました");

      setRedirectAfterResult("mypage");
      setOperationResult({ kind: "success", title: "施設プロフィールを更新しました", message: "変更内容を保存しました。" });
    } catch (error) {
      console.error("施設プロフィール更新エラー:", error);
      const message = error instanceof Error ? error.message : "通信エラーが発生しました";
      setOperationResult({ kind: "error", title: "施設プロフィールを更新できませんでした", message });
    } finally {
      setSaving(false);
    }
  };

  const handleWithdraw = async () => {
    if (saving || withdrawing) return;

    const confirmed = window.confirm(
      "本当に退会しますか？\n\n" +
      "・施設プロフィールは利用できなくなります。\n" +
      "・募集中の案件、応募、マッチング、未成立の直接依頼などは、退会前にご自身で終了・取り下げ・キャンセルしてください。\n" +
      "・未処理事項が残っている場合、退会は完了しません。退会処理による自動キャンセルや返金は行いません。\n" +
      "・完了済みの履歴やコイン取引記録は保持されます\n" +
      "・退会後は同じLINEアカウントで再登録できます。\n\n" +
      "この操作を続けますか？"
    );

    if (!confirmed) return;

    try {
      setWithdrawing(true);
      setWithdrawError("");

      const idToken = liff.getIDToken();

      if (!idToken) {
        throw new Error(
          "LINEの本人確認情報を取得できません。再ログインしてください。"
        );
      }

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
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "退会処理に失敗しました";

      setWithdrawError(message);
      setOperationResult({ kind: "error", title: "退会処理に失敗しました", message });
      setWithdrawing(false);
    }
  };

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <div className="w-8 h-8 border-4 border-gray-200 border-t-black rounded-full animate-spin mx-auto" />
          <p className="text-sm text-gray-500 mt-4">
            プロフィールを読み込んでいます...
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 pt-6 pb-10">
        <header className="mb-6">
          <button
            type="button"
            onClick={() => router.push("/facility/mypage")}
            disabled={withdrawing}
            className="text-sm text-gray-500 font-bold mb-5"
          >
            ← マイページに戻る
          </button>

          <div className="w-14 h-14 rounded-2xl bg-black text-white flex items-center justify-center text-3xl shadow-sm mb-4">
            🏢
          </div>

          <p className="text-xs font-bold tracking-wider text-gray-400 mb-2">
            FACILITY PROFILE
          </p>

          <h1 className="text-2xl font-bold text-gray-900">
            施設プロフィール編集
          </h1>

          <p className="text-sm text-gray-500 mt-2 leading-6">
            登録済みの施設情報を変更できます
            変更した内容は演奏者にも表示されます
          </p>
        </header>

        <form
          id="facility-profile-form"
          onSubmit={handleSubmit}
          className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden"
        >
          <div className="p-5 space-y-6">
            <section>
              <div className="flex items-center gap-2 mb-4">
                <div className="w-8 h-8 rounded-xl bg-gray-100 flex items-center justify-center text-sm">
                  🏢
                </div>
                <div>
                  <p className="font-bold text-gray-900">
                    基本情報
                  </p>
                  <p className="text-xs text-gray-400 mt-0.5">
                    施設名と施設の種類
                  </p>
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-bold text-gray-800 mb-2">
                    施設名
                    <span className="text-red-500 ml-1">*</span>
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    disabled={saving || withdrawing}
                    placeholder="例：○○老人ホーム"
                    className="w-full border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 placeholder:text-gray-400 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100 disabled:opacity-50"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-gray-800 mb-3">
                    プロフィールアイコン
                  </label>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setAvatarType("line")}
                      disabled={saving || withdrawing}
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
                      disabled={saving || withdrawing}
                      className={`rounded-xl border p-3 text-sm font-bold ${
                        avatarType === "emoji"
                          ? "border-black bg-gray-100"
                          : "border-gray-200"
                      }`}
                    >
                      絵文字アイコン
                    </button>
                  </div>

                  {avatarType === "media" && (
                    <p className="mt-3 rounded-xl bg-gray-50 p-3 text-xs leading-5 text-gray-600">
                      アップロード済みのプロフィール画像をアイコンとして使用中です。下の「プロフィール紹介画像」から別の画像を選択できます。
                    </p>
                  )}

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
                            disabled={saving || withdrawing}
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

                <div>
                  <label className="block text-sm font-bold text-gray-800 mb-2">
                    施設種類
                    <span className="text-red-500 ml-1">*</span>
                  </label>

                  <select
                    value={facilityType}
                    onChange={(e) =>
                      setFacilityType(e.target.value)
                    }
                    required
                    disabled={saving || withdrawing}
                    className="w-full border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100 disabled:opacity-50"
                  >
                    <option value="">選択してください</option>
                    <option value="高齢者施設">高齢者施設</option>
                    <option value="介護施設">介護施設</option>
                    <option value="病院">病院</option>
                    <option value="障害者施設">障害者施設</option>
                    <option value="学校">学校</option>
                    <option value="保育園・幼稚園">
                      保育園・幼稚園
                    </option>
                    <option value="イベント会場">
                      イベント会場
                    </option>
                    <option value="その他">その他</option>
                  </select>
                </div>
              </div>
            </section>

            <div className="border-t border-gray-100" />

            <section>
              <div className="flex items-center gap-2 mb-4">
                <div className="w-8 h-8 rounded-xl bg-gray-100 flex items-center justify-center text-sm">
                  📍
                </div>
                <div>
                  <p className="font-bold text-gray-900">
                    所在地
                  </p>
                  <p className="text-xs text-gray-400 mt-0.5">
                    演奏者が活動エリアを確認するための情報
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-sm font-bold text-gray-800 mb-2">
                  住所
                  <span className="text-red-500 ml-1">*</span>
                </label>
                <div className="space-y-2">
                  <select
                    value={prefecture}
                    onChange={(e) => setPrefecture(e.target.value)}
                    required
                    disabled={saving || withdrawing}
                    className="w-full border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100 disabled:opacity-50"
                  >
                    <option value="">都道府県を選択</option>
                    {prefectures.map((item) => <option key={item} value={item}>{item}</option>)}
                    <option value="その他">その他（海外など）</option>
                  </select>
                  <input
                    type="text"
                    value={addressDetail}
                    onChange={(e) => setAddressDetail(e.target.value)}
                    required
                    disabled={saving || withdrawing}
                    placeholder={prefecture === "その他" ? "国・地域・住所を入力" : "市区町村・番地などを入力"}
                    className="w-full border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 placeholder:text-gray-400 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100 disabled:opacity-50"
                  />
                </div>
              </div>
            </section>

            <div className="border-t border-gray-100" />

            <section>
              <div className="flex items-center gap-2 mb-4">
                <div className="w-8 h-8 rounded-xl bg-gray-100 flex items-center justify-center text-sm">
                  💬
                </div>
                <div>
                  <p className="font-bold text-gray-900">
                    施設紹介
                  </p>
                  <p className="text-xs text-gray-400 mt-0.5">
                    施設の特徴や演奏を依頼したい理由など
                  </p>
                </div>
              </div>

              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={saving || withdrawing}
                placeholder="施設の特徴や、演奏を依頼したい理由など"
                rows={5}
                className="w-full resize-none border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 placeholder:text-gray-400 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100 leading-6 disabled:opacity-50"
              />

              <p className="text-xs text-gray-400 mt-2 leading-5">
                演奏者が施設の雰囲気をイメージできる写真や説明がおすすめです
              </p>
            </section>
          </div>

        </form>

        {facilityId && <><div className="mt-6"><MediaAssetManager scopeType="facility_profile" scopeId={facilityId} title="プロフィール紹介画像" /></div><div className="mt-6 rounded-xl border border-blue-100 bg-blue-50 p-4"><p className="text-sm font-bold text-blue-900">プロフィール動画について</p><p className="mt-1 text-sm leading-6 text-blue-800">プロフィール動画の掲載には月額50コインが必要です。初回有効化時に50コインを消費し、以後は月ごとに更新されます。</p></div><ProfileVideoManager profileType="facility" profileId={facilityId} /></>}

        <div className="mt-6 bg-gray-50 border border-gray-100 rounded-2xl p-5">
<div className="bg-gray-50 border-t border-gray-100 p-5">
            <div className="bg-white border border-gray-100 rounded-2xl p-4 mb-4">
              <div className="flex items-start gap-3">
                <span className="text-lg">💡</span>
                <div>
                  <p className="text-sm font-bold text-gray-700 mb-1">
                    更新について
                  </p>
                  <p className="text-xs text-gray-500 leading-5">
                    保存すると、変更内容が施設プロフィールに反映されます
                  </p>
                </div>
              </div>
            </div>

            <button
              type="submit" form="facility-profile-form"
              disabled={saving || withdrawing}
              className="w-full bg-black text-white rounded-2xl py-4 font-bold shadow-sm transition active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? (
                <span className="flex items-center justify-center gap-2">
                  <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  保存中...
                </span>
              ) : (
                "変更内容を保存する"
              )}
            </button>

            <button
              type="button"
              onClick={() => router.push("/facility/mypage")}
              disabled={saving || withdrawing}
              className="w-full mt-3 bg-white border border-gray-200 text-gray-700 rounded-2xl py-3.5 font-bold disabled:opacity-50"
            >
              キャンセル
            </button>
          </div>
        </div>

        <section className="mt-10 bg-white border border-red-200 rounded-2xl p-5">
          <h2 className="font-bold text-red-700">
            退会手続き
          </h2>

          <p className="text-sm text-gray-600 leading-6 mt-3">
            退会前に、募集中の案件・応募・マッチング・未成立の直接依頼などを、ご自身で終了・取り下げ・キャンセルしてください
            未処理事項が残っている場合は退会できません。退会処理による自動キャンセルや返金は行いません
            完了済みの履歴やコイン取引記録は保持されます
          </p>

          <p className="text-xs text-gray-500 leading-5 mt-2">
            退会前の確認で未処理項目が見つかった場合は、表示された案内に従って通常の機能から処理してください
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
      </div>
    <FloatingFormError message={formError} onDismiss={() => setFormError("")} />
    <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const redirect = redirectAfterResult; setOperationResult(null); setRedirectAfterResult(null); if (redirect === "mypage") router.push("/facility/mypage"); if (redirect === "home") window.location.replace("/"); }} />
    </main>
  );
}
