"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import AnnouncementTicker from "@/components/AnnouncementTicker";
import LegalFooter from "@/components/LegalFooter";
import { getHomeSession, setHomeSession, updateHomeCoinBalance } from "@/lib/home-session-cache";

type UserProfile = {
  display_name: string | null;
  picture_url: string | null;
  avatar_type: "line" | "emoji" | "media";
  avatar_emoji: string | null;
  user_type: "performer" | "facility";
  account_status: "active" | "pending_approval";
};

export default function FacilityHomePage() {
  const router = useRouter();

  const [coinBalance, setCoinBalance] = useState<number | null>(null);
  const [coinLoading, setCoinLoading] = useState(true);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [proxyActive, setProxyActive] = useState(false);
  const [proxyStopping, setProxyStopping] = useState(false);
  const [isAdminAccount, setIsAdminAccount] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function loadUserData() {
      try {
        const sessionResponse = await fetch("/api/proxy-operation/session", { cache: "no-store", credentials: "same-origin" });
        const sessionData = await sessionResponse.json().catch(() => ({}));
        if (!sessionResponse.ok) throw new Error(sessionData.error || "代理操作状態を確認できませんでした");
        if (sessionData.active) {
          if (!cancelled) setProxyActive(true);
          if (sessionData.role !== "facility") throw new Error("施設アカウント用の代理セッションではありません");
          const [profileResponse, coinResponse, facilityResponse] = await Promise.all([
            fetch("/api/users", { cache: "no-store", credentials: "same-origin" }),
            fetch("/api/coins/balance", { cache: "no-store", credentials: "same-origin" }),
            fetch("/api/facilities", { cache: "no-store", credentials: "same-origin" }),
          ]);
          const [profileData, coinData, facilityData] = await Promise.all([
            profileResponse.json().catch(() => ({})),
            coinResponse.json().catch(() => ({})),
            facilityResponse.json().catch(() => ({})),
          ]);
          if (!profileResponse.ok || !profileData.user) throw new Error(profileData.error || "代理対象のプロフィールを取得できません");
          if (profileData.user.user_type !== "facility" || profileData.user.account_status !== "active") throw new Error("代理対象の施設アカウントを確認できません");
          if (!coinResponse.ok) throw new Error(coinData.error || "コイン残高を取得できません");
          if (!facilityResponse.ok || !facilityData.facility) throw new Error(facilityData.error || "施設プロフィールを取得できません");
          if (!cancelled) {
            setProfile({
              ...(profileData.user as UserProfile),
              display_name: facilityData.facility.name ?? null,
              picture_url: facilityData.facility.picture_url ?? null,
              avatar_type: facilityData.facility.avatar_type ?? "line",
              avatar_emoji: facilityData.facility.avatar_emoji ?? null,
            });
            setCoinBalance(Number(coinData.coinBalance ?? 0));
            setProxyActive(true);
          }
          return;
        }

        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
        if (!liffId) throw new Error("LINEログインの設定がありません");

        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const accessToken = liff.getAccessToken();
        if (!accessToken) {
          throw new Error("LINEのアクセストークンを取得できません。再ログインしてください。");
        }
        const bootstrapResponse = await fetch("/api/home/bootstrap", {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: "no-store",
        });
        if (bootstrapResponse.status === 401 || bootstrapResponse.status === 404) {
          window.location.replace("/");
          return;
        }
        const bootstrapData = await bootstrapResponse.json().catch(() => ({}));
        if (!bootstrapResponse.ok || !bootstrapData.user) {
          throw new Error(bootstrapData.error || "アカウント情報を取得できません");
        }
        if (bootstrapData.user.account_status === "pending_approval") {
          window.location.replace("/lobby");
          return;
        }
        if (bootstrapData.role !== "facility") {
          if (bootstrapData.role === "performer" || bootstrapData.role === "facility") {
            window.location.replace(`/${bootstrapData.role}/home`);
            return;
          }
          throw new Error("アカウント種別を確認できません");
        }
        if (!bootstrapData.facility) {
          throw new Error("施設プロフィールを取得できません");
        }
        const normalizedUser: UserProfile = {
          ...(bootstrapData.user as UserProfile),
          display_name: bootstrapData.facility.name ?? null,
          user_type: "facility",
        };
        if (!cancelled) {
          setProfile(normalizedUser);
          setCoinBalance(Number(bootstrapData.coinBalance ?? 0));
          setIsAdminAccount(Boolean(bootstrapData.isAdminAccount));
        }
        setHomeSession("facility", accessToken, normalizedUser, Number(bootstrapData.coinBalance ?? 0));
      } catch (error) {
                  window.alert(error instanceof Error ? error.message : "代理操作を終了できませんでした");
                  setProxyStopping(false);
                }
              }} className="shrink-0 rounded-lg bg-amber-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
                {proxyStopping ? "終了中..." : "代理操作を終了"}
              </button>
            </div>
          </div>
        )}

        {/* ヘッダー */}
        <header className="pt-2 pb-6">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="mt-2 flex items-center gap-2">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-gray-200 bg-white shadow-sm">
                  {profile.avatar_type === "emoji" ? (
                    <span className="text-3xl" aria-label="プロフィールアイコン">
                      {avatarEmoji}
                    </span>
                  ) : profile.picture_url ? (
                    <img
                      src={profile.picture_url}
                      alt="プロフィール画像"
                      className="h-full w-full object-cover"
                      onError={(event) => {
                        event.currentTarget.style.display = "none";
                      }}
                    />
                  ) : (
                    <span className="text-3xl">🏢</span>
                  )}
                </div>
                <h1 className="whitespace-nowrap text-lg font-bold text-gray-900 sm:text-xl">
                  施設ホーム
                </h1>
              </div>

              {profile.display_name && (
                <p className="mt-2 text-sm text-gray-600">
                  {profile.display_name} さん
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button type="button" onClick={() => router.push("/coins/history")} className="rounded-full border border-amber-200 bg-white px-3 py-2 text-sm font-bold text-amber-600 shadow-sm active:bg-amber-50" aria-label="コイン履歴を開く">
                🪙{" "}{coinLoading ? "..." : (coinBalance ?? 0).toLocaleString()}コイン
              </button>
            </div>
          </div>

          <p className="mt-3 text-sm leading-6 text-gray-600">
            演奏者の検索やオファー、マッチングの管理ができます
          </p>
        </header>

        {/* メインアクション */}
        <section>
          <p className="text-sm font-bold text-gray-700 mb-3">
            メインメニュー
          </p>

          <div className="space-y-3">
            <button
              type="button"
              onClick={() =>
                router.push("/facility/performers")
              }
              className="w-full bg-black text-white rounded-2xl p-5 text-left shadow-sm active:scale-[0.99] transition"
            >
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-lg font-bold">
                    🎹 演奏者を探す
                  </div>

                  <p className="text-sm text-gray-300 mt-1">
                    条件に合う演奏者を探して依頼できます
                  </p>
                </div>

                <span className="text-xl ml-3">
                  →
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                router.push("/facility/request?returnTo=%2Ffacility%2Fhome")
              }
              className="w-full bg-white border border-gray-200 rounded-2xl p-5 text-left shadow-sm active:scale-[0.99] transition"
            >
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-lg font-bold text-gray-900">
                    🎵 オファーを登録する
                  </div>

                  <p className="text-sm text-gray-500 mt-1">
                    演奏してほしい内容を登録できます
                  </p>
                </div>

                <span className="text-xl text-gray-400 ml-3">
                  →
                </span>
              </div>
            </button>
          </div>
        </section>

        {/* 管理メニュー */}
        <section className="mt-8">
          <p className="text-sm font-bold text-gray-700 mb-3">
            管理メニュー
          </p>

          <div className="grid grid-cols-2 gap-3">
            {/* 自分の依頼 */}
            <button
              type="button"
              onClick={() =>
                router.push("/facility/requests")
              }
              className="bg-white border border-gray-200 rounded-2xl p-4 text-left shadow-sm active:scale-[0.99] transition"
            >
              <div className="text-2xl">
                📋
              </div>

              <div className="font-bold text-gray-900 mt-3">
                自分の依頼
              </div>

              <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                登録した依頼内容を管理できます
              </p>
            </button>

            {/* マッチング */}
            <button
              type="button"
              onClick={() =>
                router.push("/facility/matches")
              }
              className="bg-white border border-gray-200 rounded-2xl p-4 text-left shadow-sm active:scale-[0.99] transition"
            >
              <div className="text-2xl">
                🎉
              </div>

              <div className="font-bold text-gray-900 mt-3">
                マッチング
              </div>

              <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                マッチングが成立した案件を確認できます
              </p>
            </button>

            {/* お気に入り */}
            <button
              type="button"
              onClick={() =>
                router.push("/facility/favorites")
              }
              className="bg-white border border-gray-200 rounded-2xl p-4 text-left shadow-sm active:scale-[0.99] transition"
            >
              <div className="text-2xl">
                ⭐
              </div>

              <div className="font-bold text-gray-900 mt-3">
                お気に入り
              </div>

              <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                気になる演奏者を確認できます
              </p>
            </button>

            {/* マイページ */}
            <button
              type="button"
              onClick={() =>
                router.push("/facility/mypage")
              }
              className="bg-white border border-gray-200 rounded-2xl p-4 text-left shadow-sm active:scale-[0.99] transition"
            >
              <div className="text-2xl">
                🏢
              </div>

              <div className="font-bold text-gray-900 mt-3">
                マイページ
              </div>

              <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                プロフィール・コイン・お問い合わせ・退会手続き
              </p>
            </button>
          </div>
        </section>

        {/* お問い合わせ：一番下 */}
        <section className="mt-4">
          <button
            type="button"
            onClick={() => router.push("/inquiry")}
            className="w-full bg-white border border-gray-200 rounded-2xl p-4 text-left shadow-sm active:scale-[0.99] transition"
          >
            <div className="flex items-center gap-3">
              <div className="text-2xl">
                💬
              </div>

              <div>
                <div className="font-bold text-gray-900">
                  お問い合わせ
                </div>

                <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                  ご質問・不具合の報告
                </p>
              </div>

              <span className="ml-auto text-gray-400">
                →
              </span>
            </div>
          </button>
        </section>

        {/* フッター */}
        <p className="pt-10 text-center text-xs text-gray-400">
          演奏者と施設をつなぐ、演奏マッチング
        </p>
        <LegalFooter />
      </div>
    </main>
  );
}