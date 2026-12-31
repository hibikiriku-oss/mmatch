import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "#FFF8ED", borderRadius: 34 }}>
        <svg width="150" height="126" viewBox="0 0 512 400">
          <circle cx="151" cy="132" r="30" fill="#25A7A1" />
          <circle cx="361" cy="132" r="30" fill="#F2A65A" />
          <path d="M78 326c-7-17-5-44 2-72l28-83c13-37 38-58 70-58 29 0 53 18 68 49l22 48-32 35-26-48c-9-17-20-25-32-20-11 4-17 18-22 35l-23 87c-8 30-43 48-55 27Z" fill="#25A7A1" />
          <path d="M434 326c7-17 5-44-2-72l-28-83c-13-37-38-58-70-58-29 0-53 18-68 49l-22 48 32 35 26-48c9-17 20-25 32-20 11 4 17 18 22 35l23 87c8 30 43 48 55 27Z" fill="#F2A65A" />
          <path d="M245 213c0-13 10-23 23-23s23 10 23 23v65l39-12v28l-40 12v17c0 27-19 47-45 47-22 0-39-15-39-35 0-24 20-42 46-42 5 0 9 1 13 2v-82c0-13 10-23 23-23Z" fill="#17324D" />
          <path d="M244 65v28M203 81l13 23M285 81l-13 23" fill="none" stroke="#F2A65A" strokeWidth="15" strokeLinecap="round" />
        </svg>
        <div style={{ marginTop: -4, color: "#17324D", fontSize: 25, fontWeight: 800, letterSpacing: -1 }}>MMatch</div>
      </div>
    ),
    size
  );
}
