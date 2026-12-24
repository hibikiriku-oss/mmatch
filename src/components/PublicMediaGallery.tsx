"use client";

import { useEffect, useState } from "react";

type MediaItem = { id: string; slotIndex: number; url: string; width: number; height: number };

export default function PublicMediaGallery({ scopeType, scopeId, title = "掲載画像" }: {
  scopeType: "performer_profile" | "facility_profile" | "performance_request" | "lesson_offer" | "live_event";
  scopeId: string;
  title?: string;
}) {
  const [media, setMedia] = useState<MediaItem[]>([]);
  useEffect(() => {
    let active = true;
    fetch(`/api/public-media-assets?scopeType=${encodeURIComponent(scopeType)}&scopeId=${encodeURIComponent(scopeId)}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return { media: [] };
        return response.json();
      })
      .then((data) => { if (active) setMedia(Array.isArray(data.media) ? data.media : []); })
      .catch(() => { if (active) setMedia([]); });
    return () => { active = false; };
  }, [scopeId, scopeType]);
  if (!media.length) return null;
  return <section className="rounded-2xl border border-gray-200 bg-white p-4">
    <h2 className="mb-3 font-bold text-gray-900">{title}</h2>
    <div className="grid grid-cols-2 gap-3">
      {media.map((item) => <a key={item.id} href={item.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl bg-gray-100">
        <img src={item.url} alt={title} loading="lazy" className="aspect-square h-full w-full object-cover" />
      </a>)}
    </div>
  </section>;
}
