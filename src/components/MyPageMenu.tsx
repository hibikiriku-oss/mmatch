
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import QRCode from "@/components/QRCode";

type AccountRole = "performer" | "facility";

type Props = {
  role: AccountRole;
};

type MenuLink = {
  icon: string;
  title: string;
  description: string;
  href: string;
};

const menuLinks: Record<AccountRole, MenuLink[]> = {
  performer: [
    {
      icon: "👤",
      title: "演奏者プロフィール",
      description: "名前・活動エリア・楽器・ジャンルなどを編集できます。",
      href: "/performer/profile/edit",
    },
    {
      icon: "🎸",
      title: "バンド",
      description: "所属バンドやメンバーを確認・管理できます。",
      href: "/performer/bands",
    },
    {
      icon: "⭐",
      title: "お気に入り",
      description: "お気に入りに登録した施設・演奏者と通知設定を確認できます.",
      href: "/performer/favorites",
    },
    {
      icon: "🎹",
      title: "演奏者を探す",
      description: "他の演奏者を探して、お気に入りに登録できます。",
      href: "/performer/performers",
    },
    {
      icon: "🌟",
      title: "レビュー",
      description: "受け取った評価・レビューを確認できます。",
      href: "/performer/profile/reviews",
    },
    {
      icon: "💬",
      title: "お問い合わせ",
      description: "質問や不具合をご連絡いただけます。",
      href: "/inquiry",
    },
  ],
  facility: [
    {
      icon: "📋",
      title: "マイイベント",
      description: "登録したイベント・演奏依頼と過去の案件を確認できます。",
      href: "/facility/requests",
    },
    {
      icon: "⭐",
      title: "受け取った評価",
      description: "演奏者からの評価とコメントを確認できます。",
      href: "/facility/profile/reviews",
    },
    {
      icon: "🏢",
      title: "施設プロフィール",
      description: "施設名・種類・住所・紹介文などを編集できます。",
      href: "/facility/profile/edit",
    },
    {
      icon: "💬",
      title: "お問い合わせ",
      description: "質問や不具合をご連絡いただけます。",
      href: "/inquiry",
    },
  ],
};

export default function MyPageMenu({ role }: Props) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [memberId, setMemberId] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function verifyAccount() {
      try {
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

        const adminRolesResponse = await fetch("/api/admin/account/roles", {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        const adminRoles = adminRolesResponse.ok
          ? await adminRolesResponse.json().catch(() => null)
          : null;

        const response = await fetch("/api/users", {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        const data = await response.json().catch(() => ({}));

        if (response.status === 401 || response.status === 404) {
          window.location.replace("/");
          return;
        }
        if (!response.ok || !data.user) {
          throw new Error(data.error || "アカウント情報を確認できません");
        }
        if (typeof data.user.member_id === "string") {
          setMemberId(data.user.member_id);
        }
        if (data.user.account_status === "pending_approval") {
          window.location.replace("/lobby");
          return;
        }
        if (adminRoles?.activeRole && adminRoles.activeRole !== role) {
          window.location.replace(
            adminRoles.activeRole === "facility"
              ? "/facility/home"
              : "/performer/home"
          );
          return;
        }
        if (!adminRoles && data.user.user_type !== role) {
          window.location.replace(
            data.user.user_type === "facility"
              ? "/facility/home"
              : "/performer/home"
          );
          return;
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "アカウント確認に失敗しました"
          );
        }
      }
    }

    verifyAccount();
    return () => {
      cancelled = true;
    };
  }, [role]);

  const homePath =
    role === "performer" ? "/performer/home" : "/facility/home";
  const heading = role === "performer" ? "マイページ" : "施設マイページ";

  if (error) {
    return (
      <main className="min-h-screen bg-gray-50 px-4 py-12">
        <div className="mx-auto max-w-md rounded-2xl border border-red-200 bg-white p-5">
          <p className="font-bold text-gray-900">マイページを開けません</p>
          <p className="mt-2 text-sm text-red-600">{error}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 w-full rounded-xl bg-black px-4 py-3 text-sm font-bold text-white"
          >
            再読み込み
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="mx-auto min-h-screen max-w-md px-4 py-6">
        <button
          type="button"
          onClick={() => router.push(homePath)}
          className="mb-5 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold text-gray-700"
        >
          ← ホームへ戻る
        </button>

        <header>
          <h1 className="mt-1 text-2xl font-bold text-gray-900">{heading}</h1>
          <p className="mt-2 text-sm leading-6 text-gray-600">
            プロフィールやアカウントに関する情報を管理できます。
          </p>
        </header>

        <section className="mt-6 space-y-3">
          {menuLinks[role].map((item) => (
            <button
              key={item.href}
              type="button"
              onClick={() => {
                const href = role === "performer" && item.href === "/performer/profile/edit"
                  ? "/performer/profile/edit?returnTo=mypage"
                  : role === "performer" && item.href === "/performer/profile/reviews"
                    ? "/performer/profile/reviews?returnTo=mypage"
                    : item.href === "/inquiry"
                      ? `/inquiry?returnTo=${role}`
                      : item.href;
                router.push(href);
              }}
              className="flex w-full items-center gap-3 rounded-2xl border border-gray-200 bg-white p-4 text-left shadow-sm transition active:bg-gray-50"
            >
              <span
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gray-100 text-xl"
                aria-hidden="true"
              >
                {item.icon}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-bold text-gray-900">
                  {item.title}
                </span>
                <span className="mt-1 block text-xs leading-5 text-gray-500">
                  {item.description}
                </span>
              </span>
              <span className="text-xl text-gray-400" aria-hidden="true">
                →
              </span>
            </button>
          ))}
        </section>

        {memberId && (
          <section className="mt-6 rounded-2xl border border-gray-200 bg-white p-4">
            <p className="text-xs font-semibold text-gray-500">あなたのメンバーID</p>
            <p className="mt-1 break-all text-xl font-bold tracking-wider text-gray-900">{memberId}</p>
            <p className="mt-1 text-xs text-gray-500">お問い合わせや招待・優待などで使用する識別番号です。</p>
            {process.env.NEXT_PUBLIC_LIFF_ID && (
              <div className="mt-5 border-t border-gray-100 pt-4 text-center">
                <p className="font-bold text-gray-900">友達をMMatchに招待</p>
                <p className="mt-1 text-xs leading-5 text-gray-500">このQRコードから新規登録すると、あなたの紹介として登録されます。紹介特典は管理者の登録承認後に付与されます。</p>
                <div className="mt-3 flex justify-center">
                  <QRCode
                    value={`https://miniapp.line.me/${process.env.NEXT_PUBLIC_LIFF_ID}?ref=${encodeURIComponent(memberId)}`}
                    size={220}
                    label="MMatchメンバー招待QRコード"
                  />
                </div>
              </div>
            )}
          </section>
        )}

        <section className="mt-6 rounded-2xl border border-gray-200 bg-white p-4">
          <p className="font-bold text-gray-900">退会について</p>
          <p className="mt-1 text-xs leading-5 text-gray-500">
            退会手続きはプロフィール編集画面の下部から行えます。内容を確認してからお手続きください。
          </p>
          <button
            type="button"
            onClick={() =>
              router.push(
                role === "performer"
                  ? "/performer/profile/edit?returnTo=mypage"
                  : "/facility/profile/edit"
              )
            }
            className="mt-3 text-sm font-bold text-blue-700 underline underline-offset-2"
          >
            退会手続きへ
          </button>
        </section>

        <p className="mt-10 text-center text-xs text-gray-400">
          演奏者と施設をつなぐ、演奏マッチング
        </p>
      </div>
    </main>
  );
}
