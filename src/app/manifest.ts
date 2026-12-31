import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/shortcut",
    name: "MMatch",
    short_name: "MMatch",
    description: "音楽でつながる、演奏者と施設のマッチングサービス",
    start_url: "/shortcut?source=homescreen",
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    background_color: "#FFF8ED",
    theme_color: "#17324D",
    icons: [
      {
        src: "/mmatch-icon.svg",
        sizes: "192x192",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/mmatch-icon.svg",
        sizes: "512x512",
        type: "image/svg+xml",
        purpose: "maskable",
      },
    ],
    categories: ["music", "social"],
  };
}