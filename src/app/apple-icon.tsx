import { ImageResponse } from "next/og";
import icon from "../../public/mmatch-line-icon.webp";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", overflow: "hidden" }}>
        <img
          src={icon.src}
          width="180"
          height="180"
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      </div>
    ),
    size
  );
}
