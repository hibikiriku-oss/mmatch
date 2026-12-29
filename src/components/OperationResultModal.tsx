"use client";

type OperationResultModalProps = {
  open: boolean;
  kind: "success" | "error" | "info";
  title: string;
  message: string;
  onClose: () => void;
};

export default function OperationResultModal({
  open, kind, title, message, onClose,
}: OperationResultModalProps) {
  if (!open) return null;
  const palette = kind === "success"
    ? "bg-emerald-100 text-emerald-700"
    : kind === "error"
      ? "bg-red-100 text-red-700"
      : "bg-blue-100 text-blue-700";
  const symbol = kind === "success" ? "✓" : kind === "error" ? "!" : "i";

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 px-4 py-6" role="presentation">
      <section role="alertdialog" aria-modal="true" aria-labelledby="operation-result-title" aria-describedby="operation-result-message" className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <div className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full text-2xl font-bold ${palette}`}>{symbol}</div>
        <h2 id="operation-result-title" className="mt-4 text-center text-lg font-bold text-gray-900">{title}</h2>
        <p id="operation-result-message" className="mt-3 whitespace-pre-wrap break-words text-center text-sm leading-6 text-gray-600">{message}</p>
        <button type="button" autoFocus onClick={onClose} className="mt-6 w-full rounded-xl bg-black px-4 py-3 font-bold text-white">OK</button>
      </section>
    </div>
  );
}
