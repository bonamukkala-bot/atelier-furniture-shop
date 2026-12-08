const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-voice-secret, authorization",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(body: Record<string, string>, status: number): Response {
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

function extractProvidedSecret(req: Request): string | null {
  const headerSecret = req.headers.get("x-voice-secret");
  if (headerSecret !== null) {
    return headerSecret;
  }
  const authHeader = req.headers.get("authorization");
  if (authHeader !== null) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) {
      return match[1];
    }
  }
  return null;
}

function asTrimmedText(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, maxLen);
}

function asPincodeText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 20) : null;
  }
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0) {
    return String(value).slice(0, 20);
  }
  return null;
}

function asInteger(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      return null;
    }
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function extractFromNumber(payload: Record<string, unknown>): string | null {
  const raw = payload.from_number;
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 30) {
    return null;
  }
  return trimmed;
}

const ACTION_RPCS = {
  check_delivery: "voice_check_delivery",
  prepare_order: "voice_prepare_order",
  confirm_order: "voice_confirm_order",
  create_ticket: "voice_create_ticket",
} as const;

type VoiceSalesAction = keyof typeof ACTION_RPCS;

function isVoiceSalesAction(value: string | null): value is VoiceSalesAction {
  return value !== null && Object.prototype.hasOwnProperty.call(ACTION_RPCS, value);
}

function safeActionLabel(value: string | null): string {
  if (!value) {
    return "none";
  }
  const cleaned = value.trim().replace(/[^\w-]/g, "_").slice(0, 50);
  return cleaned.length > 0 ? cleaned : "none";
}

function logBadRequest(
  reason: "unknown_action" | "invalid_json" | "body_too_large" | "bad_field",
  action: string | null,
): void {
  console.log("voice_sales_rejected", reason, safeActionLabel(action));
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const voiceAgentSecret = Deno.env.get("VOICE_AGENT_SECRET") ?? "";

  if (!supabaseUrl || !serviceRoleKey || !voiceAgentSecret || voiceAgentSecret.length < 32) {
    return jsonResponse({ error: "not_configured" }, 500);
  }

  const providedSecret = extractProvidedSecret(req);
  if (!providedSecret || !constantTimeEqual(providedSecret, voiceAgentSecret)) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  const url = new URL(req.url);
  const queryActionRaw = url.searchParams.get("action");
  const queryAction = queryActionRaw !== null && queryActionRaw.trim().length > 0
    ? queryActionRaw.trim()
    : null;

  if (queryAction !== null && !isVoiceSalesAction(queryAction)) {
    logBadRequest("unknown_action", queryAction);
    return jsonResponse({ result: "unknown_action" }, 400);
  }

  const pathSegments = url.pathname.split("/").filter(Boolean);
  const lastSegment = pathSegments.length > 0 ? pathSegments[pathSegments.length - 1] : null;
  const pathAction = isVoiceSalesAction(lastSegment) ? lastSegment : null;
  const urlAction: VoiceSalesAction | null = isVoiceSalesAction(queryAction) ? queryAction : pathAction;

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    logBadRequest("bad_field", urlAction);
    return jsonResponse({ error: "bad_request" }, 400);
  }

  if (rawBody.length >= 4000) {
    logBadRequest("body_too_large", urlAction);
    return jsonResponse({ error: "too_large" }, 413);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    logBadRequest("invalid_json", urlAction);
    return jsonResponse({ error: "bad_request" }, 400);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    logBadRequest("bad_field", urlAction);
    return jsonResponse({ error: "bad_request" }, 400);
  }

  const payload = parsed as Record<string, unknown>;
  const bodyAction = typeof payload.action === "string" && payload.action.trim().length > 0
    ? payload.action.trim()
    : null;
  const resolvedAction = urlAction ?? bodyAction;

  if (!isVoiceSalesAction(resolvedAction)) {
    logBadRequest("unknown_action", resolvedAction);
    return jsonResponse({ result: "unknown_action" }, 400);
  }

  const actionParam: VoiceSalesAction = resolvedAction;
  let rpcBodyPayload: Record<string, unknown>;

  if (actionParam === "check_delivery") {
    rpcBodyPayload = {
      p_pincode: asPincodeText(payload.pincode),
    };
  } else if (actionParam === "prepare_order") {
    const fromNumber = extractFromNumber(payload);
    if (!fromNumber) {
      return jsonResponse({ result: "no_caller_number" }, 200);
    }
    rpcBodyPayload = {
      p_phone: fromNumber,
      p_customer_name: asTrimmedText(payload.customer_name, 120),
      p_product_name: asTrimmedText(payload.product_name, 150),
      p_quantity: asInteger(payload.quantity),
      p_pincode: asPincodeText(payload.pincode),
      p_house_no: asTrimmedText(payload.house_no, 200),
      p_street_area: asTrimmedText(payload.street_area, 200),
    };
  } else if (actionParam === "confirm_order") {
    const fromNumber = extractFromNumber(payload);
    if (!fromNumber) {
      return jsonResponse({ result: "no_caller_number" }, 200);
    }
    rpcBodyPayload = {
      p_phone: fromNumber,
    };
  } else {
    rpcBodyPayload = {
      p_phone: extractFromNumber(payload),
      p_reason: asTrimmedText(payload.reason, 120),
      p_summary: asTrimmedText(payload.summary, 1000),
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const rpcName = ACTION_RPCS[actionParam];
    const rpcUrl = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/rpc/${rpcName}`;
    const rpcRes = await fetch(rpcUrl, {
      method: "POST",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(rpcBodyPayload),
      signal: controller.signal,
    });

    if (!rpcRes.ok) {
      console.error("voice_sales_failed", actionParam, rpcRes.status);
      return jsonResponse({ error: "lookup_failed" }, 502);
    }

    const rpcBody = await rpcRes.text();
    JSON.parse(rpcBody);
    return new Response(rpcBody, {
      status: 200,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  } catch {
    console.error("voice_sales_error", actionParam, 0);
    return jsonResponse({ error: "lookup_failed" }, 502);
  } finally {
    clearTimeout(timeoutId);
  }
});
