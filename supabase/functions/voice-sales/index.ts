import {
  type DeliveryZoneRecord,
  type ResolveZoneResult,
  extractPincode,
  resolveZone,
} from "../_shared/geo.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-voice-secret, authorization",
  "Access-Control-Max-Age": "86400",
};

const TRANSFER_MESSAGE_TELUGU =
  "ఒక్క నిమిషం అండి, owner గారికి connect చేస్తున్నాను.";
const CALLBACK_MESSAGE_TELUGU =
  "మీ order note చేసుకున్నాం అండి, owner గారు త్వరలో call చేస్తారు.";
const BOOK_TRANSFER_MESSAGE_TELUGU =
  "మీ details note చేసుకున్నాం అండి. Owner గారు మీతో మాట్లాడతారు, ఒక్క నిమిషం connect చేస్తున్నాను.";
const BOOK_CALLBACK_MESSAGE_TELUGU =
  "మీ details note చేసుకున్నాం అండి. Owner గారు త్వరలో మీకు call చేస్తారు.";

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

function last10Digits(phone: string | null | undefined): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function readNestedStringField(
  payload: Record<string, unknown>,
  keys: string[],
): string | null {
  const containers: Array<Record<string, unknown>> = [payload];
  for (const nestedKey of ["call_metadata", "metadata", "call"]) {
    const nested = payload[nestedKey];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      containers.push(nested as Record<string, unknown>);
    }
  }
  for (const container of containers) {
    for (const key of keys) {
      const val = container[key];
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (trimmed.length > 0) {
          return trimmed.slice(0, 60);
        }
      }
    }
  }
  return null;
}

function extractCallerLast10(payload: Record<string, unknown>): string | null {
  const direction = readNestedStringField(payload, ["call_direction", "direction"])?.toLowerCase() ?? null;
  const fromRaw = readNestedStringField(payload, ["from_number", "from"]);
  const toRaw = readNestedStringField(payload, ["to_number", "to"]);
  const agentLast10 = last10Digits(Deno.env.get("AGENT_PHONE_LAST10") ?? "");

  let selected: string | null;
  if (direction === "outbound") {
    selected = toRaw;
  } else if (direction !== null) {
    selected = fromRaw;
  } else if (
    agentLast10.length > 0 &&
    fromRaw !== null &&
    last10Digits(fromRaw) === agentLast10
  ) {
    selected = toRaw;
  } else {
    selected = fromRaw;
  }

  const normalized = last10Digits(selected);
  return normalized.length > 0 ? normalized : null;
}

const ACTION_RPCS = {
  check_delivery: "voice_check_delivery",
  prepare_order: "voice_prepare_order",
  confirm_order: "voice_confirm_order",
  create_ticket: "voice_create_ticket",
} as const;

const VALID_ACTIONS = [
  "check_delivery",
  "prepare_order",
  "confirm_order",
  "create_ticket",
  "book_order",
] as const;

type VoiceSalesAction = (typeof VALID_ACTIONS)[number];

function isVoiceSalesAction(value: string | null): value is VoiceSalesAction {
  return value !== null && (VALID_ACTIONS as readonly string[]).includes(value);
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

function pickZonePincode(
  zone: DeliveryZoneRecord,
  resolvedPincode: string | null | undefined,
): string | null {
  const zonePincodes = Array.isArray(zone.pincodes)
    ? zone.pincodes.map((p) => String(p).trim()).filter(Boolean)
    : [];
  if (resolvedPincode && zonePincodes.includes(resolvedPincode)) {
    return resolvedPincode;
  }
  return zonePincodes[0] ?? resolvedPincode ?? null;
}

function isRpcSuccess(data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return false;
  }
  const obj = data as Record<string, unknown>;
  if (obj.ok === false || Boolean(obj.error)) {
    return false;
  }
  if (typeof obj.result === "string") {
    const res = obj.result.trim();
    if (/^(no_|not_|bad_|invalid_|out_of_|product_not|error|fail|expired|empty|unavailable|unmatched|unknown)/i.test(res)) {
      return false;
    }
  }
  return true;
}

function isBusinessHoursIst(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "-1");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "-1");
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    return false;
  }
  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= 10 * 60 && totalMinutes < 20 * 60;
}

interface ProductLookupRow {
  id: string;
  name: string;
  price: number | null;
}

function normalizeMatchText(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function findBestProductMatch(
  products: ProductLookupRow[],
  query: string | null,
): ProductLookupRow | null {
  if (!query || products.length === 0) return null;
  const q = normalizeMatchText(query);
  if (!q) return null;

  let best: { product: ProductLookupRow; score: number } | null = null;
  const qTokens = q.split(" ").filter((t) => t.length >= 2);

  for (const product of products) {
    if (!product?.name) continue;
    const p = normalizeMatchText(product.name);
    if (!p) continue;

    let score = 0;
    if (p === q) {
      score = 1000;
    } else if (p.startsWith(q) || q.startsWith(p)) {
      score = 800 - Math.abs(p.length - q.length);
    } else if (p.includes(q) || q.includes(p)) {
      score = 600 - Math.abs(p.length - q.length);
    } else if (qTokens.length > 0) {
      const pTokens = new Set(p.split(" ").filter((t) => t.length >= 2));
      let matches = 0;
      for (const tok of qTokens) {
        if (pTokens.has(tok) || p.includes(tok)) {
          matches += 1;
        }
      }
      if (matches > 0) {
        score = matches * 100 - pTokens.size;
      }
    }

    if (score > 0 && (!best || score > best.score)) {
      best = { product, score };
    }
  }

  return best ? best.product : null;
}

async function lookupProductByName(
  supabaseUrl: string,
  serviceRoleKey: string,
  productName: string | null,
): Promise<ProductLookupRow | null> {
  if (!productName) return null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);

  try {
    const url =
      `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/products` +
      "?select=id,name,price&is_archived=eq.false&limit=200";
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Accept": "application/json",
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      console.log("product_lookup_http_error", res.status);
      return null;
    }

    const rows = (await res.json()) as ProductLookupRow[];
    if (!Array.isArray(rows)) return null;
    return findBestProductMatch(rows, productName);
  } catch {
    console.log("product_lookup_failed");
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function resolveZoneWithLimit(
  client: { supabaseUrl: string; serviceRoleKey: string },
  address: string,
  limitMs: number,
): Promise<ResolveZoneResult> {
  if (!address.trim()) {
    return { zone: null };
  }

  let timerId: number | undefined;
  const timeoutPromise = new Promise<ResolveZoneResult>((resolve) => {
    timerId = setTimeout(() => {
      resolve({ zone: null });
    }, limitMs);
  });

  try {
    return await Promise.race([resolveZone(client, address), timeoutPromise]);
  } catch {
    return { zone: null };
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}

async function insertVoiceOrderRequest(
  supabaseUrl: string,
  serviceRoleKey: string,
  row: Record<string, unknown>,
): Promise<string | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const url = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/voice_order_requests?select=id`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        "Prefer": "return=representation",
      },
      body: JSON.stringify(row),
      signal: controller.signal,
    });

    if (!res.ok) {
      return null;
    }

    const inserted = (await res.json()) as Array<{ id?: unknown }>;
    const id = Array.isArray(inserted) && inserted.length > 0 ? inserted[0]?.id : null;
    return typeof id === "string" && id.trim().length > 0 ? id.trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callRpc(
  supabaseUrl: string,
  serviceRoleKey: string,
  rpcName: string,
  rpcBodyPayload: Record<string, unknown>,
  actionLabel: string,
): Promise<{ ok: true; data: unknown; rawText: string } | { ok: false }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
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
      console.error("voice_sales_failed", actionLabel, rpcRes.status);
      return { ok: false };
    }

    const rawText = await rpcRes.text();
    const data = JSON.parse(rawText);
    return { ok: true, data, rawText };
  } catch {
    console.error("voice_sales_error", actionLabel, 0);
    return { ok: false };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function findNewestRequestId(
  supabaseUrl: string,
  serviceRoleKey: string,
  callerLast10: string,
  sinceIso?: string,
): Promise<string | null> {
  if (!callerLast10) return null;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const params = new URLSearchParams({
      select: "id",
      caller_last10: `eq.${callerLast10}`,
      order: "created_at.desc",
      limit: "1",
    });
    if (sinceIso) {
      params.append("created_at", `gte.${sinceIso}`);
    }

    const url = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/voice_order_requests?${params.toString()}`;
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Accept": "application/json",
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      console.log("request_lookup_failed", res.status);
      return null;
    }

    const rows = (await res.json()) as Array<{ id?: unknown }>;
    const id = Array.isArray(rows) && rows.length > 0 ? rows[0]?.id : null;
    return typeof id === "string" && id.trim().length > 0 ? id.trim() : null;
  } catch {
    console.log("request_lookup_error");
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function patchRequestById(
  supabaseUrl: string,
  serviceRoleKey: string,
  requestId: string,
  fields: Record<string, unknown>,
  reasonPrefix: string,
): Promise<void> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const params = new URLSearchParams({ id: `eq.${requestId}` });
    const url = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/voice_order_requests?${params.toString()}`;
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        "Prefer": "return=minimal",
      },
      body: JSON.stringify(fields),
      signal: controller.signal,
    });

    if (!res.ok) {
      console.log(`${reasonPrefix}_failed`, res.status);
    } else {
      console.log(`${reasonPrefix}_ok`);
    }
  } catch {
    console.log(`${reasonPrefix}_error`);
  } finally {
    clearTimeout(timeoutId);
  }
}

async function applyTransferOutcome(
  supabaseUrl: string,
  serviceRoleKey: string,
  fromNumber: string,
  responseObj: Record<string, unknown>,
  updateRequestRow: boolean,
): Promise<Record<string, unknown>> {
  const ownerTransferNumber = (Deno.env.get("OWNER_TRANSFER_NUMBER") ?? "").trim();
  const ownerLast10 = last10Digits(ownerTransferNumber);
  const callerLast10 = last10Digits(fromNumber);
  const inHours = isBusinessHoursIst();

  const shouldTransfer =
    ownerTransferNumber.length > 0 &&
    ownerLast10.length >= 6 &&
    callerLast10.length > 0 &&
    ownerLast10 !== callerLast10 &&
    inHours;

  if (shouldTransfer) {
    console.log("voice_sales_transfer", "transferred");
    if (updateRequestRow) {
      const explicitId =
        typeof responseObj.request_id === "string" && responseObj.request_id.trim()
          ? responseObj.request_id.trim()
          : typeof responseObj.id === "string" && responseObj.id.trim()
            ? responseObj.id.trim()
            : null;
      const targetId =
        explicitId ??
        (await findNewestRequestId(supabaseUrl, serviceRoleKey, callerLast10));
      if (targetId) {
        await patchRequestById(
          supabaseUrl,
          serviceRoleKey,
          targetId,
          { transferred_to_owner: true },
          "transfer_row_update",
        );
      } else {
        console.log("transfer_row_not_found");
      }
    }

    return {
      ...responseObj,
      __omni_transfer_number: ownerTransferNumber,
      __omni_transfer_message: TRANSFER_MESSAGE_TELUGU,
    };
  }

  const skipReason = !ownerTransferNumber
    ? "transfer_not_configured"
    : !inHours
      ? "transfer_outside_hours"
      : "transfer_same_number";
  console.log("voice_sales_transfer", skipReason);

  return {
    ...responseObj,
    message_for_caller: CALLBACK_MESSAGE_TELUGU,
  };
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
  const restClient = { supabaseUrl, serviceRoleKey };

  if (actionParam === "book_order") {
    const callerLast10 = extractCallerLast10(payload) ?? "";
    const fromNumber = callerLast10 || null;
    const customerName = asTrimmedText(payload.customer_name, 120);
    const productNameInput = asTrimmedText(payload.product_name, 150);
    const parsedQty = asInteger(payload.quantity);
    const quantity = parsedQty !== null && parsedQty > 0 ? Math.min(parsedQty, 100) : 1;
    const addressText = asTrimmedText(payload.address, 500);

    let savedRequestId: string | null = null;

    try {
      const [matchedProduct, geo] = await Promise.all([
        lookupProductByName(supabaseUrl, serviceRoleKey, productNameInput),
        addressText
          ? resolveZoneWithLimit(restClient, addressText, 3000)
          : Promise.resolve<ResolveZoneResult>({ zone: null }),
      ]);

      if (!matchedProduct) {
        console.log("book_order", "product_not_found");
      }

      const unitPrice =
        matchedProduct &&
        matchedProduct.price !== null &&
        matchedProduct.price !== undefined &&
        Number.isFinite(Number(matchedProduct.price))
          ? Number(matchedProduct.price)
          : null;

      const zoneMatched = Boolean(geo.zone);
      if (!zoneMatched) {
        console.log("book_order", "zone_none");
      }

      const deliveryFee =
        geo.zone &&
        geo.zone.fee !== null &&
        geo.zone.fee !== undefined &&
        Number.isFinite(Number(geo.zone.fee))
          ? Number(geo.zone.fee)
          : null;

      const feeToConfirm = !zoneMatched;
      const total =
        unitPrice !== null ? unitPrice * quantity + (deliveryFee ?? 0) : null;
      const resolvedPincode =
        geo.pincode ?? (addressText ? extractPincode(addressText) : null);

      savedRequestId = await insertVoiceOrderRequest(supabaseUrl, serviceRoleKey, {
        caller_last10: callerLast10 || "unknown",
        customer_name: customerName ?? "Customer",
        product_id: matchedProduct?.id ?? null,
        product_name: matchedProduct?.name ?? productNameInput ?? "Unknown product",
        quantity,
        unit_price: unitPrice,
        delivery_zone_id: geo.zone?.id ?? null,
        delivery_fee: deliveryFee,
        total,
        house_no: "",
        street_area: addressText ?? "",
        pincode: resolvedPincode ?? "",
        delivery_address: addressText ?? "",
        address_lat: geo.lat ?? null,
        address_lng: geo.lng ?? null,
        fee_to_confirm: feeToConfirm,
        transferred_to_owner: false,
        status: "pending_review",
      });

      if (!savedRequestId) {
        console.log("book_order", "insert_failed");
        console.log("book_order", "ticket_fallback");
        const fallbackSummary =
          `${matchedProduct?.name ?? productNameInput ?? "Unknown product"} x ${quantity}, ` +
          `${customerName ?? "Unknown customer"}, address: ${addressText ?? "Not provided"}`;
        await callRpc(
          supabaseUrl,
          serviceRoleKey,
          ACTION_RPCS.create_ticket,
          {
            p_phone: fromNumber,
            p_reason: "booking_save_failed",
            p_summary: fallbackSummary.slice(0, 1000),
          },
          "create_ticket",
        );
      }
    } catch {
      console.log("book_order", "insert_failed");
    }

    const ownerTransferNumber = (Deno.env.get("OWNER_TRANSFER_NUMBER") ?? "").trim();
    const ownerLast10 = last10Digits(ownerTransferNumber);
    const inHours = isBusinessHoursIst();
    const shouldTransfer =
      ownerTransferNumber.length > 0 &&
      ownerLast10.length >= 6 &&
      ownerLast10 !== callerLast10 &&
      inHours;

    if (shouldTransfer) {
      console.log("book_order", "transfer");
      if (savedRequestId) {
        await patchRequestById(
          supabaseUrl,
          serviceRoleKey,
          savedRequestId,
          { transferred_to_owner: true },
          "transfer_row_update",
        );
      }
      console.log("book_order", "booked");
      return jsonResponse(
        {
          result: "booked",
          __omni_transfer_number: ownerTransferNumber,
          __omni_transfer_message: BOOK_TRANSFER_MESSAGE_TELUGU,
        },
        200,
      );
    }

    console.log("book_order", "no_transfer_hours");
    console.log("book_order", "booked");
    return jsonResponse(
      {
        result: "booked",
        message_for_caller: BOOK_CALLBACK_MESSAGE_TELUGU,
      },
      200,
    );
  }

  if (actionParam === "check_delivery") {
    const addressText = asTrimmedText(payload.address, 500);
    let pincodeForRpc: string | null;

    if (addressText) {
      const geo = await resolveZone(restClient, addressText);
      if (!geo.zone) {
        console.log("voice_sales_delivery", "address_unclear");
        return jsonResponse({ result: "address_unclear" }, 200);
      }
      pincodeForRpc = pickZonePincode(geo.zone, geo.pincode);
      console.log("voice_sales_delivery", "zone_matched");
    } else {
      pincodeForRpc = asPincodeText(payload.pincode);
    }

    const rpcOutcome = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      ACTION_RPCS.check_delivery,
      { p_pincode: pincodeForRpc },
      actionParam,
    );
    if (!rpcOutcome.ok) {
      return jsonResponse({ error: "lookup_failed" }, 502);
    }
    return new Response(rpcOutcome.rawText, {
      status: 200,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  if (actionParam === "prepare_order") {
    const fromNumber = extractCallerLast10(payload);
    if (!fromNumber) {
      return jsonResponse({ result: "no_caller_number" }, 200);
    }

    const customerName = asTrimmedText(payload.customer_name, 120);
    const productName = asTrimmedText(payload.product_name, 150);
    const quantity = asInteger(payload.quantity);
    const addressText = asTrimmedText(payload.address, 500);

    if (!addressText) {
      const rpcOutcome = await callRpc(
        supabaseUrl,
        serviceRoleKey,
        ACTION_RPCS.prepare_order,
        {
          p_phone: fromNumber,
          p_customer_name: customerName,
          p_product_name: productName,
          p_quantity: quantity,
          p_pincode: asPincodeText(payload.pincode),
          p_house_no: asTrimmedText(payload.house_no, 200),
          p_street_area: asTrimmedText(payload.street_area, 200),
        },
        actionParam,
      );
      if (!rpcOutcome.ok) {
        return jsonResponse({ error: "lookup_failed" }, 502);
      }
      return new Response(rpcOutcome.rawText, {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    const geo = await resolveZone(restClient, addressText);
    if (!geo.zone) {
      console.log("voice_sales_booking", "booking_address_unmatched");
      const summaryText = `${productName ?? "Unknown product"} x ${quantity ?? 1}, address: ${addressText}`
        .slice(0, 1000);

      const ticketOutcome = await callRpc(
        supabaseUrl,
        serviceRoleKey,
        ACTION_RPCS.create_ticket,
        {
          p_phone: fromNumber,
          p_reason: "booking_address_unmatched",
          p_summary: summaryText,
        },
        "create_ticket",
      );
      if (!ticketOutcome.ok) {
        return jsonResponse({ error: "lookup_failed" }, 502);
      }

      const finalResponse = await applyTransferOutcome(
        supabaseUrl,
        serviceRoleKey,
        fromNumber,
        { result: "ticket_created" },
        false,
      );
      return jsonResponse(finalResponse, 200);
    }

    const chosenPincode = pickZonePincode(geo.zone, geo.pincode);
    console.log("voice_sales_booking", "zone_matched");

    const rpcOutcome = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      ACTION_RPCS.prepare_order,
      {
        p_phone: fromNumber,
        p_customer_name: customerName,
        p_product_name: productName,
        p_quantity: quantity,
        p_pincode: chosenPincode,
        p_house_no: "",
        p_street_area: addressText,
      },
      actionParam,
    );
    if (!rpcOutcome.ok) {
      return jsonResponse({ error: "lookup_failed" }, 502);
    }

    if (isRpcSuccess(rpcOutcome.data)) {
      const callerLast10 = last10Digits(fromNumber);
      const tenMinutesAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const requestId = await findNewestRequestId(
        supabaseUrl,
        serviceRoleKey,
        callerLast10,
        tenMinutesAgoIso,
      );
      if (requestId) {
        await patchRequestById(
          supabaseUrl,
          serviceRoleKey,
          requestId,
          {
            delivery_address: addressText,
            address_lat: geo.lat ?? null,
            address_lng: geo.lng ?? null,
            fee_to_confirm: false,
          },
          "prepare_geo_update",
        );
      } else {
        console.log("prepare_geo_no_row");
      }
    }

    return new Response(rpcOutcome.rawText, {
      status: 200,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  if (actionParam === "confirm_order") {
    const fromNumber = extractCallerLast10(payload);
    if (!fromNumber) {
      return jsonResponse({ result: "no_caller_number" }, 200);
    }

    const rpcOutcome = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      ACTION_RPCS.confirm_order,
      { p_phone: fromNumber },
      actionParam,
    );
    if (!rpcOutcome.ok) {
      return jsonResponse({ error: "lookup_failed" }, 502);
    }

    if (
      isRpcSuccess(rpcOutcome.data) &&
      rpcOutcome.data &&
      typeof rpcOutcome.data === "object" &&
      !Array.isArray(rpcOutcome.data)
    ) {
      const enriched = await applyTransferOutcome(
        supabaseUrl,
        serviceRoleKey,
        fromNumber,
        rpcOutcome.data as Record<string, unknown>,
        true,
      );
      return jsonResponse(enriched, 200);
    }

    return new Response(rpcOutcome.rawText, {
      status: 200,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  const rpcOutcome = await callRpc(
    supabaseUrl,
    serviceRoleKey,
    ACTION_RPCS.create_ticket,
    {
      p_phone: extractCallerLast10(payload),
      p_reason: asTrimmedText(payload.reason, 120),
      p_summary: asTrimmedText(payload.summary, 1000),
    },
    actionParam,
  );
  if (!rpcOutcome.ok) {
    return jsonResponse({ error: "lookup_failed" }, 502);
  }
  return new Response(rpcOutcome.rawText, {
    status: 200,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
});
