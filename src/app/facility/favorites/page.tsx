"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import liff from "@line/liff";
import FavoriteNotificationSettings from "@/components/FavoriteNotificationSettings";
import OperationResultModal from "@/components/OperationResultModal";
import FavoriteNotificationToggle from "@/components/FavoriteNotificationToggle";

type Performer = {
  id: string;
  name: string | null;
  area: string | null;
  instruments: string[] | null;
  genres: string[] | null;
  bio: string | null;
};

type User = {
  display_name: string | null;
  picture_url: string | null;
  user_type: string | null;
  avatar_type: "line" | "emoji" | "media" | null;
  avatar_emoji: string | null;
  performers?: Performer | Performer[] | null;
};

type ConditionMatch = { id: string; kind: "performer_request" | "live" | "lesson"; title: string; area: string | null; detailPath: string; dateLabel: string | null; ownerName: string | null };

type Favorite = {
  id: string;
  target_performer_id: string | null;
  notification_enabled?: boolean;
  created_at: string;
  users: User | User[] | null;
};

export default function FacilityFavoritesPage() {
  const router = useRouter();

  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [conditionMatches, setConditionMatches] = useState<ConditionMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [notificationSettings, setNotificationSettings] = useState<{ enabled: boolean; conditions: { areas?: string[]; genres?: string[]; instruments?: string[]; request_types?: string[] } }>({ enabled: false, conditions: {} });
  const [error, setError] = useState("");

  const [selectedFavorite, setSelectedFavorite] =
    useState<Favorite | null>(null);

  const [favoriteLoading, setFavoriteLoading] =
    useState(false);
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error"; title: string; message: string } | null>(null);

  useEffect(() => {
    const initialize = async () => {
      try {
        setLoading(true);
        setError("");

        await liff.init({
          liffId: process.env.NEXT_PUBLIC_LIFF_ID!,
          withLoginOnExternalBrowser: true,
        });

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

        const response = await fetch("/api/favorites", {
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
        });

        if (!response.ok) {
          throw new Error(
            "お気に入りの取得に失敗しました"
          );
        }

        const data = await response.json();

        setFavorites(data.favorites || []);
        setConditionMatches(data.conditionMatches || []);
        setNotificationSettings(data.notificationSettings ?? { enabled: false, conditions: {} });
      } catch (err) {
        console.error(err);
        setError(
          "お気に入りの取得に失敗しました"
        );
      } finally {
        setLoading(false);
      }
    };

    initialize();
  }, []);

  const getUser = (
    favorite: Favorite
  ): User | null => {
    if (!favorite.users) {
      return null;
    }

    if (Array.isArray(favorite.users)) {
      return favorite.users[0] ?? null;
    }

    return favorite.users;
  };

  const getPerformer = (
    favorite: Favorite
  ): Performer | null => {
    const user = getUser(favorite);

    if (!user || !user.performers) {
      return null;
    }

    if (Array.isArray(user.performers)) {
      return user.performers[0] ?? null;
    }

    return user.performers;
  };

  const performerFavorites =
    favorites.filter((favorite) => {
      const user = getUser(favorite);
      const performer = getPerformer(favorite);

      return (
        user?.user_type === "performer" &&
        performer !== null
      );
    });

  const handleRemoveFavorite = async (
    favorite: Favorite
  ) => {
    if (favoriteLoading) {
      return;
    }

    try {
      setFavoriteLoading(true);

      await liff.init({
        liffId: process.env.NEXT_PUBLIC_LIFF_ID!,
        withLoginOnExternalBrowser: true,
      });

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

      const response = await fetch(
        "/api/favorites",
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            targetPerformerId:
              favorite.target_performer_id,
          }),
        }
      );

      if (!response.ok) {
        throw new Error(
          "お気に入り解除に失敗しました"
        );
      }

      setFavorites((current) =>
        current.filter(
          (item) =>
            item.id !== favorite.id
        )
      );

      setSelectedFavorite(null);
      setOperationResult({ kind: "success", title: "お気に入りを解除しました", message: "演奏者をお気に入り一覧から解除しました。" });
    } catch (err) {
      console.error(err);
      setOperationResult({ kind: "error", title: "お気に入りを解除できませんでした", message: err instanceof Error ? err.message : "お気に入りの解除に失敗しました" });
    } finally {
      setFavoriteLoading(false);
    }
  };

  // プロフィールアイコン
  const renderAvatar = (
    user: User,
    size: "small" | "large"
  ) => {
    const sizeClass =
      size === "large"
        ? "h-16 w-16 text-3xl"
        : "h-14 w-14 text-2xl";

    if (
      user.avatar_type === "emoji" &&
      user.avatar_emoji
    ) {
      return (
        <div
          className={`flex shrink-0 items-center justify-center rounded-full bg-gray-100 ${sizeClass}`}
        >
          {user.avatar_emoji}
        </div>
      );
    }

    if (
      user.avatar_type !== "emoji" &&
      user.picture_url
    ) {
      return (
        <img
          src={user.picture_url}
          alt=""
          className={`shrink-0 rounded-full object-cover ring-2 ring-gray-100 ${sizeClass}`}
        />
      );
    }

    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-full bg-gray-100 ${sizeClass}`}
      >
        🎸
      </div>
    );
  };

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto min-h-screen bg-gray-50 px-4 py-8">
          <div className="animate-pulse space-y-5">
            <div className="h-4 w-28 bg-gray-200 rounded" />

            <div className="space-y-2">
              <div className="h-8 w-56 bg-gray-200 rounded" />
              <div className="h-4 w-72 bg-gray-200 rounded" />
            </div>

            <div className="bg-white rounded-2xl p-5 border border-gray-100">
              <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-full bg-gray-200" />
                <div className="flex-1 space-y-2">
                  <div className="h-5 w-32 bg-gray-200 rounded" />
                  <div className="h-4 w-24 bg-gray-200 rounded" />
                </div>
              </div>

              <div className="mt-4 h-4 w-40 bg-gray-200 rounded" />
              <div className="mt-2 h-4 w-48 bg-gray-200 rounded" />
            </div>

            <div className="bg-white rounded-2xl p-5 border border-gray-100">
              <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-full bg-gray-200" />
                <div className="flex-1 space-y-2">
                  <div className="h-5 w-32 bg-gray-200 rounded" />
                  <div className="h-4 w-24 bg-gray-200 rounded" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="min-h-screen bg-gray-50">
        <div className="max-w-md mx-auto min-h-screen px-4 py-6">
          <button
            onClick={() =>
              router.push("/facility/home")
            }
            className="inline-flex items-center text-sm font-medium text-gray-500 hover:text-gray-900"
          >
            ← ホームに戻る
          </button>

          <div className="mt-8 bg-white rounded-2xl border border-red-100 p-6 text-center shadow-sm">
            <div className="mx-auto w-12 h-12 rounded-full bg-red-50 flex items-center justify-center text-xl">
              !
            </div>

            <h1 className="mt-4 font-bold text-gray-900">
              読み込みに失敗しました
            </h1>

            <p className="mt-2 text-sm text-red-500">
              {error}
            </p>

            <button
              onClick={() =>
                window.location.reload()
              }
              className="mt-5 w-full rounded-xl bg-black px-4 py-3 text-sm font-bold text-white"
            >
              もう一度読み込む
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto min-h-screen px-4 pb-10">

        {/* ヘッダー */}
        <header className="pt-6">
          <button
            onClick={() =>
              router.push("/facility/home")
            }
            className="inline-flex items-center text-sm font-medium text-gray-500"
          >
            ← ホームに戻る
          </button>

          <div className="mt-6">
            <div className="flex items-center justify-between gap-3">
              <div>

                <h1 className="mt-1 text-2xl font-bold tracking-tight text-gray-900">
                  ⭐ お気に入り
                </h1>
              </div>

              <div className="shrink-0 rounded-full bg-white border border-gray-200 px-3 py-1.5">
                <span className="text-sm font-bold text-gray-900">
                  {performerFavorites.length}
                </span>
                <span className="ml-1 text-xs text-gray-500">
                  人
                </span>
              </div>
            </div>

            <p className="mt-2 text-sm leading-6 text-gray-500">
              気になる演奏者を保存して、
              お気に入りに登録して、次のオファーにつなげられます
            </p>
          </div>
        </header>

        <FavoriteNotificationSettings initialEnabled={notificationSettings.enabled} initialConditions={notificationSettings.conditions} returnTo="facility" />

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
                    <span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-bold text-violet-700">{item.kind === "lesson" ? "レッスン" : "ライブ"}</span>
                    <span className="text-xs text-green-700">募集中</span>
                  </div>
                  <p className="mt-2 font-bold text-gray-900">{item.title}</p>
                  <p className="mt-1 text-xs text-gray-500">{[item.area, item.dateLabel, item.ownerName].filter(Boolean).join(" ・ ")}</p>
                  <p className="mt-3 text-sm font-bold text-violet-700">{item.detailPath === "/facility/performers" ? "演奏者を確認する →" : "案件の詳細を見る →"}</p>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* お気に入り一覧 */}
        {performerFavorites.length === 0 ? (
          <section className="mt-8 rounded-2xl border border-gray-100 bg-white p-7 text-center shadow-sm">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-gray-100 text-3xl">
              ⭐
            </div>

            <h2 className="mt-5 text-lg font-bold text-gray-900">
              まだお気に入りがありません
            </h2>

            <p className="mt-2 text-sm leading-6 text-gray-500">
              気になる演奏者を見つけたら、
              お気に入りに登録しておくと
              お気に入りに登録した演奏者をすぐに確認できます
            </p>

            <button
              onClick={() =>
                router.push(
                  "/facility/performers"
                )
              }
              className="mt-6 w-full rounded-xl bg-black px-4 py-3.5 text-sm font-bold text-white shadow-sm"
            >
              🎹 演奏者を探す
            </button>
          </section>
        ) : (
          <section className="mt-6 space-y-3">
            {performerFavorites.map(
              (favorite) => {
                const user =
                  getUser(favorite);

                const performer =
                  getPerformer(favorite);

                if (!user || !performer) {
                  return null;
                }

                return (
                  <button
                    key={favorite.id}
                    onClick={() =>
                      setSelectedFavorite(
                        favorite
                      )
                    }
                    className="group w-full rounded-2xl border border-gray-100 bg-white p-4 text-left shadow-sm transition active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-4">
                      {renderAvatar(user, "small")}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h2 className="truncate text-lg font-bold text-gray-900">
                              {performer.name ||
                                "名前未設定"}
                            </h2>

                            {performer.area && (
                              <p className="mt-1 truncate text-sm text-gray-500">
                                📍 {performer.area}
                              </p>
                            )}
                          </div>

                          <span className="shrink-0 text-xl text-gray-300 transition group-hover:text-gray-500">
                            ›
                          </span>
                        </div>
                      </div>
                    </div>

                    {(performer.instruments?.length ||
                      performer.genres?.length) ? (
                      <div className="mt-4 flex flex-wrap gap-2">
                        {performer.instruments?.map(
                          (instrument) => (
                            <span
                              key={instrument}
                              className="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-600"
                            >
                              🎸 {instrument}
                            </span>
                          )
                        )}

                        {performer.genres?.map(
                          (genre) => (
                            <span
                              key={genre}
                              className="rounded-full bg-gray-50 px-3 py-1 text-xs font-medium text-gray-500 ring-1 ring-gray-200"
                            >
                              🎵 {genre}
                            </span>
                          )
                        )}
                      </div>
                    ) : null}
                  </button>
                );
              }
            )}
          </section>
        )}

        <p className="mt-10 text-center text-xs text-gray-400">
          気になる演奏者をお気に入りに登録できます
        </p>
      </div>

      {/* プロフィールモーダル */}
      {selectedFavorite && (
        <div
          className="fixed inset-0 z-50 bg-black/40"
          onClick={() =>
            setSelectedFavorite(null)
          }
        >
          <div
            className="absolute bottom-0 left-0 right-0 mx-auto max-h-[90vh] max-w-md overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 sm:rounded-3xl"
            onClick={(event) =>
              event.stopPropagation()
            }
          >
            {(() => {
              const user =
                getUser(selectedFavorite);

              const performer =
                getPerformer(selectedFavorite);

              if (!user || !performer) {
                return null;
              }

              return (
                <>
                  {/* モーダルヘッダー */}
                  <div className="sticky top-0 z-10 border-b border-gray-100 bg-white px-5 py-4">
                    <div className="flex items-center justify-between">
                      <h2 className="font-bold text-gray-900">
                        演奏者プロフィール
                      </h2>

                      <button
                        onClick={() =>
                          setSelectedFavorite(null)
                        }
                        className="flex h-9 w-9 items-center justify-center rounded-full bg-gray-100 text-gray-500"
                        aria-label="閉じる"
                      >
                        ×
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[calc(90vh-65px)] overflow-y-auto px-5 pb-6">
                    {/* プロフィール */}
                    <div className="pt-6">
                      <div className="flex items-center gap-4">
                        {renderAvatar(user, "large")}

                        <div className="min-w-0">
                          <h3 className="text-xl font-bold text-gray-900">
                            {performer.name ||
                              "名前未設定"}
                          </h3>

                          {user.display_name && (
                            <p className="mt-1 truncate text-sm text-gray-500">
                              LINE表示名：
                              {user.display_name}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* 詳細 */}
                    <div className="mt-7 space-y-5">
                      {performer.area && (
                        <div>
                          <p className="text-xs font-bold tracking-wide text-gray-400">
                            活動エリア
                          </p>
                          <p className="mt-1.5 text-sm text-gray-800">
                            📍 {performer.area}
                          </p>
                        </div>
                      )}

                      {performer.instruments &&
                        performer.instruments.length >
                          0 && (
                          <div>
                            <p className="text-xs font-bold tracking-wide text-gray-400">
                              楽器
                            </p>

                            <div className="mt-2 flex flex-wrap gap-2">
                              {performer.instruments.map(
                                (instrument) => (
                                  <span
                                    key={instrument}
                                    className="rounded-full bg-gray-100 px-3 py-1.5 text-xs font-medium text-gray-700"
                                  >
                                    🎸 {instrument}
                                  </span>
                                )
                              )}
                            </div>
                          </div>
                        )}

                      {performer.genres &&
                        performer.genres.length >
                          0 && (
                          <div>
                            <p className="text-xs font-bold tracking-wide text-gray-400">
                              ジャンル
                            </p>

                            <div className="mt-2 flex flex-wrap gap-2">
                              {performer.genres.map(
                                (genre) => (
                                  <span
                                    key={genre}
                                    className="rounded-full bg-gray-50 px-3 py-1.5 text-xs font-medium text-gray-600 ring-1 ring-gray-200"
                                  >
                                    🎵 {genre}
                                  </span>
                                )
                              )}
                            </div>
                          </div>
                        )}

                      {performer.bio && (
                        <div>
                          <p className="text-xs font-bold tracking-wide text-gray-400">
                            自己紹介
                          </p>

                          <div className="mt-2 rounded-xl bg-gray-50 p-4">
                            <p className="whitespace-pre-wrap text-sm leading-6 text-gray-700">
                              {performer.bio}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* アクション */}
                    <div className="mt-8 space-y-3">
                      <FavoriteNotificationToggle favoriteId={selectedFavorite.id} initialEnabled={selectedFavorite.notification_enabled !== false} />
                      <button
                        onClick={() =>
                          handleRemoveFavorite(
                            selectedFavorite
                          )
                        }
                        disabled={
                          favoriteLoading
                        }
                        className="w-full rounded-xl border border-red-200 bg-white px-4 py-3.5 text-sm font-bold text-red-600 disabled:opacity-50"
                      >
                        {favoriteLoading
                          ? "変更しています..."
                          : "♥ お気に入りを解除"}
                      </button>

                      <button
                        onClick={() =>
                          setSelectedFavorite(
                            null
                          )
                        }
                        className="w-full rounded-xl bg-gray-100 px-4 py-3.5 text-sm font-bold text-gray-700"
                      >
                        閉じる
                      </button>
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
    </main>
  );
}