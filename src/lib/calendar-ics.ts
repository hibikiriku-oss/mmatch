export type CalendarExportItem = {
  id: string;
  title: string;
  date: string;
  start: string;
  end: string | null;
  place: string;
  description: string;
};

const escapeIcs = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
const icsDate = (date: string, time: string) =>
  `${date.replace(/-/g, "")}T${time.replace(/:/g, "").slice(0, 4)}00`;

export function downloadCalendarIcs(events: CalendarExportItem[], filename: string) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MMatch//Calendar//JA",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\\.\\d{3}/, "");

  for (const event of events) {
    const [hour, minute] = event.start.split(":").map(Number);
    const total = (hour * 60 + minute + 60) % (24 * 60);
    const endTime = event.end || `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escapeIcs(event.id)}@mmatch`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=Asia/Tokyo:${icsDate(event.date, event.start)}`,
      `DTEND;TZID=Asia/Tokyo:${icsDate(event.date, endTime)}`,
      `SUMMARY:${escapeIcs(event.title)}`,
      `LOCATION:${escapeIcs(event.place)}`,
      `DESCRIPTION:${escapeIcs(event.description)}`,
      "END:VEVENT",
    );
  }

  lines.push("END:VCALENDAR");
  const blob = new Blob(["\\uFEFF" + lines.join("\\r\\n")], {
    type: "text/calendar;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
