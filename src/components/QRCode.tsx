"use client";

import { useMemo } from "react";
import { encodeQrCode } from "@/lib/qr-code";

export default function QRCode({ value, size = 280, label = "同日参加QRコード" }: {
  value: string;
  size?: number;
  label?: string;
}) {
  const result = useMemo(() => {
    try {
      return { matrix: encodeQrCode(value), error: "" };
    } catch (error) {
      return { matrix: null, error: error instanceof Error ? error.message : "QRコードを作成できませんでした。" };
    }
  }, [value]);

  if (result.error || !result.matrix) {
    return <p role="alert" className="text-sm text-red-700">{result.error || "QRコードを作成できませんでした。"}</p>;
  }

  const cells: string[] = [];
  result.matrix.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) cells.push(`M${x + 4} ${y + 4}h1v1h-1z`);
  }));

  return (
    <svg role="img" aria-label={label} viewBox="0 0 45 45" width={size} height={size}
      shapeRendering="crispEdges" className="h-auto max-w-full">
      <rect width="45" height="45" fill="#ffffff" />
      <path d={cells.join("")} fill="#000000" />
    </svg>
  );
}
