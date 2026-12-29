import Link from "next/link";

export default function HomeScreenShortcutLink() {
  return (
    <Link
      href="/shortcut"
      className="mb-4 flex items-center gap-3 rounded-xl border border-blue-200 bg-white p-3 shadow-sm transition active:bg-blue-50"
      aria-label="MMatchをホーム画面に追加する方法"
    >
      <img
        src="/mmatch-icon.svg"
        alt=""
        width="56"
        height="56"
        className="h-14 w-14 shrink-0 rounded-xl"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-gray-900">MMatchをホーム画面に追加</span>
        <span className="mt-1 block text-xs text-gray-600">アイコンからすぐに開けます（iPhone・Android）</span>
      </span>
      <span aria-hidden="true" className="text-xl text-blue-700">›</span>
    </Link>
  );
}
