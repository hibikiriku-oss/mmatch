import { createClient } from "@supabase/supabase-js";
import { assertSupabaseEnvironment } from "@/lib/supabase-environment";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Supabase service client created lazily on first use.
 * Avoids evaluating required server environment variables while Next.js
 * collects route configuration during the build.
 */
export function createLazySupabaseClient(options?: unknown): SupabaseClient {
  let client: SupabaseClient | null = null;

  const getClient = (): SupabaseClient => {
    if (client) return client;

    const url = assertSupabaseEnvironment();
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!url || !serviceRoleKey) {
      throw new Error("Supabase server environment variables are not configured.");
    }

    client = createClient(url, serviceRoleKey, options as any);
    return client;
  };

  const createProxy = (path: PropertyKey[]): object =>
    new Proxy({}, {
      get(_target, property) {
        const owner = path.reduce<unknown>((value, key) => {
          if (value === null || typeof value !== "object") return undefined;
          return (value as Record<PropertyKey, unknown>)[key];
        }, getClient());

        if (owner === null || owner === undefined) return undefined;
        const value = (owner as Record<PropertyKey, unknown>)[property];

        if (typeof value === "function") return value.bind(owner);
        if (value !== null && typeof value === "object") {
          return createProxy([...path, property]);
        }
        return value;
      },
    });

  return createProxy([]) as SupabaseClient;
}
