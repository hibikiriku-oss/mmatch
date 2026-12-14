"use client";

import { useEffect, useState } from "react";

export default function PublicProfileVideo({ profileType, profileId }: { profileType: "performer" | "facility"; profileId: string }) {
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    fetch(`/api/public-profile-video?profileType=${profileType}&profileId=${encodeURIComponent(profileId)}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : { embedUrl: null })
      .then((data) => { if (active) setEmbedUrl(typeof data.embedUrl === "string" ? data.embedUrl : null); })
      .catch(() => { if (active) setEmbedUrl(null); });
    return () => { active = false; };
  }, [profileId, profileType]);
  if (!embedUrl) return null;
  return <section className="mt-4 rounded-2xl border border-gray-200 bg-white p-4">
    <h2 className="mb-3 font-bold text-gray-900">プロフィール動画</h2>
    <div className="aspect-video overflow-hidden rounded-xl bg-black">
      <iframe src={embedUrl} title="プロフィール動画" className="h-full w-full" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen loading="lazy" referrerPolicy="strict-origin-when-cross-origin" />
    </div>
  </section>;
}
