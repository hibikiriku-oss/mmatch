import { ImageResponse } from "next/og";

export const size = {
  width: 180,
  height: 180,
};

export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          position: "relative",
          background: "linear-gradient(135deg, #111827 0%, #263b63 100%)",
          color: "#ffffff",
          fontSize: 116,
          fontWeight: 800,
          letterSpacing: "-10px",
        }}
      >
        M
        <div
          style={{
            position: "absolute",
            right: 20,
            bottom: 18,
            width: 58,
            height: 58,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 29,
            background: "linear-gradient(135deg, #8be9fd 0%, #a7f3d0 100%)",
            color: "#111827",
            fontSize: 38,
            fontWeight: 700,
          }}
        >
          ♪
        </div>
      </div>
    ),
    size
  );
}
