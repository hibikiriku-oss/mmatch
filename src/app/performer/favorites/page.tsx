"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import FavoriteNotificationSettings from "@/components/FavoriteNotificationSettings";
import OperationResultModal from "@/components/OperationResultModal";
import FavoriteNotificationToggle from "@/components/FavoriteNotificationToggle";

type Facility = {
  id: string;
  name: string | null;
  facility_type: string | null;
  description: string | null;
};

type Performer = { id: string; name: string | null; area: string | null; instruments: string[] | null; genres: string[] | null; bio: string | null };

type FavoriteUser = {
  display_name: string | null;
  picture_url: string | null;
  user_type: string | null;
  avatar_type: "line" | "emoji" | "media" | null;
  avatar_emoji: string | null;
  performers?: Performer | Performer[] | null;
  facilities:
    | Facility
    | Facility[]
    | null;
};

type ConditionMatch = { id: string; kind: "performer_request" | "live" | "lesson"; title: string; area: string | null; detailPath: string; dateLabel: string | null; ownerName: string | null };

type Favorite = {
  id: string;
  target_facility_id: string | null;
  target_performer_id?: string | null;
  notification_enabled?: boolean;
  created_at: string;
  users:
    | FavoriteUser
    | FavoriteUser[]
    | null;
};

function FacilityAvatar({
  user,
  size = "large",
}: {
  user: FavoriteUser | null;
  size?: "large" | "small";
}) {
  const sizeClass =
    size === "large"
      ? "w-16 h-16 text-3xl rounded-2xl"
      : "w-20 h-20 text-4xl rounded-2xl";

  if (
    user?.avatar_type === "emoji" &&
    user.avatar_emoji
  ) {
    return (
      <div
        className={`${sizeClass} bg-gray-100 flex items-center justify-center shrink-0`}
      >
        {user.avatar_emoji}
      </div>
    );
  }

  if (
    user?.avatar_type !== "emoji" &&
    user?.picture_url
  ) {
    return (
      <img
        src={user.picture_url}
        alt=""
        className={`${sizeClass} object-cover shrink-0`}
      />
    );
  }

  return (
    <div
      className={`${sizeClass} bg-gray-100 flex items-center justify-center shrink-0`}
    >
      🏢
    </div>
  );
}

export default function PerformerFavoritesPage() {
  const router = useRouter();

  const [favorites, setFavorites] =
    useState<Favorite[]>([]);

  const [conditionMatches, setConditionMatches] = useState<ConditionMatch[]>([]);

  const [notificationSettings, setNotificationSettings] = useState<{ enabled: boolean; conditions: { areas?: string[]; genres?: string[]; instruments?: string[]; request_types?: string[] } }>({ enabled: false, conditions: {} });

  const [loading, setLoading] =
    useState(true);

  const [error, setError] =
    useState("");

  const [selectedFacility, setSelectedFacility] =
    useState<{
      user: FavoriteUser;
      facility: Facility;
    } | null>(null);

  const [removingFavoriteId, setRemovingFavoriteId] =
    useState<string | null>(null);
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  useEffect(() => {
    async function initialize() {
      try {
        const liffId =
          process.env.NEXT_PUBLIC_LIFF_ID;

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

        const accessToken = liff.getAccessToken();

        if (!accessToken) {
          throw new Error(
            "LINEアクセストークンを取得できません。再ログインしてください。"
          );
        }

        const response = await fetch(
          "/api/favorites",
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          }
        );

        const data =
          await response.json();

        if (!response.ok) {
          throw new Error(
            data.error ||
              "お気に入りの取得に失敗しました"
          );
        }

        setFavorites(data.favorites ?? []);
        setConditionMatches(data.conditionMatches ?? []);
        setNotificationSettings(data.notificationSettings ?? { enabled: false, conditions: {} });
      } catch (error) {
        console.error(
          "お気に入り一覧取得エラー:",
          error
        );

        setError(
          error instanceof Error
            ? error.message
            : "お気に入りの取得中にエラーが発生しました"
        );
      } finally {
        setLoading(false);
      }
    }

    initialize();
  }, []);

  const getFavoriteUser = (
    favorite: Favorite
  ): FavoriteUser | null => {
    if (Array.isArray(favorite.users)) {
      return favorite.users[0] ?? null;
    }

    return favorite.users;
  };

  const getFavoriteFacility = (
    user: FavoriteUser | null
  ): Facility | null => {
    if (!user?.facilities) {
      return null;
    }

    if (Array.isArray(user.facilities)) {
      return user.facilities[0] ?? null;
    }

    return user.facilities;
  };

  const getFavoritePerformer = (user: FavoriteUser | null): Performer | null => {
    if (!user?.performers) return null;
    return Array.isArray(user.performers) ? user.performers[0] ?? null : user.performers;
  };

  const handleFacilityProfile = (
    favorite: Favorite
  ) => {
    const user =
      getFavoriteUser(favorite);

    const facility =
      getFavoriteFacility(user);

    if (!user || !facility) {
      alert(
        "施設プロフィール情報を取得できませんでした。"
      );
      return;
    }

    setSelectedFacility({
      user,
      facility,
    });
  };

  const handleRemoveFavorite = async (
    favorite: Favorite
  ) => {
    const user =
      getFavoriteUser(favorite);

    if (!user) {
      alert(
        "お気に入り情報を取得できませんでした。"
      );
      return;
    }

    const facility =
      getFavoriteFacility(user);

    const performer = getFavoritePerformer(user);
    const facilityName = facility?.name || performer?.name || user.display_name || "このユーザー";

    const confirmed =
      window.confirm(
        `${facilityName}をお気に入りから解除しますか？`
      );

    if (!confirmed) {
      return;
    }

    try {
      setRemovingFavoriteId(
        favorite.id
      );

      const liffId =
        process.env.NEXT_PUBLIC_LIFF_ID;

      if (!liffId) {
        throw new Error(
          "NEXT_PUBLIC_LIFF_IDが設定されていません"
        );
      }

      if (!liff.isLoggedIn()) {
        liff.login();
        return;
      }

      const accessToken = liff.getAccessToken();

      if (!accessToken) {
        throw new Error(
          "LINEの本人確認情報を取得できません。再ログインしてください。"
        );
      }

      const response = await fetch(
        "/api/favorites",
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(favorite.target_performer_id
            ? { targetPerformerId: favorite.target_performer_id }
            : { targetFacilityId: favorite.target_facility_id }),
        }
      );

      const data =
        await response.json();

      if (!response.ok) {
        throw new Error(
          data.error ||
            "お気に入りの解除に失敗しました"
        );
      }

      setFavorites((currentFavorites) =>
        currentFavorites.filter(
          (item) =>
            item.id !== favorite.id
        )
      );

      setSelectedFacility(null);
      setOperationResult({ kind: "success", title: "お気に入りを解除しました", message: `${facilityName}をお気に入り一覧から解除しました。` });
    } catch (error) {
      console.error(
        "お気に入り解除エラー:",
        error
      );

      setOperationResult({ kind: "error", title: "お気に入りを解除できませんでした", message: error instanceof Error ? error.message : "お気に入りの解除中にエラーが発生しました" });
    } finally {
      setRemovingFavoriteId(null);
    }
  };

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto min-h-screen px-5 py-6">
          <header>
            <button
              onClick={() =>
                router.push(
                  "/performer/mypage"
                )
              }
              className="text-sm text-gray-500"
            >
              ← マイページに戻る
            </button>

            <div className="mt-6">

              <h1 className="text-2xl font-bold mt-1">
                ⭐ お気に入り
              </h1>

              <p className="text-sm text-gray-500 mt-2">
                お気に入りに登録した施設・演奏者を確認できます
              </p>
            </div>
          </header>

          <div className="mt-10 bg-white rounded-2xl p-8 text-center shadow-sm">
            <div className="text-4xl">
              ⭐
            </div>

            <p className="mt-4 text-gray-600">
              お気に入りを読み込んでいます...
            </p>
          </div>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto min-h-screen px-5 py-6">
          <button
            onClick={() =>
              router.push(
                "/performer/mypage"
              )
            }
            className="text-sm text-gray-500"
          >
            ← マイページに戻る
          </button>

          <div className="mt-6">

            <h1 className="text-2xl font-bold mt-1">
              ⭐ お気に入り
            </h1>
          </div>

          <div className="mt-8 bg-red-50 border border-red-200 rounded-2xl p-5">
            <div className="flex items-start gap-3">
              <div className="text-xl">
                ⚠️
              </div>

              <div>
                <p className="font-bold text-red-700">
                  お気に入りを取得できませんでした
                </p>

                <p className="text-sm text-red-600 mt-1">
                  {error}
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto min-h-screen px-5 py-6 pb-10">

        {/* ヘッダー */}
        <header>
          <button
            onClick={() =>
              router.push(
                "/performer/mypage"
              )
            }
            className="text-sm text-gray-500"
          >
            ← マイページに戻る
          </button>

          <div className="mt-6">
            <div className="flex items-center justify-between">
              <div>

                <h1 className="text-2xl font-bold mt-1">
                  ⭐ お気に入り
                </h1>
              </div>

              <div className="bg-yellow-50 border border-yellow-100 rounded-2xl px-4 py-3 text-center">
                <p className="text-xl font-bold text-yellow-700">
                  {favorites.length}
                </p>

                <p className="text-[11px] text-yellow-600">
                  件
                </p>
              </div>
            </div>

            <p className="text-sm text-gray-500 mt-3">
              お気に入りの施設・演奏者を確認できます。新着情報の通知も設定できます
            </p>
          </div>
        </header>

        <FavoriteNotificationSettings initialEnabled={notificationSettings.enabled} initialConditions={notificationSettings.conditions} returnTo="performer" />

        {conditionMatches.length > 0 && (
          <section className="mt-6">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-bold text-gray-900">🔔 通知条件に合う募集中の案件</h2>
              <span className="text-xs text-gray-500">{conditionMatches.length}件</span>
            </div>
            <div className="space-y-3">
              {conditionMatches.map((item) => (
                <button key={`${item.kind}:${item.id}`} type="button" onClick={() => router.push(item.detailPath)} className="w-full rounded-2xl border border-violet-100 bg-white p-4 text-left shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-bold text-violet-700">{item.kind === "lesson" ? "レッスン" : item.kind === "live" ? "ライブ" : "演奏者募集"}</span>
                    <span className="text-xs text-green-700">募集中</span>
                  </div>
                  <p className="mt-2 font-bold text-gray-900">{item.title}</p>
                  <p className="mt-1 text-xs text-gray-500">{[item.area, item.dateLabel, item.ownerName].filter(Boolean).join(" ・ ")}</p>
                  <p className="mt-3 text-sm font-bold text-violet-700">案件の詳細を見る →</p>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* 空状態 */}
        {favorites.length === 0 ? (
          <div className="mt-8 bg-white rounded-3xl p-8 text-center shadow-sm border border-gray-100">
            <div className="w-20 h-20 mx-auto rounded-full bg-yellow-50 flex items-center justify-center text-4xl">
              ⭐
            </div>

            <h2 className="text-lg font-bold mt-5">
              まだお気に入りはありません
            </h2>

            <p className="text-sm text-gray-500 mt-2 leading-6">
              気になる施設や演奏者をお気に入りに登録できます。
            </p>

            <div className="mt-6 space-y-2">
              <button type="button" onClick={() => router.push("/performer/requests")} className="w-full rounded-2xl bg-black p-4 font-bold text-white">
                🔍 演奏案件を探す
              </button>
              <button type="button" onClick={() => router.push("/performer/performers")} className="w-full rounded-2xl border border-gray-200 bg-white p-4 font-bold text-gray-800">
                🎹 演奏者を探す
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-7 space-y-4">
            {favorites.map((favorite) => {
              const user =
                getFavoriteUser(favorite);

              const facility = getFavoriteFacility(user);
              const performer = getFavoritePerformer(user);

              if (user?.user_type === "performer" && performer) {
                return (
                  <div key={favorite.id} className="rounded-3xl border border-gray-100 bg-white p-5 shadow-sm">
                    <div className="flex items-center gap-3">
                      <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-gray-100 text-2xl">
                        {user.picture_url ? <img src={user.picture_url} alt="" className="h-full w-full object-cover" /> : "🎹"}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h2 className="truncate font-bold text-lg">{performer.name || user.display_name || "演奏者"}</h2>
                        <p className="mt-1 text-sm text-gray-500">{performer.area || "活動エリア未設定"} ・ 演奏者</p>
                      </div>
                    </div>
                    {(performer.instruments?.length || performer.genres?.length) ? <p className="mt-3 text-xs text-gray-600">{[...(performer.instruments ?? []), ...(performer.genres ?? [])].join("・")}</p> : null}
                    <div className="mt-4 space-y-2">
                      <FavoriteNotificationToggle favoriteId={favorite.id} initialEnabled={favorite.notification_enabled !== false} />
                      <button type="button" onClick={() => handleRemoveFavorite(favorite)} className="w-full rounded-xl px-3 py-2 text-sm text-red-600">お気に入りから解除</button>
                    </div>
                  </div>
                );
              }

              const isRemoving =
                removingFavoriteId ===
                favorite.id;

              const facilityName =
                facility?.name ||
                user?.display_name ||
                "施設";

              return (
                <div
                  key={favorite.id}
                  className="bg-white rounded-3xl p-5 shadow-sm border border-gray-100"
                >
                  {/* 施設情報 */}
                  <div className="flex items-start gap-4">
                    <FacilityAvatar user={user} />

                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h2 className="font-bold text-lg truncate">
                            {facilityName}
                          </h2>

                          <p className="text-sm text-gray-500 mt-1">
                            {facility?.facility_type ||
                              "施設"}
                          </p>
                        </div>

                        <span className="shrink-0 bg-yellow-50 text-yellow-700 text-xs font-bold px-2.5 py-1 rounded-full">
                          ⭐ お気に入り
                        </span>
                      </div>

                    </div>
                  </div>

                  {/* アクション */}
                  <div className="mt-5 space-y-2 border-t border-gray-100 pt-4">
                    <FavoriteNotificationToggle favoriteId={favorite.id} initialEnabled={favorite.notification_enabled !== false} />
                    <button
                      onClick={() =>
                        handleFacilityProfile(
                          favorite
                        )
                      }
                      className="w-full bg-black text-white rounded-2xl p-3.5 font-bold"
                    >
                      施設プロフィールを見る
                    </button>

                    <button
                      onClick={() =>
                        handleRemoveFavorite(
                          favorite
                        )
                      }
                      disabled={isRemoving}
                      className="w-full mt-2.5 text-gray-500 rounded-2xl p-3 text-sm font-medium disabled:opacity-50"
                    >
                      {isRemoving
                        ? "解除しています..."
                        : "お気に入りから解除"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* プロフィールモーダル */}
        {selectedFacility && (
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-end justify-center"
            onClick={() =>
              setSelectedFacility(null)
            }
          >
            <div
              className="w-full max-w-md bg-white rounded-t-3xl max-h-[88vh] overflow-y-auto"
              onClick={(event) =>
                event.stopPropagation()
              }
            >
              {/* モーダルヘッダー */}
              <div className="sticky top-0 bg-white border-b px-5 py-4 flex items-center justify-between z-10">
                <div>
                  <p className="text-xs font-bold text-gray-400">
                    FACILITY PROFILE
                  </p>

                  <h2 className="text-lg font-bold mt-0.5">
                    施設プロフィール
                  </h2>
                </div>

                <button
                  onClick={() =>
                    setSelectedFacility(null)
                  }
                  className="w-9 h-9 rounded-full bg-gray-100 text-gray-500 text-xl"
                  aria-label="閉じる"
                >
                  ×
                </button>
              </div>

              <div className="p-5">
                {/* プロフィール */}
                <div className="flex items-center gap-4">
                  <FacilityAvatar
                    user={selectedFacility.user}
                    size="small"
                  />

                  <div className="min-w-0">
                    <h3 className="text-xl font-bold">
                      {selectedFacility.facility
                        .name ||
                        selectedFacility.user
                          .display_name ||
                        "施設"}
                    </h3>

                    <p className="text-sm text-gray-500 mt-1">
                      {selectedFacility.facility
                        .facility_type ||
                        "施設"}
                    </p>
                  </div>
                </div>

                <div className="mt-7 space-y-6">

                  <section>
                    <p className="text-sm text-gray-500 leading-relaxed">
                      施設登録住所は公開されません。開催場所は各募集の詳細で確認してください
                    </p>
                  </section>

                  {/* 施設説明 */}
                  <section>
                    <p className="text-xs font-bold text-gray-400">
                      ABOUT
                    </p>

                    <h4 className="font-bold mt-1">
                      📝 施設について
                    </h4>

                    <p className="text-gray-700 mt-2 leading-6 whitespace-pre-wrap">
                      {selectedFacility.facility
                        .description ||
                        "施設の説明は登録されていません"}
                    </p>
                  </section>

                  {/* お気に入り状態 */}
                  <section className="bg-yellow-50 border border-yellow-100 rounded-2xl p-4">
                    <p className="text-sm font-bold text-yellow-700">
                      ⭐ お気に入り登録中
                    </p>

                    <p className="text-sm text-yellow-700/80 mt-1">
                      この施設をお気に入りに登録しています。
                    </p>
                  </section>

                  <button
                    onClick={() =>
                      handleRemoveFavorite(
                        favorites.find(
                          (favorite) =>
                            favorite.target_facility_id ===
                            selectedFacility.facility.id
                        ) ?? {
                          id: "",
                          target_facility_id:
                            selectedFacility.facility.id,
                          created_at: "",
                          users:
                            selectedFacility.user,
                        }
                      )
                    }
                    disabled={
                      removingFavoriteId !==
                      null
                    }
                    className="w-full border border-red-200 text-red-600 rounded-2xl p-4 font-bold disabled:opacity-50"
                  >
                    {removingFavoriteId
                      ? "解除しています..."
                      : "お気に入りから解除"}
                  </button>

                  <button
                    onClick={() =>
                      setSelectedFacility(null)
                    }
                    className="w-full bg-black text-white rounded-2xl p-4 font-bold"
                  >
                    閉じる
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </main>
  );
}