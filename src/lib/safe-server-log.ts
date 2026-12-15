import "server-only";

type SafeErrorMetadata = {
  code?: unknown;
  status?: unknown;
  name?: unknown;
};

/**
 * Log only bounded diagnostic metadata. Database/provider messages and
 * arbitrary exception text may contain user identifiers or profile content.
 */
export function logSafeServerError(context: string, error: unknown): void {
  const metadata =
    typeof error === "object" && error !== null
      ? (error as SafeErrorMetadata)
      : null;

  console.error(context, {
    name:
      error instanceof Error
        ? error.name
        : typeof metadata?.name === "string"
          ? metadata.name.slice(0, 80)
          : "UnknownError",
    ...(typeof metadata?.code === "string"
      ? { code: metadata.code.slice(0, 80) }
      : {}),
    ...(typeof metadata?.status === "number"
      ? { status: metadata.status }
      : {}),
  });
}
