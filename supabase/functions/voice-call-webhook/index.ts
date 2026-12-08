const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-voice-secret, authorization",
  "Access-Control-Max-Age": "86400",
};

const MAX_BODY_CHARS = 500000;

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    const aByte = i < aBytes.length ? aBytes[i] : 0;
    const bByte = i < bBytes.length ? bBytes[i] : 0;
    diff |= aByte ^ bByte;
  }
  return diff === 0;
}

function logEvent(
  reason: "unauthorized" | "too_large" | "bad_json" | "saved" | "save_failed",
): void {
  console.log("voice_call_webhook", reason);
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  const voiceWebhookKey = Deno.env.get("VOICE_WEBHOOK_KEY") ?? "";
  const url = new URL(req.url);
  const providedKey = url.searchParams.get("key") ?? "";

  if (!voiceWebhookKey || !providedKey || !constantTimeEqual(providedKey, voiceWebhookKey)) {
    logEvent("unauthorized");
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) {
    logEvent("save_failed");
    return jsonResponse({ error: "save_failed" }, 500);
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    logEvent("bad_json");
    return jsonResponse({ error: "bad_request" }, 400);
  }

  if (rawBody.length > MAX_BODY_CHARS) {
    logEvent("too_large");
    return jsonResponse({ error: "too_large" }, 413);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    logEvent("bad_json");
    return jsonResponse({ error: "bad_request" }, 400);
  }

  if (!parsed || typeof parsed !== "object") {
    logEvent("bad_json");
    return jsonResponse({ error: "bad_request" }, 400);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const insertUrl = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/voice_webhook_raw`;
    const dbRes = await fetch(insertUrl, {
      method: "POST",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        "Prefer": "return=minimal",
      },
      body: JSON.stringify({ payload: parsed }),
      signal: controller.signal,
    });

    if (!dbRes.ok) {
      logEvent("save_failed");
      return jsonResponse({ error: "save_failed" }, 500);
    }

    logEvent("saved");
    return jsonResponse({ ok: true }, 200);
  } catch {
    logEvent("save_failed");
    return jsonResponse({ error: "save_failed" }, 500);
  } finally {
    clearTimeout(timeoutId);
  }
});
