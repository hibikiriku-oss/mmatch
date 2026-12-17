import { assertSupabaseEnvironment } from "@/lib/supabase-environment";

/**
 * Validate the database target before the Node.js server starts serving
 * requests. This covers API routes and cron handlers that create Supabase
 * clients directly instead of using the shared lazy client.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    assertSupabaseEnvironment();
  }
}
