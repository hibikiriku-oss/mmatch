import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";
export const runtime = "nodejs";

export default async function AppleIcon() {
  const icon = await readFile(join(process.cwd(), "public", "mmatch-line-icon.webp"));
  const iconData = `data:image/webp;base64,${icon.toString("base64")}`;

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", overflow: "hidden" }}>
        <img
          src={iconData}
          width="180"
          height="180"
          style={{ width: "100%", height: "100%", objectFit: "contain" }}
        />
      </div>
    ),
    size
  );
}
