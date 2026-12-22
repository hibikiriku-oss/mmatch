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

        const idToken = liff.getIDToken();
        if (!idToken) {
          throw new Error("LINEの本人確認情報を取得できません。再ログインしてください。");
        }

        const adminRolesResponse = await fetch("/api/admin/account/roles", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" });
        const adminRoles = adminRolesResponse.ok ? await adminRolesResponse.json().catch(() => ({})) : null;
        if (adminRoles && !cancelled) setIsAdminAccount(true);
        const isAdminFacility = adminRoles?.activeRole === "facility";
        if (adminRoles?.activeRole === "performer") { window.location.replace("/performer/home"); return; }

        const cached = getHomeSession<UserProfile>("facility", idToken);
        if (cached) {
          setProfile(cached.profile);
          void (async () => {
            try {
              const [userResponse, facilityResponse] = await Promise.all([
                fetch("/api/users", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" }),
                fetch("/api/facilities", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" }),
              ]);
              const [userData, facilityData] = await Promise.all([
                userResponse.json().catch(() => ({})),
                facilityResponse.json().catch(() => ({})),
              ]);
              if (userResponse.ok && userData.user && facilityResponse.ok && facilityData.facility && !cancelled) {
                setProfile({
                  ...(userData.user as UserProfile),
                  display_name: facilityData.facility.name ?? null,
                  picture_url: facilityData.facility.picture_url ?? null,
                  avatar_type: facilityData.facility.avatar_type ?? "line",
                  avatar_emoji: facilityData.facility.avatar_emoji ?? null,
                });
              }
            } catch (error) {
              console.error("施設プロフィール表示情報更新エラー:", error);
            }
          })();
          setCoinBalance(cached.coinBalance);
          setAuthLoading(false);
          setCoinLoading(false);

          try {
            const response = await fetch("/api/coins/balance", {
              headers: { Authorization: `Bearer ${idToken}` },
              cache: "no-store",
            });
            if (response.status === 401 || response.status === 404) {
              window.location.replace("/");
              return;
            }
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || "コイン残高の更新に失敗しました");
            const balance = Number(data.coinBalance ?? 0);
            if (!cancelled) setCoinBalance(balance);
            updateHomeCoinBalance("facility", idToken, balance);
          } catch (error) {
            console.error("施設コイン残高更新エラー:", error);
          }
          return;
        }

        const headers = { Authorization: `Bearer ${idToken}` };
        const profileResponse = await fetch("/api/users", { headers, cache: "no-store" });
        if (profileResponse.status === 401 || profileResponse.status === 404) {
          window.location.replace("/");
          return;
        }

        const profileData = await profileResponse.json().catch(() => ({}));
        if (!profileResponse.ok || !profileData.user) {
          throw new Error(profileData.error || "プロフィール情報の取得に失敗しました");
        }

        const user = profileData.user as UserProfile;
        if (user.account_status === "pending_approval") {
          window.location.replace("/lobby");
          return;
        }
        if (user.user_type !== "facility" && !isAdminFacility) {
          if (user.user_type === "performer") {
            window.location.replace("/performer/home");
            return;
          }
          throw new Error("アカウント種別を確認できません");
        }

        const facilityResponse = await fetch("/api/facilities", { headers, cache: "no-store" });
        const facilityData = await facilityResponse.json().catch(() => ({}));
        if (!facilityResponse.ok || !facilityData.facility) {
          throw new Error(facilityData.error || "施設プロフィールを取得できません");
        }

        const normalizedUser: UserProfile = {
          display_name: facilityData.facility.name ?? null,
          picture_url: facilityData.facility.picture_url ?? user.picture_url ?? null,
          avatar_type: facilityData.facility.avatar_type ?? user.avatar_type ?? "line",
          avatar_emoji: facilityData.facility.avatar_emoji ?? user.avatar_emoji ?? null,
          user_type: isAdminFacility ? "facility" : user.user_type,
          account_status: user.account_status,
        };
        if (!cancelled) setProfile(normalizedUser);

        const coinResponse = await fetch("/api/coins/balance", { headers, cache: "no-store" });
        if (coinResponse.status === 401 || coinResponse.status === 404) {
          window.location.replace("/");
          return;
        }
        const coinData = await coinResponse.json().catch(() => ({}));
        if (!coinResponse.ok) {
          throw new Error(coinData.error || "コイン残高の取得に失敗しました");
        }

        const balance = Number(coinData.coinBalance ?? 0);
        setHomeSession("facility", idToken, normalizedUser, balance);
        if (!cancelled) setCoinBalance(balance);
      } catch (error) {
        console.error("施設ホーム情報取得エラー:", error);
        if (!cancelled) {
          setAuthError(error instanceof Error ? error.message : "アカウント情報を確認できませんでした");
        }
      } finally {
        if (!cancelled) {
          setCoinLoading(false);
          setAuthLoading(false);
        }
      }
    }

    void loadUserData();
    return () => {
      cancelled = true;
    };
  }, []);
  const avatarEmoji =
    profile?.avatar_type === "emoji" &&
    profile.avatar_emoji
      ? profile.avatar_emoji
      : "🏢";

  if (authLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
        <p className="text-sm text-gray-500">
          アカウントを確認しています...
        </p>
      </main>
    );
  }

  if (authError || !profile) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
        <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 text-center shadow-sm">
          <p className="text-lg font-bold text-gray-900">
            アカウントを確認できません
          </p>

          <p className="mt-3 text-sm leading-6 text-gray-600">
            {authError ||
              "有効な施設アカウントが見つかりません。"}
          </p>
          {proxyActive && (
            <button
              type="button"
              disabled={proxyStopping}
              onClick={async () => {
                setProxyStopping(true);
                try {
                  const response = await fetch("/api/proxy-operation/stop", { method: "POST", credentials: "same-origin" });
                  const data = await response.json().catch(() => ({}));
                  if (!response.ok) throw new Error(data.error || "代理操作を終了できませんでした");
                  window.location.assign("/admin/coins");
                } catch (error) {
                  window.alert(error instanceof Error ? error.message : "代理操作を終了できませんでした");
                  setProxyStopping(false);
                }
              }}
              className="mt-3 w-full rounded-xl bg-amber-700 px-4 py-3 font-bold text-white disabled:opacity-50"
            >
              {proxyStopping ? "終了中..." : "代理操作を終了"}
            </button>
          )}

          <button
            type="button"
            onClick={() => window.location.replace("/")}
            className="mt-6 w-full rounded-xl bg-blue-600 px-4 py-3 font-bold text-white active:bg-blue-700"
          >
            トップページへ戻る
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto min-h-screen px-4 py-6">
        {isAdminAccount && <button type="button" onClick={() => window.location.assign("/admin/role-select")} className="mb-3 w-full rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800">管理者ロールを切り替える</button>}
        <div className="mb-3 flex min-w-0 items-center gap-2"><div className="min-w-0 flex-1"><AnnouncementTicker /></div><button type="button" onClick={() => router.push("/information?returnTo=facility")} className="shrink-0 rounded-lg px-1 py-0.5 text-blue-700 active:bg-blue-50" aria-label="インフォメーションを開く" title="インフォメーション"><span className="relative inline-flex items-center justify-center text-2xl leading-none"><span aria-hidden="true">💬</span><span aria-hidden="true" className="absolute left-1/2 top-[42%] -translate-x-1/2 -translate-y-1/2 text-[10px] font-extrabold text-white">i</span></span></button></div>
        {proxyActive && (
          <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-bold text-amber-900">管理者による施設アカウント代理操作中</p>
              <button type="button" disabled={proxyStopping} onClick={async () => {
                setProxyStopping(true);
                try {
                  const response = await fetch("/api/proxy-operation/stop", { method: "POST", credentials: "same-origin" });
                  const data = await response.json().catch(() => ({}));
                  if (!response.ok) throw new Error(data.error || "代理操作を終了できませんでした");
                  window.location.assign("/admin/coins");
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