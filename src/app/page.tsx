"use client";

import { useEffect, useState } from "react";
import liff from "@line/liff";
import LegalFooter from "@/components/LegalFooter";

type LineProfile = {
  userId: string;
  displayName: string;
  pictureUrl?: string;
};

type UserType = "performer" | "facility";

type RegisteredUser = {
  id: string;
  user_type: UserType;
  account_status: "active" | "pending_approval";
};

// LIFF SDKが返すIDトークンをそのまま使用し、有効期限の独自判定は行わない。
// トークンの有効性・期限はAPI側でも検証する。トークン自体はログへ出力しない。
const ID_TOKEN_REFRESH_GUARD = "mmatch:liff-id-token-refresh";

function getValidLiffIdToken(): string | null {
  const idToken = liff.getIDToken();

  if (idToken) {
    window.sessionStorage.removeItem(ID_TOKEN_REFRESH_GUARD);
    return idToken;
  }

  // LIFF初期化後も未ログインなら、外部ブラウザではログインへ進む。
  // withLoginOnExternalBrowser による自動ログインと重ねて logout/login は行わない。
  if (!liff.isLoggedIn() && !liff.isInClient()) {
    if (window.sessionStorage.getItem(ID_TOKEN_REFRESH_GUARD) === "1") {
      throw new Error(
        "LINEログインを完了できませんでした。画面を閉じて、QRコードからもう一度開いてください。"
      );
    }

    window.sessionStorage.setItem(ID_TOKEN_REFRESH_GUARD, "1");
    liff.login({
      redirectUri: `${window.location.origin}${window.location.pathname}${window.location.search}`,
    });
    return null;
  }

  // ログイン済みなのにIDトークンがない場合、logoutで状態を壊さず原因を明示する。
  throw new Error(
    "LINEの本人確認情報を取得できませんでした。LINEアプリを閉じて、もう一度開いてください。"
  );
}

function forceLiffReauthentication(): void {
  // サーバーが401を返した場合は、ローカルのexp表示にかかわらず認証情報を更新する。
  // 同一セッションでの再認証は1回に制限し、ループを防ぐ。
  if (window.sessionStorage.getItem(ID_TOKEN_REFRESH_GUARD) === "1") {
    throw new Error(
      "LINEの本人確認を更新できませんでした。LINEアプリを閉じて、もう一度開いてください。"
    );
  }

  window.sessionStorage.setItem(ID_TOKEN_REFRESH_GUARD, "1");

  if (liff.isInClient()) {
    window.location.reload();
    return;
  }

  if (liff.isLoggedIn()) {
    liff.logout();
  }

  liff.login({
    redirectUri: `${window.location.origin}${window.location.pathname}${window.location.search}`,
  });
}

export default function Home() {
  const [profile, setProfile] = useState<LineProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [registering, setRegistering] = useState(false);
  const [error, setError] = useState("");
  const [diagnosticStage, setDiagnosticStage] = useState("起動処理を開始しています");

  useEffect(() => {
    let cancelled = false;

    async function initLiff() {
      try {
        setDiagnosticStage("LIFF設定を確認しています");
        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error("NEXT_PUBLIC_LIFF_ID が設定されていません。");
        }

        // 自動ログインは無効にし、初期化完了後の getValidLiffIdToken() から
        // 外部ブラウザのログインを1回だけ開始する（二重ログイン防止）。
        setDiagnosticStage("LIFFとの接続を初期化しています");
        await liff.init({ liffId });

        if (cancelled) return;

        // LINEの通常アプリ内ブラウザでエンドポイントURLを直接開いた場合は、
        // LIFFブラウザではないため、対応するLIFF URLへ切り替えて起動する。
        // LIFFブラウザ内では isInClient() が true なので、この転送は行わない。
        setDiagnosticStage("LINE内ブラウザかどうか確認しています");
        const isLineAppBrowser = /Line\//i.test(navigator.userAgent);
        if (!liff.isInClient() && isLineAppBrowser) {
          setDiagnosticStage("LINEミニアプリへ移動しています");
          window.location.replace(`https://miniapp.line.me/${liffId}${window.location.search}`);
          return;
        }

        setDiagnosticStage("LINEの本人確認情報を確認しています");
        const idToken = getValidLiffIdToken();
        if (!idToken) return;

        // 同日QRから起動した場合は、通常のホーム画面遷移より先に参加確認へ進む。
        const qrToken = new URLSearchParams(window.location.search).get("qr");
        if (qrToken && /^[0-9a-f]{48}$/i.test(qrToken)) {
          window.location.replace(`/qr/${encodeURIComponent(qrToken)}`);
          return;
        }

        // 管理者は一般ユーザーの単一 user_type ではなく、専用ロール選択画面へ進む。
        setDiagnosticStage("管理者権限を確認しています");
        const adminRoleResponse = await fetch("/api/admin/account/roles", {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: "no-store",
        });
        if (cancelled) return;
        if (adminRoleResponse.ok) {
          window.location.replace("/admin/role-select");
          return;
        }

        if (adminRoleResponse.status === 401) {
          // 認証エラーは「管理者ではない」と区別し、認証情報を更新して起動し直す。
          forceLiffReauthentication();
          return;
        }

        if (adminRoleResponse.status !== 403) {
          throw new Error(
            "管理者権限の確認に失敗しました。時間をおいて再度お試しください。"
          );
        }

        // 登録済みの有効アカウントを確認
        setDiagnosticStage("登録済みアカウントを確認しています");
        const response = await fetch("/api/users", {
          method: "GET",
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
          cache: "no-store",
        });

        if (cancelled) return;

        if (response.ok) {
          const data = await response.json();
          const user = data.user as RegisteredUser;

          if (user.account_status === "pending_approval") {
            window.location.replace("/lobby");
            return;
          }

          if (user.user_type === "performer") {
            // アカウント承認済みでもプロフィール登録前の場合があるため、
            // 演奏者登録ページ側でプロフィールの有無を確認して遷移する。
            window.location.replace("/performer");
            return;
          }

          if (user.user_type === "facility") {
            window.location.replace("/facility/home");
            return;
          }

          throw new Error("登録済みユーザーの種別が不正です。");
        }

        if (response.status === 503) {
          const maintenanceData = await response.json().catch(() => ({}));
          if (maintenanceData.error === "MAINTENANCE") {
            window.location.replace("/maintenance");
            return;
          }
        }

        if (response.status === 401) {
          // サーバー側でも期限切れ／無効と判定された場合は、認証情報を更新して起動し直す。
          forceLiffReauthentication();
          return;
        }

        if (response.status !== 404) {
          const data = await response.json().catch(() => ({}));
          throw new Error(
            data.error || "ユーザー情報の確認に失敗しました。"
          );
        }

        // 未登録ユーザーのみ、登録画面に必要なプロフィールを取得
        setDiagnosticStage("LINEプロフィールを取得しています");
        const lineProfile = await liff.getProfile();
        if (cancelled) return;
        setProfile({
          userId: lineProfile.userId,
          displayName: lineProfile.displayName,
          pictureUrl: lineProfile.pictureUrl,
        });
      } catch (err) {
        console.error("LIFF / ユーザー確認エラー:", err);

        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : String(err)
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    initLiff();

    return () => {
      cancelled = true;
    };
  }, []);

  const selectUserType = async (userType: UserType) => {
    if (!profile) {
      alert("LINEプロフィールを取得できていません。");
      return;
    }

    if (registering) return;

    setRegistering(true);

    try {

      const idToken = getValidLiffIdToken();
      if (!idToken) return;

      const response = await fetch("/api/users", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          idToken,
          displayName: profile.displayName,
          pictureUrl: profile.pictureUrl,
          userType,
          referrerMemberId: new URLSearchParams(window.location.search).get("ref") || "",
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        console.error("ユーザー登録APIエラー:", {
          status: response.status,
          error: data.error,
        });

        alert(data.error || "登録に失敗しました。");
        return;
      }

      const registeredUser = data.user as RegisteredUser;
      if (registeredUser?.account_status === "pending_approval") {
        window.location.replace("/lobby");
        return;
      }
      if (registeredUser?.user_type === "performer") {
        window.location.replace("/performer/home");
        return;
      }
      if (registeredUser?.user_type === "facility") {
        window.location.replace("/facility/home");
        return;
      }
      alert("登録情報を確認できませんでした。");
    } catch (err) {
      console.error("ユーザー登録エラー:", err);
      alert("通信エラーが発生しました。");
    } finally {
      setRegistering(false);
    }
  };

  if (loading) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-gray-50 px-4 py-8">
        <img
          src="/mmatch-splash-logo.jpg"
          alt="Mmatch"
          className="h-auto w-full max-w-xs object-contain opacity-0 transition-opacity"
          onLoad={(event) => event.currentTarget.classList.remove("opacity-0")}
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
        <p className="mt-6 text-sm text-gray-500">
          LINEとの接続を確認しています
        </p>
        <p className="mt-2 text-xs text-gray-400" role="status" aria-live="polite">
          {diagnosticStage}
        </p>
      </main>
    );
  }

  if (error) {
    return (
      <main className="min-h-screen p-6">
        <div className="max-w-md mx-auto">
          <h1 className="text-xl font-bold text-red-600">
            エラーが発生しました
          </h1>
          <div className="mt-4 p-4 bg-red-50 rounded-xl">
            <pre className="text-sm whitespace-pre-wrap">{error}</pre>
          </div>
        </div>
      </main>
    );
  }

  if (!profile) {
    return (
      <main className="min-h-screen flex items-center justify-center">
        LINEログインが必要です。
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-md mx-auto">
        <h1 className="text-2xl font-bold mb-2">
          🎵 演奏マッチング
        </h1>

        <p className="text-gray-600 mb-8">
          楽器を演奏したい人と、
          演奏を聞きたい施設をつなぎます。
        </p>

        <div className="bg-white rounded-2xl p-5 shadow-sm mb-6">
          <p className="text-sm text-gray-500">
            LINEアカウント
          </p>
          <p className="text-lg font-bold">
            {profile.displayName}
          </p>
        </div>

        <h2 className="font-bold mb-3">
          あなたはどちらですか？
        </h2>

        <div className="space-y-3">
          <button
            onClick={() => selectUserType("performer")}
            disabled={registering}
            className="w-full bg-black text-white rounded-xl p-4 disabled:opacity-50"
          >
            🎸 演奏したい
          </button>

          <button
            onClick={() => selectUserType("facility")}
            disabled={registering}
            className="w-full bg-white border rounded-xl p-4 disabled:opacity-50"
          >
            🏢 演奏を依頼したい
          </button>
        </div>

        {registering && (
          <p className="text-center text-sm text-gray-500 mt-4">
            登録しています…
          </p>
        )}
        <LegalFooter />
      </div>
    </main>
  );
}
