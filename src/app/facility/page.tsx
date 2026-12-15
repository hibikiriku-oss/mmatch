"use client";

import { useEffect, useState } from "react";
import liff from "@line/liff";
import MediaAssetManager from "@/components/MediaAssetManager";
import ProfileVideoManager from "@/components/ProfileVideoManager";

const avatarEmojis = [
  "🎸", "🎹", "🎤", "🥁", "🎷",
  "🎺", "🎻", "🎼", "🎵", "🎶",
  "🌟", "😊", "🌸", "🐱", "🐶",
];

export default function FacilityPage() {
  const [lineUserId, setLineUserId] = useState("");

  const [name, setName] = useState("");
  const [facilityType, setFacilityType] = useState("");
  const [address, setAddress] = useState("");
  const [description, setDescription] = useState("");

  const [avatarType, setAvatarType] = useState<"line" | "emoji">("line");
  const [avatarEmoji, setAvatarEmoji] = useState("🏢");

  const [loading, setLoading] = useState(false);
  const [createdFacilityId, setCreatedFacilityId] = useState("");

  // =========================
  // LINE / LIFF 初期化
  // =========================
  useEffect(() => {
    async function initLiff() {
      try {
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error(
            "NEXT_PUBLIC_LIFF_IDが設定されていません"
          );
        }

        await liff.init({ liffId });

        if (!liff.isInClient() && !liff.isLoggedIn()) {
          liff.login({
            redirectUri: `${window.location.origin}${window.location.pathname}`,
          });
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
        const isAdminFacility = adminRoles?.activeRole === "facility";
        if (adminRoles?.activeRole === "performer") { window.location.replace("/performer/home"); return; }
        if (accountData.user.user_type === "facility" || isAdminFacility) {
          const facilityResponse = await fetch("/api/facilities", {
            headers: { Authorization: `Bearer ${idToken}` },
            cache: "no-store",
          });

          if (facilityResponse.ok) {
            const facilityData = await facilityResponse.json().catch(() => ({}));
            if (facilityData.facility) {
              window.location.replace("/facility/home");
              return;
            }
            throw new Error("施設プロフィールの状態を確認できません。");
          }

          if (facilityResponse.status !== 404) {
            const facilityData = await facilityResponse.json().catch(() => ({}));
            throw new Error(facilityData.error || "施設プロフィールを確認できません。");
          }

          // 施設アカウントへの切り替え直後など、プロフィール未登録なら登録フォームを表示する。
          const lineProfile = await liff.getProfile();
          setLineUserId(lineProfile.userId);
          return;
        }
        if (accountData.user.user_type === "performer" && !isAdminFacility) {
          window.location.replace("/performer/home");
          return;
        }
        const profile = await liff.getProfile();

        setLineUserId(profile.userId);
      } catch (error) {
        console.error("LIFF初期化エラー");
        alert("LINE情報の取得に失敗しました");
      }
    }

    initLiff();
  }, []);

  // =========================
  // 施設プロフィール登録
  // =========================
  const handleSubmit = async (
    e: React.FormEvent<HTMLFormElement>
  ) => {
    e.preventDefault();

    if (!name || !facilityType || !address) {
      alert("必須項目を入力してください");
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
      setLoading(true);

      const response = await fetch("/api/facilities", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          name,
          facilityType,
          address,
          description,
          avatarType,
          avatarEmoji: avatarType === "emoji" ? avatarEmoji : null,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        alert(data.error || "登録に失敗しました");
        return;
      }

      const facilityId = data.facility?.id;
      if (typeof facilityId !== "string" || !facilityId) {
        alert("登録は完了しましたが、プロフィールIDを確認できません。施設ホームから設定を続けてください。");
        window.location.replace("/facility/home");
        return;
      }

      setCreatedFacilityId(facilityId);
      alert("基本プロフィールを登録しました。続けて画像・動画を設定できます。");
    } catch (error) {
      console.error("施設プロフィール登録エラー:", error instanceof Error ? error.name : "UnknownError");
      alert("通信エラーが発生しました");
    } finally {
      setLoading(false);
    }
  };

  // =========================
  // 画面
  // =========================
  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 pt-6 pb-10">
        {/* ヘッダー */}
        <header className="mb-6">
          <div className="w-14 h-14 rounded-2xl bg-black text-white flex items-center justify-center text-3xl shadow-sm mb-4">
            🏢
          </div>

          <p className="text-xs font-bold tracking-wider text-gray-400 mb-2">
            施設として登録
          </p>

          <h1 className="text-2xl font-bold text-gray-900 leading-tight">
            施設プロフィール
          </h1>

          <p className="text-sm text-gray-500 mt-2 leading-6">
            演奏者に表示する施設情報を登録してください
            施設の雰囲気や特徴が伝わる情報を入力すると、
            施設に合う演奏者を見つけやすくなります
          </p>
        </header>

        {/* 登録フォーム */}
        {!createdFacilityId ? (
        <form
          onSubmit={handleSubmit}
          className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden"
        >
          <div className="p-5 space-y-6">
            {/* 基本情報 */}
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
                {/* 施設名 */}
                <div>
                  <label className="block text-sm font-bold text-gray-800 mb-2">
                    施設名
                    <span className="text-red-500 ml-1">
                      *
                    </span>
                  </label>

                  <input
                    type="text"
                    value={name}
                    onChange={(e) =>
                      setName(e.target.value)
                    }
                    placeholder="例：○○老人ホーム"
                    className="w-full border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 placeholder:text-gray-400 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100"
                  />
                </div>

                {/* プロフィールアイコン */}
                <div>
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

                {/* 施設種類 */}
                <div>
                  <label className="block text-sm font-bold text-gray-800 mb-2">
                    施設種類
                    <span className="text-red-500 ml-1">
                      *
                    </span>
                  </label>

                  <select
                    value={facilityType}
                    onChange={(e) =>
                      setFacilityType(e.target.value)
                    }
                    className="w-full border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100"
                  >
                    <option value="">
                      選択してください
                    </option>

                    <option value="高齢者施設">
                      高齢者施設
                    </option>

                    <option value="介護施設">
                      介護施設
                    </option>

                    <option value="病院">
                      病院
                    </option>

                    <option value="障害者施設">
                      障害者施設
                    </option>

                    <option value="学校">
                      学校
                    </option>

                    <option value="保育園・幼稚園">
                      保育園・幼稚園
                    </option>

                    <option value="イベント会場">
                      イベント会場
                    </option>

                    <option value="その他">
                      その他
                    </option>
                  </select>
                </div>
              </div>
            </section>

            <div className="border-t border-gray-100" />

            {/* 所在地 */}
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
                  <span className="text-red-500 ml-1">
                    *
                  </span>
                </label>

                <input
                  type="text"
                  value={address}
                  onChange={(e) =>
                    setAddress(e.target.value)
                  }
                  placeholder="例：愛知県名古屋市○○区○○"
                  className="w-full border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 placeholder:text-gray-400 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100"
                />
              </div>
            </section>

            <div className="border-t border-gray-100" />

            {/* 施設紹介 */}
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
                onChange={(e) =>
                  setDescription(e.target.value)
                }
                placeholder="施設の特徴や、演奏を依頼したい理由など"
                rows={5}
                className="w-full resize-none border border-gray-200 rounded-2xl px-4 py-3.5 bg-gray-50 text-gray-900 placeholder:text-gray-400 outline-none transition focus:bg-white focus:border-black focus:ring-2 focus:ring-gray-100 leading-6"
              />

              <p className="text-xs text-gray-400 mt-2 leading-5">
                演奏者が施設の雰囲気をイメージできる写真や説明がおすすめです
              </p>
            </section>
          </div>

          {/* 登録エリア */}
          <div className="bg-gray-50 border-t border-gray-100 p-5">
            <div className="bg-white border border-gray-100 rounded-2xl p-4 mb-4">
              <div className="flex items-start gap-3">
                <span className="text-lg">
                  💡
                </span>

                <div>
                  <p className="text-sm font-bold text-gray-700 mb-1">
                    登録について
                  </p>

                  <p className="text-xs text-gray-500 leading-5">
                    施設名・施設の種類・住所は必須項目です
                    登録後に画像・動画を設定し、その後ホーム画面からオファーを登録できます
                  </p>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-black text-white rounded-2xl py-4 font-bold shadow-sm transition active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  登録中...
                </span>
              ) : (
                "施設プロフィールを登録する"
              )}
            </button>

            <p className="text-center text-xs text-gray-400 mt-3">
              登録後、この画面で画像・動画を設定できます。
            </p>
          </div>
        </form>
        ) : (
          <section className="space-y-4">
            <div className="rounded-2xl border border-green-200 bg-green-50 p-4">
              <h2 className="font-bold text-gray-900">基本プロフィールの登録が完了しました</h2>
              <p className="mt-2 text-sm leading-6 text-gray-700">続けて施設紹介画像やプロフィール動画を設定できます。設定は後からプロフィール編集画面でも変更できます。</p>
            </div>
            <MediaAssetManager scopeType="facility_profile" scopeId={createdFacilityId} title="施設紹介画像" />
            <ProfileVideoManager profileType="facility" profileId={createdFacilityId} />
            <button type="button" onClick={() => window.location.replace("/facility/home")} className="w-full rounded-2xl bg-black py-4 font-bold text-white">設定を終えて施設ホームへ</button>
          </section>
        )}
      </div>
    </main>
  );
}