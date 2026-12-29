import type { LineMessage } from "@/lib/line";

const LIFF_ID = process.env.NEXT_PUBLIC_LIFF_ID?.trim() ?? "";
const LIFF_URL = /^\\d+-[A-Za-z0-9_-]+$/.test(LIFF_ID)
  ? `https://miniapp.line.me/${LIFF_ID}`
  : null;

export function buildRegistrationNotice(input: {
  audience: "admin" | "user";
  title: string;
  description: string;
  buttonLabel: string;
}): LineMessage {
  const isAdmin = input.audience === "admin";
  const bandColor = isAdmin ? "#6D4CC3" : "#2563A6";
  const appUrl = LIFF_URL ? (isAdmin ? `${LIFF_URL}/admin/approvals` : LIFF_URL) : null;

  if (!appUrl) {
    return {
      type: "text",
      text: [input.title, input.description].filter(Boolean).join("\n"),
    };
  }

  return {
    type: "flex",
    altText: input.title,
    contents: {
      type: "bubble",
      body: {
        type: "box",
        layout: "vertical",
        paddingAll: "0px",
        contents: [
          {
            type: "box",
            layout: "vertical",
            backgroundColor: bandColor,
            paddingAll: "16px",
            contents: [
              {
                type: "text",
                text: input.title,
                color: "#FFFFFF",
                weight: "bold",
                size: "lg",
                wrap: true,
              },
            ],
          },
          {
            type: "box",
            layout: "vertical",
            paddingAll: "16px",
            spacing: "md",
            contents: [
              {
                type: "text",
                text: input.description,
                color: "#333333",
                size: "sm",
                wrap: true,
              },
            ],
          },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        paddingAll: "12px",
        contents: [
          {
            type: "button",
            style: "primary",
            color: bandColor,
            action: {
              type: "uri",
              label: input.buttonLabel,
              uri: appUrl,
            },
          },
        ],
      },
    },
  };
}
