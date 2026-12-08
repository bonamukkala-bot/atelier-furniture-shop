import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function logReason(reason: string): void {
  console.log(reason);
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  const authHeader = req.headers.get("authorization");
  if (!authHeader) {
    logReason("forbidden");
    return jsonResponse({ error: "forbidden", reason: "forbidden" }, 403);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!supabaseUrl || !supabaseAnonKey) {
    logReason("not_configured");
    return jsonResponse({ status: "unavailable", reason: "not_configured" }, 200);
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: {
        Authorization: authHeader,
      },
    },
    auth: {
      persistSession: false,
    },
  });

  const { data: isAdmin, error: adminErr } = await supabase.rpc("is_admin");
  if (adminErr || isAdmin !== true) {
    logReason("forbidden");
    return jsonResponse({ error: "forbidden", reason: "forbidden" }, 403);
  }

  let parsed: unknown;
  try {
    const rawBody = await req.text();
    if (rawBody.length > 2000) {
      logReason("bad_call_ref");
      return jsonResponse({ error: "bad_call_ref", reason: "bad_call_ref" }, 400);
    }
    parsed = JSON.parse(rawBody);
  } catch {
    logReason("bad_call_ref");
    return jsonResponse({ error: "bad_call_ref", reason: "bad_call_ref" }, 400);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    logReason("bad_call_ref");
    return jsonResponse({ error: "bad_call_ref", reason: "bad_call_ref" }, 400);
  }

  const callRefRaw = (parsed as Record<string, unknown>).call_ref;
  if (typeof callRefRaw !== "string" || !/^[0-9]{1,15}$/.test(callRefRaw)) {
    logReason("bad_call_ref");
    return jsonResponse({ error: "bad_call_ref", reason: "bad_call_ref" }, 400);
  }

  const omnidimApiKey = (Deno.env.get("OMNIDIM_API_KEY") ?? "").trim();
  if (!omnidimApiKey) {
    logReason("not_configured");
    return jsonResponse({ status: "unavailable", reason: "not_configured" }, 200);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  let apiRes: Response;
  try {
    apiRes = await fetch(`https://omnidim.io/api/v1/calls/logs/${callRefRaw}`, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${omnidimApiKey}`,
      },
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timeoutId);
    const isTimeout = controller.signal.aborted || (err instanceof Error && err.name === "AbortError");
    const reason = isTimeout ? "api_timeout" : "api_http_0";
    logReason(reason);
    return jsonResponse({ status: "unavailable", reason }, 200);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!apiRes.ok) {
    const reason = `api_http_${apiRes.status}`;
    logReason(reason);
    return jsonResponse({ status: "unavailable", reason }, 200);
  }

  let data: unknown;
  try {
    data = await apiRes.json();
  } catch {
    logReason("api_bad_json");
    return jsonResponse({ status: "unavailable", reason: "api_bad_json" }, 200);
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    logReason("api_bad_json");
    return jsonResponse({ status: "unavailable", reason: "api_bad_json" }, 200);
  }

  const callLogData = (data as Record<string, unknown>).call_log_data;
  if (!Array.isArray(callLogData) || callLogData.length === 0) {
    logReason("no_call_data");
    return jsonResponse({ status: "unavailable", reason: "no_call_data" }, 200);
  }

  const firstItem = callLogData[0];
  if (!firstItem || typeof firstItem !== "object") {
    logReason("no_call_data");
    return jsonResponse({ status: "unavailable", reason: "no_call_data" }, 200);
  }

  const rawUrl = (firstItem as Record<string, unknown>).recording_url;
  if (rawUrl === false || rawUrl === null || rawUrl === undefined) {
    logReason("recording_false");
    return jsonResponse({ status: "not_ready", reason: "recording_false" }, 200);
  }

  if (typeof rawUrl === "string") {
    const trimmedUrl = rawUrl.trim();
    if (!trimmedUrl) {
      logReason("recording_false");
      return jsonResponse({ status: "not_ready", reason: "recording_false" }, 200);
    }
    if (!trimmedUrl.startsWith("https://")) {
      logReason("recording_not_https");
      return jsonResponse({ status: "unavailable", reason: "recording_not_https" }, 200);
    }

    logReason("ready");
    return jsonResponse({ status: "ready", url: trimmedUrl }, 200);
  }

  logReason("recording_not_https");
  return jsonResponse({ status: "unavailable", reason: "recording_not_https" }, 200);
});
