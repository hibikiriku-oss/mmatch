import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", overflow: "hidden" }}>
        <img
          src="https://mmatch-app.vercel.app/mmatch-line-icon.webp"
          width="180"
          height="180"
          style={{ width: "100%", height: "100%", objectFit: "cover", transform: "scale(1.12)" }}
        />
      </div>
    ),
    size
  );
}
