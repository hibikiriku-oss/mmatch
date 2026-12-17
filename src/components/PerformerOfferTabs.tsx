"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

type OfferTab = "requests" | "invitations" | "events";

const tabs: { key: OfferTab; label: string; href: string }[] = [
  { key: "requests", label: "依頼", href: "/performer/requests?type=performance" },
  { key: "invitations", label: "招待", href: "/performer/invitations" },
  { key: "events", label: "イベント", href: "/performer/requests?type=event" },
];

export default function PerformerOfferTabs({ activeTab }: { activeTab: OfferTab }) {
  const router = useRouter();

  useEffect(() => {
    tabs.forEach((tab) => router.prefetch(tab.href));
  }, [router]);

  return (
    <nav className="mt-4 grid grid-cols-3 gap-2" role="tablist" aria-label="オファーの種類">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={activeTab === tab.key}
          onClick={() => {
            if (tab.key === "requests" || tab.key === "events") {
              window.dispatchEvent(new CustomEvent("performer-offer-tab-change", {
                detail: { type: tab.key === "events" ? "event" : "performance" },
              }));
            }
            router.push(tab.href);
          }}
          className={`rounded-xl border px-3 py-3 text-sm font-bold transition ${activeTab === tab.key ? "border-blue-600 bg-blue-600 text-white" : "border-gray-200 bg-white text-gray-700 active:bg-gray-50"}`}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  );
}
