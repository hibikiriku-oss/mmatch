import "server-only";

const SUPABASE_PROJECTS = {
  preview: "extzbhouezlbwuiicnlz",
  production: "wfsgrtmnrjbachpimdpj",
} as const;

/**
 * Fail closed if a deployment is configured to use the other environment's
 * Supabase project. Preview and local development must never write to Production.
 */
export function assertSupabaseEnvironment(
  configuredUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL
): string {
  if (!configuredUrl) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is not configured.");
  }

  let parsed: URL;
  try {
    parsed = new URL(configuredUrl);
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is invalid.");
  }

  const hostname = parsed.hostname.toLowerCase();
  const vercelEnvironment = process.env.VERCEL_ENV;

  if (vercelEnvironment === "production") {
    if (parsed.protocol !== "https:" || hostname !== `${SUPABASE_PROJECTS.production}.supabase.co`) {
      throw new Error("Production deployment is not allowed to use this Supabase project.");
    }
    return configuredUrl;
  }

  if (vercelEnvironment === "preview" || vercelEnvironment === "development") {
    if (parsed.protocol !== "https:" || hostname !== `${SUPABASE_PROJECTS.preview}.supabase.co`) {
      throw new Error("Preview deployment is not allowed to use this Supabase project.");
    }
    return configuredUrl;
  }

  // A production Node.js process outside Vercel must declare its environment.
  if (process.env.NODE_ENV === "production") {
    throw new Error("Cannot verify Supabase project: VERCEL_ENV is missing.");
  }

  // Local development may use local Supabase or the isolated Preview project,
  // but must not silently connect to Production.
  const isLocal = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  const isPreview = parsed.protocol === "https:" && hostname === `${SUPABASE_PROJECTS.preview}.supabase.co`;
  if (!isLocal && !isPreview) {
    throw new Error("Local development may use only local or Preview Supabase.");
  }

  return configuredUrl;
}
