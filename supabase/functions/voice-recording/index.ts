import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Max-Age": "86400",
};

const OMNIDIM_AGENT_ID = "283109";

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function logReason(reason: string): void {
  console.log(reason);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function last4Digits(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const digits = String(value).replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function extractLogArray(json: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(json)) {
    return json.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
  }
  if (!json || typeof json !== "object") return null;

  const obj = json as Record<string, unknown>;
  if (Array.isArray(obj.call_log_data)) {
    return obj.call_log_data.filter(
      (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
    );
  }

  for (const val of Object.values(obj)) {
    if (Array.isArray(val)) {
      return val.filter(
        (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
      );
    }
  }
  return null;
}

async function fetchOmniJson(
  url: string,
  apiKey: string,
): Promise<{ ok: true; json: unknown } | { ok: false; reason: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
      },
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timeoutId);
    const isTimeout = controller.signal.aborted || (err instanceof Error && err.name === "AbortError");
    return { ok: false, reason: isTimeout ? "api_timeout" : "api_http_0" };
  } finally {
    clearTimeout(timeoutId);
  }

  if (!res.ok) {
    return { ok: false, reason: `api_http_${res.status}` };
  }

  try {
    const json = await res.json();
    return { ok: true, json };
  } catch {
    return { ok: false, reason: "api_bad_json" };
  }
}

function inspectLogItem(item: Record<string, unknown>):
  | { state: "ready"; url: string }
  | { state: "not_ready"; availableAt: string | null }
  | { state: "not_https" } {
  const rawUrl = item.recording_url;
  const availableAt = asNonEmptyString(item.recording_available_at);

  if (rawUrl === false || rawUrl === null || rawUrl === undefined) {
    return { state: "not_ready", availableAt };
  }
  if (typeof rawUrl === "string") {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      return { state: "not_ready", availableAt };
    }
    if (trimmed.startsWith("https://")) {
      return { state: "ready", url: trimmed };
    }
  }
  return { state: "not_https" };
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

  // Step 1: Direct lookup
  let directNotReady = false;
  let directAvailableAt: string | null = null;
  let directNotHttps = false;
  let directErrorReason: string | null = null;

  const directFetch = await fetchOmniJson(
    `https://omnidim.io/api/v1/calls/logs/${callRefRaw}`,
    omnidimApiKey,
  );

  if (!directFetch.ok) {
    directErrorReason = directFetch.reason;
  } else if (!directFetch.json || typeof directFetch.json !== "object" || Array.isArray(directFetch.json)) {
    directErrorReason = "api_bad_json";
  } else {
    const callLogData = (directFetch.json as Record<string, unknown>).call_log_data;
    if (!Array.isArray(callLogData) || callLogData.length === 0) {
      directErrorReason = "no_call_data";
    } else {
      const firstItem = callLogData[0];
      if (!firstItem || typeof firstItem !== "object") {
        directErrorReason = "no_call_data";
      } else {
        const directCheck = inspectLogItem(firstItem as Record<string, unknown>);
        if (directCheck.state === "ready") {
          logReason("direct");
          return jsonResponse({ status: "ready", url: directCheck.url, reason: "direct" }, 200);
        }
        if (directCheck.state === "not_ready") {
          directNotReady = true;
          directAvailableAt = directCheck.availableAt;
        } else {
          directNotHttps = true;
        }
      }
    }
  }

  // Step 2: Fallback lookup
  let fallbackListFetched = false;
  let fallbackMatched = false;
  let fallbackNotReady = false;
  let fallbackAvailableAt: string | null = null;
  let fallbackNotHttps = false;
  let fallbackErrorReason: string | null = null;

  const { data: convRow, error: convErr } = await supabase
    .from("voice_conversations")
    .select("duration_seconds, started_at, caller_last10")
    .eq("call_ref", callRefRaw)
    .limit(1)
    .maybeSingle();

  if (!convErr && convRow) {
    const fallbackFetch = await fetchOmniJson(
      `https://omnidim.io/api/v1/calls/logs?agentid=${OMNIDIM_AGENT_ID}&pageno=1&pagesize=50`,
      omnidimApiKey,
    );

    if (!fallbackFetch.ok) {
      fallbackErrorReason = fallbackFetch.reason;
    } else {
      const logs = extractLogArray(fallbackFetch.json);
      if (!logs) {
        fallbackErrorReason = "api_bad_json";
      } else {
        fallbackListFetched = true;
        const targetId = Number(callRefRaw);
        const convDuration = toFiniteNumber(convRow.duration_seconds);
        const convLast4 = last4Digits(convRow.caller_last10);

        let matchedItem: Record<string, unknown> | undefined = logs.find((item) => {
          const itemId = toFiniteNumber(item.id);
          return itemId !== null && itemId === targetId;
        });

        if (!matchedItem && convDuration !== null && convLast4 !== null) {
          matchedItem = logs.find((item) => {
            const itemDur = toFiniteNumber(item.call_duration_in_seconds);
            if (itemDur === null || Math.abs(itemDur - convDuration) > 2) {
              return false;
            }
            const fromLast4 = last4Digits(item.from_number);
            const toLast4 = last4Digits(item.to_number);
            return fromLast4 === convLast4 || toLast4 === convLast4;
          });
        }

        if (matchedItem) {
          fallbackMatched = true;
          const fallbackCheck = inspectLogItem(matchedItem);
          if (fallbackCheck.state === "ready") {
            logReason("fallback_match");
            return jsonResponse(
              { status: "ready", url: fallbackCheck.url, reason: "fallback_match" },
              200,
            );
          }
          if (fallbackCheck.state === "not_ready") {
            fallbackNotReady = true;
            fallbackAvailableAt = fallbackCheck.availableAt;
          } else {
            fallbackNotHttps = true;
          }
        }
      }
    }
  }

  // Final result when nothing is ready
  if (fallbackNotReady || directNotReady) {
    const availableAt = fallbackAvailableAt ?? directAvailableAt ?? null;
    logReason("recording_false");
    return jsonResponse(
      { status: "not_ready", reason: "recording_false", available_at: availableAt },
      200,
    );
  }

  if (fallbackNotHttps || directNotHttps) {
    logReason("recording_not_https");
    return jsonResponse({ status: "unavailable", reason: "recording_not_https" }, 200);
  }

  if (fallbackListFetched && !fallbackMatched) {
    logReason("no_match_in_agent_logs");
    return jsonResponse({ status: "unavailable", reason: "no_match_in_agent_logs" }, 200);
  }

  const finalReason = fallbackErrorReason ?? directErrorReason ?? "no_call_data";
  logReason(finalReason);
  return jsonResponse({ status: "unavailable", reason: finalReason }, 200);
});
