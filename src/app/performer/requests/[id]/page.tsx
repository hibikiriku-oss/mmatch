
"use client";

import { requireLineIdToken } from "@/lib/require-line-id-token";
import PublicMediaGallery from "@/components/PublicMediaGallery";
import OperationResultModal from "@/components/OperationResultModal";
import PublicProfileVideo from "@/components/PublicProfileVideo";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import liff from "@line/liff";

type Facility = {
  id: string;
  name: string;
  facility_type: string;
  description: string | null;
};

type FacilityReview = {
  rating: number;
  comment: string | null;
  created_at: string;
};

type PerformanceRequest = {
  id: string;
  title: string;
  description: string | null;
  performance_date: string;
  application_deadline: string;
  start_time: string;
  end_time: string;
  area: string | null;
  venue_address: string | null;
  instruments: string[];
  genres: string[];
  reward: number | null;
  participation_fee: number | null;
  request_type: string;
  max_participants: number | null;
  min_participants: number | null;
  active_match_count: number;
  status: string;
  facilities: Facility | null;
};

type LeaderBand = {
  id: string;
  name: string | null;
  description: string | null;
  status: string;
  role: string;
  createdAt?: string;
  joinedAt?: string;
};

type BandApplicationStatusResponse = {
  application: {
    status: string;
  } | null;
};

function getJapanToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  return `${year}-${month}-${day}`;
}

function formatJapaneseDate(dateString: string): string {
  const match = dateString.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (!match) {
    return dateString;
  }

  return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日`;
}

export default function PerformerRequestDetailPage() {
  const params = useParams();
  const router = useRouter();

  const personalApplyOperationIdRef = useRef<string | null>(null);
  const bandApplyOperationIdRef = useRef<string | null>(null);

  const requestId = params.id as string;

  const [request, setRequest] =
    useState<PerformanceRequest | null>(null);

  const [lineUserId, setLineUserId] = useState("");
  const [proxyMode, setProxyMode] = useState(false);
  const [proxyStopping, setProxyStopping] = useState(false);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [applicationFeeCoins, setApplicationFeeCoins] = useState(10);
  const [error, setError] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);
  const [navigateAfterResult, setNavigateAfterResult] = useState(false);
  const [resultRedirectPath, setResultRedirectPath] = useState<string | null>(null);

  const [personalApplicationStatus, setPersonalApplicationStatus] =
    useState<string | null>(null);
  const [performerStatusLevel, setPerformerStatusLevel] =
    useState<string | null>(null);

  const [applicationStatusLoading, setApplicationStatusLoading] =
    useState(true);

  const [applicationStatusError, setApplicationStatusError] =
    useState(false);

  const [applicationMode, setApplicationMode] =
    useState<"individual" | "band">("individual");

  const [leaderBands, setLeaderBands] =
    useState<LeaderBand[]>([]);

  const [selectedBandId, setSelectedBandId] =
    useState("");

  const [bandsLoading, setBandsLoading] =
    useState(false);

  const [bandLoadError, setBandLoadError] =
    useState("");

  const [bandApplicationStatus, setBandApplicationStatus] =
    useState<string | null>(null);

  const [bandApplicationStatusLoading, setBandApplicationStatusLoading] =
    useState(false);

  const [bandApplicationStatusError, setBandApplicationStatusError] =
    useState(false);

  const [showFacilityProfile, setShowFacilityProfile] =
    useState(false);

  const [facilityRating, setFacilityRating] =
    useState<number | null>(null);

  const [facilityReviewCount, setFacilityReviewCount] =
    useState(0);

  const [facilityReviews, setFacilityReviews] =
    useState<FacilityReview[]>([]);

  const [facilityReviewsLoading, setFacilityReviewsLoading] =
    useState(false);

  const [isFavorite, setIsFavorite] = useState(false);
  const [favoriteLoading, setFavoriteLoading] = useState(false);

  // 代理操作を終了
  const handleStopProxy = async () => {
    if (!proxyMode || proxyStopping) return;

    const confirmed = window.confirm(
      "演奏者アカウントの代理操作を終了しますか？"
    );

    if (!confirmed) return;

    try {
      setProxyStopping(true);

      const response = await fetch("/api/proxy-operation/stop", {
        method: "POST",
        cache: "no-store",
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          data.error || "代理操作を終了できませんでした"
        );
      }

      setResultRedirectPath("/admin");
      setOperationResult({ kind: "success", title: "代理操作を終了しました", message: "管理者メニューに戻ります。" });
    } catch (error) {
      console.error("代理操作終了エラー:", error);
      const message = error instanceof Error ? error.message : "代理操作を終了できませんでした";
      setOperationResult({ kind: "error", title: "代理操作を終了できませんでした", message });
      setProxyStopping(false);
    }
  };

  // 応募手数料取得
  useEffect(() => {
    let cancelled = false;

    async function loadCoinRates() {
      try {
        const response = await fetch("/api/coin-rates", {
          cache: "no-store",
        });

        if (!response.ok) {
          throw new Error("応募手数料の取得に失敗しました");
        }

        const data = (await response.json()) as {
          application_fee_coins?: number;
        };

        const fee = Number(data.application_fee_coins);

        if (!Number.isSafeInteger(fee) || fee < 1 || fee > 1_000_000) {
          throw new Error("応募手数料の設定値が不正です");
        }

        if (!cancelled) {
          setApplicationFeeCoins(fee);
        }
      } catch (error) {
        console.error("応募手数料の読み込みに失敗しました:", error);
      }
    }

    void loadCoinRates();

    return () => {
      cancelled = true;
    };
  }, []);

  // 初期データ取得
  useEffect(() => {
    let cancelled = false;

    async function initialize() {
      try {
        // 先に代理操作セッションを確認する
        const proxyResponse = await fetch("/api/proxy-operation/session", {
          cache: "no-store",
        });

        if (!proxyResponse.ok) {
          throw new Error(
            "代理操作セッションを確認できませんでした"
          );
        }

        const proxyData = await proxyResponse.json();

        let authHeaders: Record<string, string> = {};

        if (proxyData.active === true) {
          if (proxyData.role !== "performer") {
            throw new Error(
              "演奏者アカウントの代理操作セッションではありません"
            );
          }

          if (cancelled) return;

          setProxyMode(true);
        } else {
          // 通常利用は従来どおりLINE認証する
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

          if (!liff.isLoggedIn()) {
            liff.login();
            return;
          }

          const profile = await liff.getProfile();

          if (cancelled) return;

          setLineUserId(profile.userId);

          const idToken = liff.getIDToken();

          if (!idToken) {
            throw new Error(
              "LINEの認証情報を取得できません。再ログインしてください。"
            );
          }

          authHeaders = {
            Authorization: `Bearer ${requireLineIdToken(idToken)}`,
          };
        }

        if (cancelled) return;

        // バンド一覧
        const bandsTask = (async () => {
          if (!cancelled) {
            setBandsLoading(true);
            setBandLoadError("");
          }

          try {
            const response = await fetch("/api/bands", {
              headers: authHeaders,
              cache: "no-store",
            });

            const data = await response.json();

            if (!response.ok) {
              throw new Error(
                data.error || "バンド一覧を取得できませんでした"
              );
            }

            const bands: LeaderBand[] = Array.isArray(data.bands)
              ? data.bands
              : [];

            const eligibleBands = bands.filter(
              (band) =>
                band.role === "leader" &&
                band.status === "active"
            );

            if (!cancelled) {
              setLeaderBands(eligibleBands);
              setSelectedBandId((current) => {
                if (
                  current &&
                  eligibleBands.some((band) => band.id === current)
                ) {
                  return current;
                }

                return eligibleBands[0]?.id ?? "";
              });
            }
          } catch (bandError) {
            console.error("バンド一覧取得エラー:", bandError);

            if (!cancelled) {
              setLeaderBands([]);
              setSelectedBandId("");
              setBandLoadError(
                bandError instanceof Error
                  ? bandError.message
                  : "バンド一覧を取得できませんでした"
              );
            }
          } finally {
            if (!cancelled) {
              setBandsLoading(false);
            }
          }
        })();

        // 個人応募状態
        const applicationTask = (async () => {
          try {
            const response = await fetch(
              `/api/applications?requestId=${encodeURIComponent(requestId)}`,
              {
                headers: authHeaders,
                cache: "no-store",
              }
            );

            const data = await response.json();

            if (!response.ok) {
              throw new Error(
                data.error || "応募状態を取得できませんでした"
              );
            }

            if (!cancelled) {
              setPersonalApplicationStatus(
                data.application?.status ?? null
              );
              setPerformerStatusLevel(
                typeof data.performerStatusLevel === "string"
                  ? data.performerStatusLevel
                  : null
              );
              setApplicationStatusError(false);
            }
          } catch (applicationError) {
            console.error(
              "個人応募状態取得エラー:",
              applicationError
            );

            if (!cancelled) {
              setApplicationStatusError(true);
            }
          } finally {
            if (!cancelled) {
              setApplicationStatusLoading(false);
            }
          }
        })();

        // 案件情報
        const response = await fetch(
          `/api/performance-requests/${requestId}`,
          {
            headers: authHeaders,
            cache: "no-store",
          }
        );

        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            data.error || "案件の取得に失敗しました"
          );
        }

        if (cancelled) return;

        setRequest(data.request);
        if (data.request.request_type === "session") {
          setApplicationMode("individual");
        }
        setLoading(false);

        const facility = data.request.facilities as Facility | null;

        // 施設レビューとお気に入り
        if (facility?.id) {
          setFacilityReviewsLoading(true);

          const facilityTask = (async () => {
            try {
              const facilityResponse = await fetch(
                `/api/facilities/${facility.id}`,
                {
                  headers: authHeaders,
                  cache: "no-store",
                }
              );

              const facilityData = await facilityResponse.json();

              if (!cancelled && facilityResponse.ok) {
                setFacilityRating(facilityData.rating ?? null);
                setFacilityReviewCount(
                  facilityData.review_count ?? 0
                );
                setFacilityReviews(facilityData.reviews ?? []);
                setIsFavorite(facilityData.is_favorite ?? false);
              }
            } catch (facilityError) {
              console.error(
                "施設レビュー取得エラー:",
                facilityError
              );
            } finally {
              if (!cancelled) {
                setFacilityReviewsLoading(false);
              }
            }
          })();

          void facilityTask;
        }

        void Promise.allSettled([
          bandsTask,
          applicationTask,
        ]);
      } catch (error) {
        console.error(error);

        if (!cancelled) {
          setError(
            error instanceof Error
              ? error.message
              : "エラーが発生しました"
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void initialize();

    return () => {
      cancelled = true;
    };
  }, [requestId]);

  // 選択中のバンドの応募状態を取得
  useEffect(() => {
    let cancelled = false;

    async function loadBandApplicationStatus() {
      if (
        !selectedBandId ||
        bandsLoading ||
        bandLoadError ||
        !leaderBands.some((band) => band.id === selectedBandId)
      ) {
        setBandApplicationStatus(null);
        setBandApplicationStatusLoading(false);
        setBandApplicationStatusError(false);
        return;
      }

      setBandApplicationStatus(null);
      setBandApplicationStatusLoading(true);
      setBandApplicationStatusError(false);

      try {
        const headers: Record<string, string> = {};

        if (!proxyMode) {
          const idToken = liff.getIDToken();

          if (!idToken) {
            throw new Error("LINE認証情報を取得できません");
          }

          headers.Authorization =
            `Bearer ${requireLineIdToken(idToken)}`;
        }

        const response = await fetch(
          `/api/bands/${encodeURIComponent(selectedBandId)}/applications?requestId=${encodeURIComponent(requestId)}`,
          {
            headers,
            cache: "no-store",
          }
        );

        const data =
          (await response.json()) as BandApplicationStatusResponse & {
            error?: string;
          };

        if (!response.ok) {
          throw new Error(
            data.error || "バンド応募状態を取得できませんでした"
          );
        }

        if (!cancelled) {
          setBandApplicationStatus(
            data.application?.status ?? null
          );
          setBandApplicationStatusError(false);
        }
      } catch (error) {
        console.error("バンド応募状態取得エラー:", error);

        if (!cancelled) {
          setBandApplicationStatus(null);
          setBandApplicationStatusError(true);
        }
      } finally {
        if (!cancelled) {
          setBandApplicationStatusLoading(false);
        }
      }
    }

    void loadBandApplicationStatus();

    return () => {
      cancelled = true;
    };
  }, [
    requestId,
    selectedBandId,
    leaderBands,
    bandsLoading,
    bandLoadError,
    proxyMode,
  ]);

  const isExpired = request
    ? getJapanToday() >
      String(request.application_deadline || "").slice(0, 10)
    : false;

  const isPaidRequest = Number(request?.reward ?? 0) > 0;

  const isPaidApplicationEligible = ["amateur", "pro"].includes(
    String(performerStatusLevel ?? "").trim().toLowerCase()
  );

  // お気に入り切り替え
  const handleFavoriteToggle = async () => {
    if (!proxyMode && !lineUserId) {
      alert("LINEユーザー情報を取得できていません");
      return;
    }

    if (!request?.facilities?.id) {
      return;
    }

    try {
      setFavoriteLoading(true);

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };

      if (!proxyMode) {
        headers.Authorization =
          `Bearer ${requireLineIdToken(liff.getIDToken())}`;
      }

      if (isFavorite) {
        const response = await fetch("/api/favorites", {
          method: "DELETE",
          headers,
          body: JSON.stringify({
            targetFacilityId: request.facilities.id,
          }),
        });

        const data = await response.json();

        if (!response.ok) {
          setOperationResult({ kind: "error", title: "お気に入りを解除できませんでした", message: data.error || "お気に入り解除に失敗しました" });
          return;
        }

        setIsFavorite(false);
        setOperationResult({ kind: "success", title: "お気に入りを解除しました", message: "施設をお気に入り一覧から解除しました。" });
      } else {
        const response = await fetch("/api/favorites", {
          method: "POST",
          headers,
          body: JSON.stringify({
            targetFacilityId: request.facilities.id,
          }),
        });

        const data = await response.json();

        if (!response.ok) {
          setOperationResult({ kind: "error", title: "お気に入りに登録できませんでした", message: data.error || "お気に入り登録に失敗しました" });
          return;
        }

        setIsFavorite(true);
        setOperationResult({ kind: "success", title: "お気に入りに登録しました", message: "施設をお気に入り一覧に登録しました。" });
      }
    } catch (error) {
      console.error("お気に入り処理エラー:", error);
      setOperationResult({ kind: "error", title: "お気に入りを変更できませんでした", message: error instanceof Error ? error.message : "通信エラーが発生しました" });
    } finally {
      setFavoriteLoading(false);
    }
  };

  // 個人名義の応募処理
  const handleApply = async () => {
    if (!proxyMode && !lineUserId) {
      alert("LINEユーザー情報を取得できていません");
      return;
    }

    if (!request) return;

    if (isPaidRequest && !isPaidApplicationEligible) {
      alert("謝礼ありの案件はアマチュア・プロのみ応募できます。");
      return;
    }

    if (applicationStatusLoading || applicationStatusError) {
      alert("応募状態を確認できていません。画面を開き直してください");
      return;
    }

    if (
      personalApplicationStatus === "pending" ||
      personalApplicationStatus === "accepted"
    ) {
      alert("この案件にはすでに応募済み、または採用済みです");
      return;
    }

    const today = getJapanToday();
    const deadline = String(
      request.application_deadline || ""
    ).slice(0, 10);

    if (!deadline || today > deadline) {
      alert("応募期限を過ぎているため、この案件には応募できません");
      return;
    }

    if (request.status !== "open") {
      alert("この案件には現在応募できません");
      return;
    }

    const confirmed = window.confirm(
      `この案件に個人名義で応募しますか？\nマッチング成立時に応募手数料${applicationFeeCoins}コインが徴収されます。応募時は残高確認のみ行います。`
    );

    if (!confirmed) return;

    try {
      setApplying(true);

      const operationId =
        personalApplyOperationIdRef.current ?? crypto.randomUUID();

      personalApplyOperationIdRef.current = operationId;

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };

      if (!proxyMode) {
        const idToken = liff.getIDToken();

        if (!idToken) {
          throw new Error(
            "LINEの認証情報を取得できません。再ログインしてください。"
          );
        }

        headers.Authorization =
          `Bearer ${requireLineIdToken(idToken)}`;
      }

      const response = await fetch("/api/applications", {
        method: "POST",
        headers,
        body: JSON.stringify({
          requestId,
          message,
          operationId,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        if (response.status < 500) {
          personalApplyOperationIdRef.current = null;
        }

        setOperationResult({ kind: "error", title: "応募できませんでした", message: data.error || "応募に失敗しました" });
        return;
      }

      personalApplyOperationIdRef.current = null;
      setPersonalApplicationStatus("pending");

      setNavigateAfterResult(true);
      setOperationResult({ kind: "success", title: "個人名義で応募しました", message: "応募を受け付けました。" });
    } catch (error) {
      console.error("個人応募エラー:", error);
      setOperationResult({ kind: "error", title: "応募処理に失敗しました", message: error instanceof Error ? error.message : "通信エラーが発生しました" });
    } finally {
      setApplying(false);
    }
  };

  // バンド名義の応募処理
  const handleBandApply = async () => {
    if (!proxyMode && !lineUserId) {
      alert("LINEユーザー情報を取得できていません");
      return;
    }

    if (!request) return;

    if (request.request_type === "session") {
      alert("セッションは個人名義でのみ応募できます。");
      return;
    }

    if (isPaidRequest && !isPaidApplicationEligible) {
      alert("謝礼ありの案件はバンドリーダーがアマチュア・プロの場合のみ応募できます。");
      return;
    }

    if (
      bandApplicationStatusLoading ||
      bandApplicationStatusError
    ) {
      alert("バンド応募状態を確認できていません。画面を開き直してください");
      return;
    }

    if (
      bandApplicationStatus === "pending" ||
      bandApplicationStatus === "accepted"
    ) {
      alert("このバンドはすでに応募済み、または採用済みです。");
      return;
    }

    const today = getJapanToday();
    const deadline = String(
      request.application_deadline || ""
    ).slice(0, 10);

    if (!deadline || today > deadline) {
      alert("応募期限を過ぎているため、この案件には応募できません");
      return;
    }

    if (request.status !== "open") {
      alert("この案件には現在応募できません");
      return;
    }

    if (bandsLoading) {
      alert("バンド一覧を読み込んでいます。少し待ってからお試しください。");
      return;
    }

    if (bandLoadError) {
      alert(
        `バンド一覧を取得できませんでした。\n${bandLoadError}\n\n画面を開き直してからお試しください。`
      );
      return;
    }

    const selectedBand = leaderBands.find(
      (band) => band.id === selectedBandId
    );

    if (!selectedBand) {
      alert(
        "応募するバンドを選択してください。応募できるのは、あなたがリーダーを務めるアクティブなバンドです。"
      );
      return;
    }

    const confirmed = window.confirm(
      `バンド「${selectedBand.name || "バンド名未設定"}」でこの案件に応募しますか？\n\nマッチング成立時に応募手数料${applicationFeeCoins}コインが、バンドリーダーであるあなた個人の残高から徴収されます。応募時は残高確認のみ行います。`
    );

    if (!confirmed) return;

    try {
      setApplying(true);

      const operationId =
        bandApplyOperationIdRef.current ?? crypto.randomUUID();

      bandApplyOperationIdRef.current = operationId;

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };

      if (!proxyMode) {
        const idToken = liff.getIDToken();

        if (!idToken) {
          setOperationResult({ kind: "error", title: "応募できませんでした", message: "LINEの認証情報を取得できません。LINEアプリを開き直して、再度お試しください。" });
          return;
        }

        headers.Authorization = `Bearer ${idToken}`;
      }

      const response = await fetch(
        `/api/bands/${encodeURIComponent(selectedBand.id)}/applications`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            requestId,
            message,
            operationId,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        if (response.status < 500) {
          bandApplyOperationIdRef.current = null;
        }

        setOperationResult({ kind: "error", title: "バンド応募に失敗しました", message: data.error || "バンド応募に失敗しました" });
        return;
      }

      bandApplyOperationIdRef.current = null;
      setBandApplicationStatus("pending");

      const spentCoins =
        typeof data.coinsSpent === "number"
          ? data.coinsSpent
          : 10;

      const balanceMessage =
        typeof data.coinBalance === "number"
          ? `\n応募後の個人残高：${data.coinBalance}コイン`
          : "";

      const notificationMessage =
        data.notificationSent === true
          ? "\n施設へのLINE通知を送信しました。"
          : "\n応募は登録されましたが、施設へのLINE通知は送信できなかった可能性があります。";

      setNavigateAfterResult(true);
      setOperationResult({ kind: "success", title: "バンド名義で応募しました", message: `バンド「${selectedBand.name || "バンド名未設定"}」で応募しました。\n\n消費コイン：${spentCoins}コイン${balanceMessage}${notificationMessage}` });
    } catch (error) {
      console.error("バンド応募エラー:", error);
      setOperationResult({ kind: "error", title: "バンド応募処理に失敗しました", message: error instanceof Error ? error.message : "通信エラーが発生しました。応募履歴を確認してから再度お試しください。" });
    } finally {
      setApplying(false);
    }
  };

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto min-h-screen px-4 py-6">
          {proxyMode && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <span className="font-bold">
                演奏者アカウントの代理操作中
              </span>
              <button
                type="button"
                onClick={handleStopProxy}
                disabled={proxyStopping}
                className="shrink-0 rounded-lg bg-amber-800 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {proxyStopping ? "終了中..." : "代理操作を終了"}
              </button>
            </div>
          )}

          <header className="pt-2">
            <p className="text-sm font-medium text-gray-500">
              演奏マッチング
            </p>
            <h1 className="mt-1 text-2xl font-bold text-gray-900">
              案件詳細
            </h1>
          </header>

          <div className="mt-8 rounded-2xl bg-white border border-gray-200 p-8 text-center shadow-sm">
            <div className="text-3xl">🎵</div>
            <p className="mt-3 text-sm text-gray-500">
              案件を読み込んでいます...
            </p>
          </div>
        </div>
      </main>
    );
  }

  if (error || !request) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto min-h-screen px-4 py-6">
          {proxyMode && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <span className="font-bold">
                演奏者アカウントの代理操作中
              </span>
              <button
                type="button"
                onClick={handleStopProxy}
                disabled={proxyStopping}
                className="shrink-0 rounded-lg bg-amber-800 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {proxyStopping ? "終了中..." : "代理操作を終了"}
              </button>
            </div>
          )}

          <header className="pt-2">
            <p className="text-sm font-medium text-gray-500">
              演奏マッチング
            </p>
            <h1 className="mt-1 text-2xl font-bold text-gray-900">
              案件詳細
            </h1>
          </header>

          <div className="mt-6 rounded-2xl bg-red-50 border border-red-200 p-5">
            <p className="text-sm leading-6 text-red-600">
              {error || "案件が見つかりません"}
            </p>
          </div>

          <button
            onClick={() => router.push(
              proxyMode ? "/performer/home" : "/performer/requests"
            )}
            className="w-full mt-5 rounded-2xl bg-white border border-gray-200 px-5 py-4 text-sm font-semibold text-gray-700 shadow-sm active:bg-gray-50"
          >
            ← 各種オファーに戻る
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto min-h-screen px-4 py-6">
        {proxyMode && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <span className="font-bold">
              演奏者アカウントの代理操作中
            </span>
            <button
              type="button"
              onClick={handleStopProxy}
              disabled={proxyStopping}
              className="shrink-0 rounded-lg bg-amber-800 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {proxyStopping ? "終了中..." : "代理操作を終了"}
            </button>
          </div>
        )}

        <button
          onClick={() => router.push(
            proxyMode ? "/performer/home" : "/performer/requests"
          )}
          className="inline-flex items-center text-sm font-medium text-gray-500 active:text-gray-800"
        >
          ← 各種オファーに戻る
        </button>

        <section className="mt-4 rounded-2xl bg-white border border-gray-200 p-5 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-gray-400">
                演奏案件
              </p>
              <h1 className="mt-1 text-2xl font-bold leading-8 text-gray-900">
                {request.title}
              </h1>
            </div>

            {request.status === "open" && !isExpired && (
              <span className="shrink-0 rounded-full bg-green-50 border border-green-200 px-3 py-1 text-xs font-semibold text-green-700">
                募集中
              </span>
            )}
          </div>

          <div className="mt-5 overflow-hidden rounded-xl border border-gray-100">
            <div className="bg-gray-50 px-4 py-3">
              <p className="text-xs font-medium text-gray-500">
                演奏日時
              </p>
              <p className="mt-1 text-sm font-bold text-gray-900">
                📅 {formatJapaneseDate(request.performance_date)}
              </p>
              <p className="mt-1 text-sm text-gray-700">
                🕐 {request.start_time.slice(0, 5)}
                {" ～ "}
                {request.end_time.slice(0, 5)}
              </p>
            </div>

            <div className="border-t border-gray-100 px-4 py-3">
              <p className="text-xs font-medium text-gray-500">
                応募期限
              </p>
              <p
                className={`mt-1 text-sm font-bold ${
                  isExpired ? "text-red-600" : "text-gray-900"
                }`}
              >
                {isExpired ? "⛔ 応募期限切れ" : "⏳ "}
                {formatJapaneseDate(request.application_deadline)}
              </p>
              <p className="mt-1 text-xs leading-5 text-gray-500">
                {isExpired
                  ? "この案件の応募受付は終了しています。"
                  : "期限日の当日中まで応募できます。"}
              </p>
            </div>

            {["live", "festival", "session"].includes(request.request_type) &&
              request.min_participants != null && (
                <div className="border-t border-amber-100 bg-amber-50 px-4 py-3">
                  <p className="text-sm font-bold text-amber-900">
                    成立組数：{request.active_match_count} / 最大{request.max_participants ?? "上限なし"}組
                    <br />
                    最低開催組数：{request.min_participants}組
                  </p>
                  <p className="mt-1 text-xs leading-5 text-amber-800">
                    個人応募・バンド応募ともに、マッチング成立1件を1組として数えます。募集期限までに最低開催組数に達しない場合は開催中止となります。
                  </p>
                </div>
              )}

            {request.area && (
              <div className="border-t border-gray-100 px-4 py-3">
                <p className="text-xs font-medium text-gray-500">
                  エリア
                </p>
                <p className="mt-1 text-sm font-semibold text-gray-900">
                  📍 {request.area}
                </p>
              </div>
            )}

            {request.request_type === "session" ? (
              <div className="border-t border-gray-100 px-4 py-3">
                <p className="text-xs font-medium text-gray-500">参加費</p>
                <p className="mt-1 text-lg font-bold text-gray-900">
                  {request.participation_fee == null
                    ? "未設定"
                    : request.participation_fee === 0
                      ? "無料"
                      : `🎟️ ${request.participation_fee.toLocaleString()}円`}
                </p>
              </div>
            ) : request.reward !== null && (
              <div className="border-t border-gray-100 px-4 py-3">
                <p className="text-xs font-medium text-gray-500">謝礼</p>
                <p className="mt-1 text-lg font-bold text-gray-900">
                  💰 {request.reward.toLocaleString()}円
                </p>
              </div>
            )}
          </div>
        </section>

        {request.facilities && (
          <section className="mt-4 rounded-2xl bg-white border border-gray-200 p-5 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-gray-400">
                  依頼元
                </p>
                <h2 className="mt-1 text-lg font-bold text-gray-900">
                  🏢 {request.facilities.name}
                </h2>
                <p className="mt-1 text-sm text-gray-500">
                  {request.facilities.facility_type}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setShowFacilityProfile(true)}
                className="shrink-0 rounded-xl border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-600 active:bg-gray-50"
              >
                プロフィール
              </button>
            </div>

            {request.venue_address && (
              <div className="mt-4 rounded-xl bg-gray-50 px-4 py-3">
                <p className="text-xs font-medium text-gray-500">
                  この案件の開催場所
                </p>
                <p className="mt-1 text-sm leading-6 text-gray-700">
                  📍 {request.venue_address}
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowFacilityProfile(true)}
              className="mt-3 w-full rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold text-gray-700 active:bg-gray-50"
            >
              施設の詳細・レビューを見る →
            </button>
          </section>
        )}

        {(request.instruments?.length > 0 ||
          request.genres?.length > 0) && (
          <section className="mt-4 rounded-2xl bg-white border border-gray-200 p-5 shadow-sm">
            <h2 className="text-base font-bold text-gray-900">
              🎵 演奏条件
            </h2>

            {request.instruments?.length > 0 && (
              <div className="mt-4">
                <p className="text-xs font-semibold text-gray-500">
                  演奏してほしい楽器
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {request.instruments.map((instrument) => (
                    <span
                      key={instrument}
                      className="rounded-full bg-gray-100 px-3 py-1.5 text-xs font-medium text-gray-700"
                    >
                      🎹 {instrument}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {request.genres?.length > 0 && (
              <div className="mt-4">
                <p className="text-xs font-semibold text-gray-500">
                  演奏してほしいジャンル
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {request.genres.map((genre) => (
                    <span
                      key={genre}
                      className="rounded-full bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700"
                    >
                      🎼 {genre}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {request.description && (
          <section className="mt-4 rounded-2xl bg-white border border-gray-200 p-5 shadow-sm">
            <h2 className="text-base font-bold text-gray-900">
              📋 案件内容
            </h2>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-gray-700">
              {request.description}
            </p>
          </section>
        )}

        {request.status === "open" && !isExpired ? (
          <section className="mt-5 rounded-2xl bg-white border border-gray-200 p-5 shadow-sm">
            <div>
              <p className="text-xs font-semibold text-gray-400">
                応募
              </p>
              <h2 className="mt-1 text-lg font-bold text-gray-900">
                この案件に応募する
              </h2>
              <p className="mt-2 text-sm leading-6 text-gray-500">
                {request.request_type === "session" ? "セッションは個人名義でのみ応募できます。" : "個人名義またはリーダーを務めるバンド名義で応募できます。"}
              </p>
              {isPaidRequest && (
                <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
                  謝礼ありの案件はアマチュア・プロのみ応募できます。
                  {performerStatusLevel
                    ? isPaidApplicationEligible
                      ? ` 現在の登録ランク：${performerStatusLevel === "amateur" ? "アマチュア" : "プロ"}`
                      : " 現在の登録ランクでは応募できません。"
                    : " 演奏者ランクを確認できないため応募できません。画面を開き直してください。"}
                </div>
              )}
            </div>

            <div className="mt-4">
              <p className="text-sm font-bold text-gray-700">
                応募方法
              </p>

              <div className={`mt-2 grid ${request.request_type === "session" ? "grid-cols-1" : "grid-cols-2"} gap-2`}>
                <button
                  type="button"
                  onClick={() => setApplicationMode("individual")}
                  aria-pressed={applicationMode === "individual"}
                  className={`rounded-xl border px-3 py-3 text-sm font-bold transition ${
                    applicationMode === "individual"
                      ? "border-black bg-black text-white"
                      : "border-gray-200 bg-white text-gray-700"
                  }`}
                >
                  👤 個人で応募
                </button>

                {request.request_type !== "session" && (
                  <button
                    type="button"
                    onClick={() => setApplicationMode("band")}
                    aria-pressed={applicationMode === "band"}
                    className={`rounded-xl border px-3 py-3 text-sm font-bold transition ${
                      applicationMode === "band"
                        ? "border-purple-700 bg-purple-700 text-white"
                        : "border-gray-200 bg-white text-gray-700"
                    }`}
                  >
                    🎸 バンドで応募
                  </button>
                )}
              </div>
            </div>

            {applicationMode === "individual" && (
              <>
                {applicationStatusLoading && (
                  <div className="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-4">
                    <p className="text-sm text-gray-600">
                      応募状態を確認しています...
                    </p>
                  </div>
                )}

                {!applicationStatusLoading &&
                  applicationStatusError && (
                    <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4">
                      <p className="text-sm font-bold text-red-700">
                        応募状態を確認できません
                      </p>
                      <p className="mt-1 text-sm leading-6 text-red-600">
                        安全のため個人応募を一時的に停止しています。画面を開き直してください。
                      </p>
                    </div>
                  )}

                {!applicationStatusLoading &&
                  !applicationStatusError &&
                  personalApplicationStatus === "pending" && (
                    <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-4">
                      <p className="text-sm font-bold text-blue-800">
                        応募済みです
                      </p>
                      <p className="mt-1 text-sm text-blue-700">
                        施設からの審査結果をお待ちください。
                      </p>
                    </div>
                  )}

                {!applicationStatusLoading &&
                  !applicationStatusError &&
                  personalApplicationStatus === "accepted" && (
                    <div className="mt-4 rounded-xl border border-green-200 bg-green-50 p-4">
                      <p className="text-sm font-bold text-green-800">
                        この案件に採用されています
                      </p>
                    </div>
                  )}
              </>
            )}

            {request.request_type !== "session" && applicationMode === "band" && (
              <div className="mt-4 rounded-xl border border-purple-100 bg-purple-50 p-4">
                <label
                  htmlFor="application-band"
                  className="block text-sm font-bold text-purple-900"
                >
                  応募するバンド
                </label>

                {bandsLoading ? (
                  <p className="mt-3 text-sm text-purple-700">
                    バンド一覧を読み込んでいます...
                  </p>
                ) : bandLoadError ? (
                  <div className="mt-3 rounded-lg border border-red-200 bg-white p-3">
                    <p className="text-sm text-red-700">
                      {bandLoadError}
                    </p>
                    <p className="mt-2 text-xs leading-5 text-gray-500">
                      個人応募は引き続き利用できます。画面を開き直してください。
                    </p>
                  </div>
                ) : leaderBands.length === 0 ? (
                  <div className="mt-3 rounded-lg bg-white p-3">
                    <p className="text-sm font-bold text-gray-800">
                      応募できるバンドがありません
                    </p>
                    <p className="mt-1 text-sm leading-6 text-gray-600">
                      バンド応募には、あなたがリーダーを務めるアクティブなバンドが必要です。バンドを作成するか、既存のバンドでリーダーになってください。
                    </p>
                  </div>
                ) : (
                  <select
                    id="application-band"
                    value={selectedBandId}
                    onChange={(event) =>
                      setSelectedBandId(event.target.value)
                    }
                    className="mt-2 w-full rounded-xl border border-purple-200 bg-white px-3 py-3 text-sm text-gray-900"
                  >
                    <option value="">バンドを選択してください</option>
                    {leaderBands.map((band) => (
                      <option key={band.id} value={band.id}>
                        {band.name || "バンド名未設定"}
                      </option>
                    ))}
                  </select>
                )}

                {selectedBandId && !bandsLoading && !bandLoadError && (
                  <>
                    {bandApplicationStatusLoading && (
                      <div className="mt-3 rounded-lg border border-purple-200 bg-white p-3">
                        <p className="text-sm text-purple-800">
                          バンドの応募状態を確認しています...
                        </p>
                      </div>
                    )}

                    {!bandApplicationStatusLoading &&
                      bandApplicationStatusError && (
                        <div className="mt-3 rounded-lg border border-red-200 bg-white p-3">
                          <p className="text-sm font-bold text-red-700">
                            応募状態を確認できません
                          </p>
                          <p className="mt-1 text-xs leading-5 text-red-600">
                            安全のため、このバンドからの応募を停止しています。画面を開き直してください。
                          </p>
                        </div>
                      )}

                    {!bandApplicationStatusLoading &&
                      !bandApplicationStatusError &&
                      bandApplicationStatus === "pending" && (
                        <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3">
                          <p className="text-sm font-bold text-blue-800">
                            応募済み（審査中）
                          </p>
                          <p className="mt-1 text-xs leading-5 text-blue-700">
                            このバンドはすでに応募しています。施設からの審査結果をお待ちください。
                          </p>
                        </div>
                      )}

                    {!bandApplicationStatusLoading &&
                      !bandApplicationStatusError &&
                      bandApplicationStatus === "accepted" && (
                        <div className="mt-3 rounded-lg border border-green-200 bg-green-50 p-3">
                          <p className="text-sm font-bold text-green-800">
                            採用済み
                          </p>
                          <p className="mt-1 text-xs leading-5 text-green-700">
                            このバンドはこの案件に採用されています。
                          </p>
                        </div>
                      )}

                    {!bandApplicationStatusLoading &&
                      !bandApplicationStatusError &&
                      bandApplicationStatus === "rejected" && (
                        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                          <p className="text-sm font-bold text-amber-800">
                            前回の応募は不採用でした
                          </p>
                          <p className="mt-1 text-xs leading-5 text-amber-700">
                            再応募できます。
                          </p>
                        </div>
                      )}
                  </>
                )}

                <div className="mt-3 rounded-lg bg-white p-3">
                  <p className="text-sm font-bold text-purple-900">
                    💰 応募手数料：{applicationFeeCoins}コイン
                  </p>
                  <p className="mt-1 text-xs leading-5 text-gray-600">
                    応募手数料はマッチング成立時に、バンド共有残高ではなくリーダー本人のコイン残高から徴収されます。応募時は残高確認のみ行います。
                  </p>
                </div>
              </div>
            )}

            <textarea
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={
                applicationMode === "band"
                  ? "バンドの演奏経験やメンバー構成、今回の演奏への意気込みなど"
                  : "過去の演奏経験や、今回の演奏への意気込みなど"
              }
              rows={5}
              className="mt-4 w-full resize-none rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm leading-6 outline-none transition focus:border-gray-400 focus:bg-white focus:ring-2 focus:ring-gray-100"
            />

            <p className="mt-2 text-right text-xs text-gray-400">
              {message.length}文字
            </p>

            <button
              onClick={
                applicationMode === "band"
                  ? handleBandApply
                  : handleApply
              }
              disabled={
                applying ||
                (isPaidRequest && !isPaidApplicationEligible) ||
                (applicationMode === "individual" &&
                  (
                    applicationStatusLoading ||
                    applicationStatusError ||
                    personalApplicationStatus === "pending" ||
                    personalApplicationStatus === "accepted"
                  )) ||
                (applicationMode === "band" &&
                  (
                    bandsLoading ||
                    Boolean(bandLoadError) ||
                    !selectedBandId ||
                    leaderBands.length === 0 ||
                    bandApplicationStatusLoading ||
                    bandApplicationStatusError ||
                    bandApplicationStatus === "pending" ||
                    bandApplicationStatus === "accepted"
                  ))
              }
              className={`mt-4 w-full rounded-2xl px-5 py-4 text-base font-bold text-white shadow-sm active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-gray-300 ${
                applicationMode === "band"
                  ? "bg-purple-700"
                  : "bg-black"
              }`}
            >
              {applying
                ? "応募中..."
                : isPaidRequest && !isPaidApplicationEligible
                  ? "謝礼あり案件の応募資格がありません"
                  : applicationMode === "band"
                    ? bandsLoading
                      ? "バンド一覧を確認中..."
                      : bandLoadError
                        ? "バンド一覧を取得できません"
                        : !selectedBandId
                          ? "バンドを選択してください"
                          : bandApplicationStatusLoading
                            ? "応募状態を確認中..."
                            : bandApplicationStatusError
                              ? "応募状態を確認できません"
                              : bandApplicationStatus === "pending"
                                ? "応募済み（審査中）"
                                : bandApplicationStatus === "accepted"
                                  ? "採用済み"
                                  : "🎸 選択したバンドで応募する"
                    : applicationStatusLoading
                      ? "応募状態を確認中..."
                      : applicationStatusError
                        ? "応募状態を確認できません"
                        : personalApplicationStatus === "pending"
                          ? "応募済み（審査中）"
                          : personalApplicationStatus === "accepted"
                            ? "採用済み"
                            : "この案件に応募する"}
            </button>

            <p className="mt-3 text-center text-xs leading-5 text-gray-400">
              マッチング成立時に応募手数料{applicationFeeCoins}コインが徴収されます。応募時は残高確認のみ行います。
            </p>
          </section>
        ) : (
          <section className="mt-5 rounded-2xl bg-gray-100 border border-gray-200 p-5 text-center">
            <div className="text-2xl">
              {isExpired ? "⏰" : "ℹ️"}
            </div>
            <p className="mt-2 text-sm font-medium text-gray-600">
              {isExpired
                ? "応募期限を過ぎているため、この案件には応募できません"
                : "この案件は現在募集していません。"}
            </p>
          </section>
        )}

        <button
          onClick={() => router.push(
            proxyMode ? "/performer/home" : "/performer/requests"
          )}
          className="mt-6 w-full rounded-2xl bg-white border border-gray-200 px-5 py-4 text-sm font-semibold text-gray-600 shadow-sm active:bg-gray-50"
        >
          ← 各種オファーに戻る
        </button>

        <p className="pb-5 pt-6 text-center text-xs text-gray-400">
          あなたの演奏を、必要としている場所へ。
        </p>
      </div>

      {request && <PublicMediaGallery scopeType="performance_request" scopeId={request.id} title="募集画像" />}
      {request?.facilities?.id && <PublicMediaGallery scopeType="facility_profile" scopeId={request.facilities.id} title="施設プロフィール画像" />}

      {showFacilityProfile && request.facilities && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center sm:p-6">
          <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
              <div>
                <p className="text-xs font-semibold text-gray-400">
                  依頼元
                </p>
                <h2 className="mt-1 text-lg font-bold text-gray-900">
                  施設プロフィール
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setShowFacilityProfile(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-gray-100 text-xl text-gray-500 active:bg-gray-200"
                aria-label="閉じる"
              >
                ×
              </button>
            </div>

            <div className="max-h-[78vh] overflow-y-auto px-5 py-5">
              <div className="rounded-2xl bg-gray-50 p-4">
                <p className="text-xs font-semibold text-gray-400">
                  施設名
                </p>
                <p className="mt-1 text-xl font-bold text-gray-900">
                  {request.facilities.name}
                </p>
                <p className="mt-2 text-sm text-gray-600">
                  {request.facilities.facility_type}
                </p>
              </div>

              {request.facilities.description && (
                <div className="mt-4 rounded-2xl border border-gray-100 p-4">
                  <p className="text-xs font-semibold text-gray-400">
                    施設紹介
                  </p>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-gray-700">
                    {request.facilities.description}
                  </p>
                </div>
              )}
              <PublicProfileVideo profileType="facility" profileId={request.facilities.id} />

              <div className="mt-5">
                <div className="flex items-end justify-between">
                  <div>
                    <p className="text-xs font-semibold text-gray-400">
                      施設のレビュー
                    </p>
                    <h3 className="mt-1 text-base font-bold text-gray-900">
                      利用した演奏者の評価
                    </h3>
                  </div>

                  {facilityReviewCount > 0 &&
                    facilityRating !== null && (
                      <div className="text-right">
                        <p className="text-lg font-bold text-gray-900">
                          ⭐ {facilityRating.toFixed(1)}
                        </p>
                        <p className="text-xs text-gray-400">
                          {facilityReviewCount}件
                        </p>
                      </div>
                    )}
                </div>

                {facilityReviewsLoading ? (
                  <div className="mt-4 rounded-2xl bg-gray-50 p-5 text-center">
                    <p className="text-sm text-gray-500">
                      レビューを読み込んでいます...
                    </p>
                  </div>
                ) : facilityReviewCount > 0 ? (
                  <div className="mt-4 space-y-3">
                    {facilityReviews.map((review, index) => (
                      <div
                        key={`${review.created_at}-${index}`}
                        className="rounded-2xl bg-gray-50 p-4"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-sm font-bold tracking-wide text-gray-800">
                            {"★".repeat(review.rating)}
                            <span className="text-gray-300">
                              {"☆".repeat(5 - review.rating)}
                            </span>
                          </p>
                          <p className="shrink-0 text-xs text-gray-400">
                            {new Date(
                              review.created_at
                            ).toLocaleDateString("ja-JP")}
                          </p>
                        </div>

                        {review.comment && (
                          <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-gray-700">
                            {review.comment}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mt-4 rounded-2xl bg-gray-50 p-5 text-center">
                    <p className="text-sm text-gray-500">
                      まだレビューはありません。
                    </p>
                  </div>
                )}
              </div>

              <button
                onClick={handleFavoriteToggle}
                disabled={favoriteLoading}
                className={`mt-5 w-full rounded-2xl border px-5 py-4 text-sm font-bold transition ${
                  isFavorite
                    ? "border-pink-200 bg-pink-50 text-pink-600"
                    : "border-gray-200 bg-white text-gray-700"
                } disabled:opacity-50`}
              >
                {favoriteLoading
                  ? "処理中..."
                  : isFavorite
                    ? "♥ お気に入り済み"
                    : "♡ この施設をお気に入りに追加"}
              </button>

              <button
                onClick={() => setShowFacilityProfile(false)}
                className="mt-3 w-full rounded-2xl bg-black px-5 py-4 text-sm font-bold text-white active:bg-gray-800"
              >
                閉じる
              </button>
            </div>
          </div>
        </div>
      )}
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => { const redirectPath = resultRedirectPath; const shouldNavigate = navigateAfterResult; setOperationResult(null); setNavigateAfterResult(false); setResultRedirectPath(null); if (redirectPath) router.replace(redirectPath); else if (shouldNavigate) router.push(proxyMode ? "/performer/home" : "/performer/requests"); }} />
    </main>
  );
}
