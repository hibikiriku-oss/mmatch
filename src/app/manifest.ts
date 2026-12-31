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
        src: "/mmatch-line-icon.webp",
        sizes: "512x512",
        type: "image/webp",
        purpose: "any",
      },
    ],
    categories: ["music", "social"],
  };
}
