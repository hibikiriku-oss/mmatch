import "server-only";

type SafeErrorMetadata = {
  code?: unknown;
  status?: unknown;
  name?: unknown;
};

function safeToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const token = value.slice(0, 80);
  return /^[A-Za-z0-9_.-]+$/.test(token) ? token : undefined;
}

/**
 * Log only bounded diagnostic metadata. Database/provider messages and
 * arbitrary exception text may contain user identifiers or profile content.
 */
export function logSafeServerError(context: string, error: unknown): void {
  const metadata =
    typeof error === "object" && error !== null
      ? (error as SafeErrorMetadata)
      : null;
  const name = safeToken(
    error instanceof Error ? error.name : metadata?.name
  );
  const code = safeToken(metadata?.code);
  const status =
    typeof metadata?.status === "number" &&
    Number.isInteger(metadata.status) &&
    metadata.status >= 100 &&
    metadata.status <= 599
      ? metadata.status
      : undefined;

  console.error(context, {
    name: name ?? "UnknownError",
    ...(code ? { code } : {}),
    ...(status !== undefined ? { status } : {}),
  });
}
