import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://mmatch-app.vercel.app"),
  title: "MMatch",
  description: "演奏者と施設をつなぐマッチングサービス MMatch",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/mmatch-pwa-icon.svg", type: "image/svg+xml" },
      { url: "/mmatch-line-icon.webp", type: "image/webp" },
    ],
  },
  appleWebApp: {
    capable: true,
    title: "MMatch",
    statusBarStyle: "default",
  },
  openGraph: {
    title: "MMatch",
    description: "音楽でつながる、新しい出会い",
    url: "https://mmatch-app.vercel.app/",
    siteName: "MMatch",
    locale: "ja_JP",
    type: "website",
    images: [
      {
        url: "/ogp.png",
        width: 1733,
        height: 908,
        alt: "MMatch - 音楽でつながる、新しい出会い",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "MMatch",
    description: "音楽でつながる、新しい出会い",
    images: ["/ogp.png"],
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="ja"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <link rel="preload" as="image" href="/mmatch-splash-logo.jpg" type="image/jpeg" fetchPriority="high" />
        <link rel="preload" as="image" href="/mmatch-pwa-icon.svg" type="image/svg+xml" fetchPriority="high" />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
