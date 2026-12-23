"use client";

type FloatingFormErrorProps = {
  message: string;
  onDismiss: () => void;
};

export default function FloatingFormError({ message, onDismiss }: FloatingFormErrorProps) {
  if (!message) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] px-4" role="presentation">
      <div
        role="alert"
        aria-live="assertive"
        className="pointer-events-auto mx-auto flex max-w-xl items-start gap-3 rounded-xl border border-red-300 bg-white px-4 py-3 text-sm text-red-800 shadow-2xl"
      >
        <span className="shrink-0 font-bold text-red-700">入力内容を確認してください</span>
        <p className="min-w-0 flex-1 whitespace-pre-wrap">{message}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="エラーを閉じる"
          className="shrink-0 rounded-md px-2 text-lg font-bold leading-5 text-red-700 hover:bg-red-50"
        >
          ×
        </button>
      </div>
    </div>
  );
}
