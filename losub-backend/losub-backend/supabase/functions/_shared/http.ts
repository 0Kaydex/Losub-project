// Shared helpers for the Edge Functions: CORS, JSON replies, and "who is calling?".
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;

/** Server-side client with full access. Never expose this to the browser. */
export const adminClient = (): SupabaseClient =>
  createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

/** Only the websites listed in ALLOWED_ORIGINS (comma separated) may call these functions from a browser. */
export function corsHeaders(req: Request): Record<string, string> {
  const allowed = (Deno.env.get("ALLOWED_ORIGINS") ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : (allowed[0] ?? ""),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    Vary: "Origin",
  };
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

export const preflight = (req: Request) => new Response("ok", { headers: corsHeaders(req) });

export interface Caller {
  id: string;
  email: string;
}

/** Checks the caller's token with Supabase Auth and makes sure the account exists and is not suspended. */
export async function authenticate(req: Request, admin: SupabaseClient): Promise<Caller | Response> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json(req, { error: "Please log in to continue." }, 401);

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return json(req, { error: "Invalid or expired session. Please log in again." }, 401);

  const { data: profile } = await admin.from("profiles").select("id, email, suspended").eq("id", data.user.id).single();
  if (!profile) return json(req, { error: "Account not found." }, 404);
  if (profile.suspended) return json(req, { error: "Your account is suspended. Contact Losub support." }, 403);
  return { id: profile.id, email: profile.email };
}

/** Compare two strings without leaking how many characters matched. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
