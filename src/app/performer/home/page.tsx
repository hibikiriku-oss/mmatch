
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import AnnouncementTicker from "@/components/AnnouncementTicker";
import LegalFooter from "@/components/LegalFooter";
import {
  getHomeSession,
  setHomeSession,
  updateHomeCoinBalance,
} from "@/lib/home-session-cache";

type MenuKey = "home" | "offers" | "matches" | "recruit" | "other";

type MenuItem = {
  icon: string;
  title: string;
  description: string;
  path: string;
};

type UserProfile = {
  display_name: string | null;
  picture_url: string | null;
  avatar_type: "line" | "emoji" | "media";
  avatar_emoji: string | null;
  user_type: "performer" | "facility";
  account_status: "active" | "pending_approval";
};

const menuConfig: Record<
  Exclude<MenuKey, "home">,
  {
    icon: string;
    title: string;
    description: string;
    items: MenuItem[];
  }
> = {
  offers: {
    icon: "🔎",
    title: "各種オファー",
    description: "演奏やイベントなどの依頼内容を確認できます",
    items: [
      {
        icon: "🗺️",
        title: "地図から探す",
        description: "演奏依頼・イベント・レッスン・ライブなどを地図から探せます",
        path: "/performer/map",
      },
      {
        icon: "🎤",
        title: "ライブ観覧",
        description: "バンドや演奏者が主催するライブを探して観覧できます",
        path: "/performer/live-events?mode=discover",
      },
      {
        icon: "🎹",
        title: "レッスン受講",
        description: "開催中のレッスンを探して参加できます",
        path: "/performer/lesson?mode=others",
      },
      {
        icon: "🏠",
        title: "レンタル",
        description: "レンタルできる施設・場所・楽器などを探せます",
        path: "/performer/requests?type=rental",
      },
    ],
  },
  matches: {
    icon: "🎉",
    title: "マッチング",
    description: "成立した出演の予定と進行状況を確認できます",
    items: [
      {
        icon: "📅",
        title: "マッチングを確認する",
        description: "演奏予定・完了した演奏・キャンセル済みの案件を確認できます",
        path: "/performer/matches",
      },
    ],
  },
  recruit: {
    icon: "📣",
    title: "募集する",
    description: "ライブの集客やレッスンの生徒を募集できます",
    items: [
      {
        icon: "🎤",
        title: "ライブ集客",
        description: "ライブを主催して観客を募集できます",
        path: "/performer/live-events?mode=host",
      },
      {
        icon: "👨‍🏫",
        title: "レッスン生徒募集",
        description: "レッスンを開催して生徒を募集できます",
        path: "/performer/lesson?mode=mine",
      },
      {
        icon: "📚",
        title: "マイイベント",
        description: "主催・参加したイベントや活動履歴を確認できます",
        path: "/performer/my-events",
      },
    ],
  },
  other: {
    icon: "⚙️",
    title: "その他の機能",
    description: "プロフィールの編集やお問い合わせはこちらから利用できます",
    items: [
      {
        icon: "👤",
        title: "演奏者情報を編集",
        description: "プロフィールを編集できます",
        path: "/performer/profile/edit",
      },
      {
        icon: "💬",
        title: "お問い合わせ",
        description: "質問や不具合を報告できます",
        path: "/inquiry",
      },
    ],
  },
};

const mainMenus: Array<{
  key: "offers" | "matches" | "recruit";
  icon: string;
  title: string;
  description: string;
  style: string;
}> = [
  {
    key: "offers",
    icon: "🔎",
    title: "各種オファー",
    description: "演奏やイベントなどの依頼内容を確認できます",
    style: "border-blue-200 bg-blue-50 active:bg-blue-100",
  },
  {
    key: "matches",
    icon: "🎉",
    title: "マッチング",
    description: "演奏予定や進行状況を確認できます",
    style: "border-emerald-200 bg-emerald-50 active:bg-emerald-100",
  },
  {
    key: "recruit",
    icon: "📣",
    title: "募集する",
    description: "ライブの観客やレッスンの生徒を募集できます",
    style: "border-purple-200 bg-purple-50 active:bg-purple-100",
  },
];

export default function PerformerHomePage() {
  const router = useRouter();

  useEffect(() => {
    router.prefetch("/performer/matches");
  }, [router]);

  const [menu, setMenu] = useState<MenuKey>("home");

  useEffect(() => {
    const requestedMenu = new URLSearchParams(window.location.search).get("menu");
    const validMenus: MenuKey[] = ["home", "offers", "matches", "recruit", "other"];

    if (requestedMenu && validMenus.includes(requestedMenu as MenuKey)) {
      setMenu(requestedMenu as MenuKey);
    }
  }, []);

  const [coinBalance, setCoinBalance] = useState<number | null>(null);
  const [coinLoading, setCoinLoading] = useState(true);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isAdminAccount, setIsAdminAccount] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function loadUserData() {
      try {
        const sessionResponse = await fetch(
          "/api/proxy-operation/session",
          {
            cache: "no-store",
            credentials: "same-origin",
          }
        );

        const sessionData = await sessionResponse.json().catch(() => ({}));

        if (!sessionResponse.ok) {
          throw new Error(
            sessionData.error || "代理操作状態を確認できませんでした"
          );
        }

        if (sessionData.active) {
          if (sessionData.role !== "performer") {
            throw new Error(
              "演奏者アカウント用の代理セッションではありません"
            );
          }

          const [profileResponse, coinResponse, performerResponse] =
            await Promise.all([
              fetch("/api/users", {
                cache: "no-store",
                credentials: "same-origin",
              }),
              fetch("/api/coins/balance", {
                cache: "no-store",
                credentials: "same-origin",
              }),
              fetch("/api/performers/profile", {
                cache: "no-store",
                credentials: "same-origin",
              }),
            ]);

          const [profileData, coinData, performerData] = await Promise.all([
            profileResponse.json().catch(() => ({})),
            coinResponse.json().catch(() => ({})),
            performerResponse.json().catch(() => ({})),
          ]);

          if (!profileResponse.ok || !profileData.user) {
            throw new Error(
              profileData.error || "代理対象のプロフィールを取得できません"
            );
          }

          if (
            profileData.user.user_type !== "performer" ||
            profileData.user.account_status !== "active"
          ) {
            throw new Error(
              "代理対象の演奏者アカウントを確認できません"
            );
          }

          if (!coinResponse.ok) {
            throw new Error(
              coinData.error || "コイン残高を取得できません"
            );
          }

          if (!performerResponse.ok || !performerData.performer) {
            throw new Error(
              performerData.error || "演奏者プロフィールを取得できません"
            );
          }

          if (!cancelled) {
            setProfile({
              ...(profileData.user as UserProfile),
              display_name: performerData.performer.name ?? null,
              user_type: "performer",
            });
            setCoinBalance(Number(coinData.coinBalance ?? 0));
          }

          return;
        }

        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error("LINEログインの設定がありません");
        }

        await liff.init({
          liffId,
          withLoginOnExternalBrowser: true,
        });

        if (!liff.isLoggedIn()) {
          liff.login();
          return;
        }

        const accessToken = liff.getAccessToken();

        if (!accessToken) {
          throw new Error(
            "LINEのアクセストークンを取得できません。再ログインしてください。"
          );
        }

        const idToken = liff.getIDToken();
        const adminRolesResponse = idToken ? await fetch("/api/admin/account/roles", { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store" }) : null;
        const adminRoles = adminRolesResponse?.ok ? await adminRolesResponse.json().catch(() => ({})) : null;
        if (adminRoles && !cancelled) setIsAdminAccount(true);
        const isAdminPerformer = adminRoles?.activeRole === "performer";
        if (adminRoles?.activeRole === "facility") { window.location.replace("/facility/home"); return; }

        const cached = getHomeSession<UserProfile>(
          "performer",
          accessToken
        );

        if (cached) {
          if (!cancelled) {
            setProfile(cached.profile);
            setCoinBalance(cached.coinBalance);
            setAuthLoading(false);
            setCoinLoading(false);
          }

          void (async () => {
            try {
              const [userResponse, performerResponse] = await Promise.all([
                fetch("/api/users", { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" }),
                fetch("/api/performers/profile", { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" }),
              ]);
              const [userData, performerData] = await Promise.all([
                userResponse.json().catch(() => ({})),
                performerResponse.json().catch(() => ({})),
              ]);
              if (userResponse.ok && userData.user && performerResponse.ok && performerData.performer && !cancelled) {
                setProfile({
                  ...(userData.user as UserProfile),
                  display_name: performerData.performer.name ?? null,
                  user_type: "performer",
                });
              }
            } catch (error) {
              console.error("演奏者プロフィール表示情報更新エラー:", error);
            }
          })();

          const refreshBalance = async () => {
            try {
              const response = await fetch("/api/coins/balance", {
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                },
                cache: "no-store",
              });

              if (response.status === 401 || response.status === 404) {
                window.location.replace("/");
                return;
              }

              const data = await response.json().catch(() => ({}));

              if (!response.ok) {
                throw new Error(
                  data.error || "コイン残高の更新に失敗しました"
                );
              }

              const balance = Number(data.coinBalance ?? 0);

              if (!cancelled) {
                setCoinBalance(balance);
              }

              updateHomeCoinBalance(
                "performer",
                accessToken,
                balance
              );
            } catch (error) {
              console.error("コイン残高更新エラー:", error);
            }
          };

          void refreshBalance();
          return;
        }

        const headers = {
          Authorization: `Bearer ${accessToken}`,
        };

        const profileResponse = await fetch("/api/users", {
          headers,
          cache: "no-store",
        });

        if (
          profileResponse.status === 401 ||
          profileResponse.status === 404
        ) {
          window.location.replace("/");
          return;
        }

        const profileData = await profileResponse.json().catch(() => ({}));

        if (!profileResponse.ok || !profileData.user) {
          throw new Error(
            profileData.error || "ユーザー情報を確認できません"
          );
        }

        if (profileData.user.account_status === "pending_approval") {
          window.location.replace("/lobby");
          return;
        }

        if (profileData.user.user_type !== "performer" && !isAdminPerformer) {
          if (profileData.user.user_type === "facility") {
            window.location.replace("/facility/home");
            return;
          }

          throw new Error("アカウント種別を確認できません");
        }

        const performerResponse = await fetch(
          "/api/performers/profile",
          {
            headers,
            cache: "no-store",
          }
        );

        if (performerResponse.status === 404) {
          window.location.replace("/performer");
          return;
        }

        const performerData = await performerResponse.json().catch(() => ({}));
        if (!performerResponse.ok || !performerData.performer) {
          throw new Error(
            performerData.error || "演奏者プロフィールを確認できません"
          );
        }

        const user = {
          ...(profileData.user as UserProfile),
          display_name: performerData.performer?.name ?? null,
          user_type: isAdminPerformer ? "performer" as const : profileData.user.user_type,
        };

        if (!cancelled) {
          setProfile(user);
        }

        const coinResponse = await fetch("/api/coins/balance", {
          headers,
          cache: "no-store",
        });

        if (
          coinResponse.status === 401 ||
          coinResponse.status === 404
        ) {
          window.location.replace("/");
          return;
        }

        const coinData = await coinResponse.json().catch(() => ({}));

        if (!coinResponse.ok) {
          throw new Error(
            coinData.error || "コイン残高の取得に失敗しました"
          );
        }

        const balance = Number(coinData.coinBalance ?? 0);

        setHomeSession("performer", accessToken, user, balance);

        if (!cancelled) {
          setCoinBalance(balance);
        }
      } catch (error) {
        console.error("ユーザー情報取得エラー:", error);

        if (!cancelled) {
          setAuthError(
            error instanceof Error
              ? error.message
              : "アカウント情報を確認できませんでした"
          );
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

  const openMenu = (selected: Exclude<MenuKey, "home">) => {
    setMenu(selected);

    const url = new URL(window.location.href);
    url.searchParams.set("menu", selected);
    window.history.replaceState(null, "", url);

    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const avatarEmoji =
    profile?.avatar_type === "emoji" && profile.avatar_emoji
      ? profile.avatar_emoji
      : null;

  const avatarPicture =
    profile?.avatar_type !== "emoji"
      ? profile?.picture_url
      : null;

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
            {authError || "有効な演奏者アカウントが見つかりません。"}
          </p>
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
      <div className="mx-auto min-h-screen max-w-md px-4 py-6">
        {isAdminAccount && <button type="button" onClick={() => window.location.assign("/admin/role-select")} className="mb-3 w-full rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800">管理者ロールを切り替える</button>}
        <div className="mb-3 flex min-w-0 items-center gap-2"><div className="min-w-0 flex-1"><AnnouncementTicker /></div><button type="button" onClick={() => router.push("/information?returnTo=performer")} className="shrink-0 rounded-lg px-1 py-0.5 text-blue-700 active:bg-blue-50" aria-label="インフォメーションを開く" title="インフォメーション"><span className="relative inline-flex items-center justify-center text-2xl leading-none"><span aria-hidden="true">💬</span><span aria-hidden="true" className="absolute left-1/2 top-[42%] -translate-x-1/2 -translate-y-1/2 text-[10px] font-extrabold text-white">i</span></span></button></div>

        <header className="pt-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              {menu !== "home" && (
                <button
                  type="button"
                  onClick={() => setMenu("home")}
                  className="mb-4 text-sm font-bold text-gray-500"
                >
                  ← ホームへ戻る
                </button>
              )}

              <div className="mt-2 flex items-center gap-2">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-gray-200 bg-white shadow-sm">
                  {avatarEmoji ? (
                    <span
                      className="text-3xl"
                      aria-label="プロフィールアイコン"
                    >
                      {avatarEmoji}
                    </span>
                  ) : avatarPicture ? (
                    <img
                      src={avatarPicture}
                      alt="プロフィール画像"
                      className="h-full w-full object-cover"
                      onError={(event) => {
                        event.currentTarget.style.display = "none";
                      }}
                    />
                  ) : (
                    <span className="text-3xl">🎸</span>
                  )}
                </div>

                <h1 className="whitespace-nowrap text-lg font-bold text-gray-900 sm:text-xl">
                  {menu === "home"
                    ? "演奏者ホーム"
                    : `${menuConfig[menu].icon} ${menuConfig[menu].title}`}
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
            {menu === "home"
              ? "利用したい機能を選んでください。"
              : menuConfig[menu].description}
          </p>
        </header>

        {menu === "home" ? (
          <>
            <section className="mt-7 space-y-3">
              {mainMenus.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    if (item.key === "matches") {
                      router.push("/performer/matches");
                    } else {
                      openMenu(item.key);
                    }
                  }}
                  className={`w-full rounded-2xl border px-5 py-5 text-left shadow-sm transition active:scale-[0.99] ${item.style}`}
                >
                  <div className="flex items-center gap-4">
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white text-2xl">
                      {item.icon}
                    </span>

                    <div className="min-w-0 flex-1">
                      <p className="text-lg font-bold text-gray-900">
                        {item.title}
                      </p>
                      <p className="mt-1 text-sm leading-5 text-gray-600">
                        {item.description}
                      </p>
                    </div>

                    <span
                      className="text-xl text-gray-400"
                      aria-hidden="true"
                    >
                      →
                    </span>
                  </div>
                </button>
              ))}
            </section>

            <button
              type="button"
              onClick={() => router.push("/performer/calendar")}
              className="mt-4 w-full rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-left shadow-sm transition active:bg-emerald-100"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white text-2xl">
                  📅
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-bold text-gray-900">
                    予定カレンダー
                  </span>
                  <span className="mt-1 block text-sm text-gray-600">
                    ライブ・成立した演奏予定を月ごとに確認
                  </span>
                </span>
                <span className="text-xl text-gray-400" aria-hidden="true">
                  →
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => router.push("/performer/mypage")}
              className="mt-4 w-full rounded-2xl border border-gray-200 bg-white px-5 py-4 text-left shadow-sm transition active:bg-gray-50"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gray-50 text-2xl">
                  👤
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-bold text-gray-900">
                    マイページ
                  </span>
                  <span className="mt-1 block text-sm text-gray-600">
                    自分の情報やバンドを管理します
                  </span>
                </span>
                <span className="text-xl text-gray-400" aria-hidden="true">
                  →
                </span>
              </div>
            </button>
          </>
        ) : (
          <section className="mt-7 space-y-3">
            {menu === "offers" ? (
              <div className="space-y-3">
                <button type="button" onClick={() => router.push("/performer/requests?type=performance")}
                  className="w-full rounded-2xl border border-blue-200 bg-blue-50 px-5 py-5 text-left shadow-sm active:bg-blue-100">
                  <p className="font-bold text-gray-900">オファーを探す</p>
                  <p className="mt-1 text-sm text-gray-600">演奏やイベントなどの依頼内容を確認できます</p>
                </button>
                {menuConfig["offers"].items.map((item) => (
                  <button key={`${item.title}-${item.path}`} type="button" onClick={() => router.push(item.path)}
                    className="w-full rounded-2xl border border-gray-200 bg-white px-5 py-4 text-left shadow-sm active:bg-gray-50">
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gray-100 text-xl">{item.icon}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-bold text-gray-900">{item.title}</span>
                        <span className="mt-1 block text-sm leading-5 text-gray-500">{item.description}</span>
                      </span>
                      <span className="text-xl text-gray-400" aria-hidden="true">→</span>
                    </div>
                  </button>
                ))}
              </div>
            ) : menuConfig[menu].items.map((item) => (
              <button
                key={`${item.title}-${item.path}`}
                type="button"
                onClick={() => router.push(item.path)}
                className="w-full rounded-2xl border border-gray-200 bg-white px-5 py-5 text-left shadow-sm transition active:bg-gray-50"
              >
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gray-100 text-xl">
                    {item.icon}
                  </span>

                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-gray-900">{item.title}</p>
                    <p className="mt-1 text-sm leading-5 text-gray-500">
                      {item.description}
                    </p>
                  </div>

                  <span
                    className="text-xl text-gray-400"
                    aria-hidden="true"
                  >
                    →
                  </span>
                </div>
              </button>
            ))}

            <button
              type="button"
              onClick={() => setMenu("home")}
              className="mt-3 w-full rounded-2xl border border-gray-200 bg-white px-5 py-4 text-sm font-bold text-gray-600 active:bg-gray-50"
            >
              ← ホームに戻る
            </button>
          </section>
        )}

        <p className="mt-10 text-center text-xs text-gray-400">
          あなたの演奏を、必要としている場所へ。
        </p>
        <LegalFooter />
      </div>
    </main>
  );
}
