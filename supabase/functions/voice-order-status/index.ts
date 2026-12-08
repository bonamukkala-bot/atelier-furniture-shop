const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-voice-secret, authorization",
  "Access-Control-Max-Age": "86400",
};

const MSG_NO_CALLER_NUMBER =
  "మీ phone number రాలేదు అండి. Order number మరియు మీ పేరు చెప్తారా?";
const MSG_NOT_FOUND =
  "మీ number మీద order కనిపించట్లేదు అండి. Order number మరియు మీ పేరు చెప్తారా?";
const MSG_VERIFY_FAILED =
  "క్షమించండి అండి, ఆ details match అవ్వలేదు. Owner గారు మీకు call చేస్తారు.";

interface PublicOrderItem {
  product: string;
  status_label: string;
  expected_delivery: string | null;
}

interface CustomerRow {
  id: string;
  name: string | null;
  phone: string | null;
}

interface WebsiteOrderRow {
  id: string;
  customer_id: string;
  product_id: string | null;
  quantity: number | null;
  fulfillment_type: string | null;
  delivery_status: string | null;
  order_date: string | null;
  updated_at: string | null;
  proof_of_delivery_timestamp: string | null;
  created_at: string;
  tracking_token?: string | null;
  customers?: { id?: string; name?: string | null } | null;
  products?: { id?: string; name?: string | null } | null;
  delivery_zones?: {
    id?: string;
    transit_min_days?: number | null;
    transit_max_days?: number | null;
  } | null;
}

interface VoiceRequestRow {
  id: string;
  product_name: string | null;
  quantity: number | null;
  status: string | null;
  created_at: string;
}

interface FormattedEntry {
  item: PublicOrderItem;
  message: string;
}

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
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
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

async function fetchRestGet<T>(
  supabaseUrl: string,
  serviceRoleKey: string,
  pathWithQuery: string,
): Promise<T | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const url = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/${pathWithQuery}`;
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
      console.log("order_status_db_http", res.status);
      return null;
    }
    return (await res.json()) as T;
  } catch {
    console.log("order_status_db_error");
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

function formatIstShortDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
  }).format(date);
}

function getTodayIstStartMs(): number {
  const istDateStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [y, m, d] = istDateStr.split("-").map(Number);
  return Date.UTC(y, m - 1, d, 0, 0, 0) - 5.5 * 60 * 60 * 1000;
}

function formatWebsiteOrder(order: WebsiteOrderRow, prepDays: number): FormattedEntry {
  const product = order.products?.name?.trim() || "furniture order";
  const status = (order.delivery_status || "").trim().toLowerCase();

  if (status === "requested") {
    return {
      item: {
        product,
        status_label: "Requested",
        expected_delivery: null,
      },
      message: `మీ ${product} order మాకు అందింది అండి, owner గారు త్వరలో confirm చేస్తారు.`,
    };
  }

  if (status === "out_for_delivery") {
    return {
      item: {
        product,
        status_label: "Out for delivery",
        expected_delivery: "Today",
      },
      message: `మీ ${product} ఈరోజు delivery కి బయలుదేరింది అండి.`,
    };
  }

  if (status === "delivered") {
    const deliveredDateStr = formatIstShortDate(
      order.proof_of_delivery_timestamp ||
        order.updated_at ||
        order.order_date ||
        order.created_at,
    );
    return {
      item: {
        product,
        status_label: "Delivered",
        expected_delivery: deliveredDateStr,
      },
      message: deliveredDateStr
        ? `మీ ${product} ${deliveredDateStr} న deliver అయింది అండి.`
        : `మీ ${product} deliver అయింది అండి.`,
    };
  }

  if (status === "cancelled") {
    return {
      item: {
        product,
        status_label: "Cancelled",
        expected_delivery: null,
      },
      message: `మీ ${product} order cancel అయింది అండి. Details కోసం owner గారితో connect చేయనా?`,
    };
  }

  const isInProgress =
    status === "preparing" ||
    status === "assigned" ||
    status === "issue" ||
    status === "in_progress";
  const statusLabel = isInProgress ? "In progress" : "Confirmed";

  let expectedDateStr: string | null = null;
  if (order.fulfillment_type !== "pickup" && order.delivery_zones) {
    const baseRaw = order.order_date || order.created_at;
    const baseMs = baseRaw ? Date.parse(baseRaw) : Number.NaN;
    const transitMax =
      order.delivery_zones.transit_max_days !== null &&
      order.delivery_zones.transit_max_days !== undefined &&
      Number.isFinite(Number(order.delivery_zones.transit_max_days))
        ? Number(order.delivery_zones.transit_max_days)
        : 4;
    if (Number.isFinite(baseMs)) {
      const targetMs = baseMs + (prepDays + transitMax) * 24 * 60 * 60 * 1000;
      if (targetMs >= getTodayIstStartMs()) {
        expectedDateStr = formatIstShortDate(new Date(targetMs).toISOString());
      }
    }
  }

  return {
    item: {
      product,
      status_label: statusLabel,
      expected_delivery: expectedDateStr,
    },
    message: expectedDateStr
      ? `మీ ${product} order confirm అయింది అండి. ${expectedDateStr} కి delivery expected.`
      : `మీ ${product} order confirm అయింది అండి.`,
  };
}

function formatVoiceRequest(reqRow: VoiceRequestRow): FormattedEntry {
  const product = reqRow.product_name?.trim() || "furniture order";
  return {
    item: {
      product,
      status_label: "Requested",
      expected_delivery: null,
    },
    message: `మీ ${product} order మాకు అందింది అండి. Owner గారు confirm చేసి delivery details చెప్తారు.`,
  };
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function matchesProductHint(productName: string, productHint: string): boolean {
  const p = normalizeText(productName);
  const h = normalizeText(productHint);
  if (!p || !h) return false;
  if (p.includes(h) || h.includes(p)) return true;
  const hTokens = h.split(" ").filter((t) => t.length >= 2);
  if (hTokens.length === 0) return false;
  return hTokens.some((tok) => p.includes(tok));
}

function doesCustomerNameMatch(
  orderCustomerName: string | null | undefined,
  providedName: string | null,
): boolean {
  if (!orderCustomerName || !providedName) return false;
  const orderNorm = normalizeText(orderCustomerName);
  const callerNorm = normalizeText(providedName);
  if (!orderNorm || !callerNorm) return false;

  if (orderNorm === callerNorm) return true;

  const orderTokens = orderNorm.split(" ").filter((t) => t.length >= 2);
  const callerTokens = callerNorm.split(" ").filter((t) => t.length >= 2);
  if (orderTokens.length === 0 || callerTokens.length === 0) return false;

  // First name match
  if (orderTokens[0] === callerTokens[0]) return true;
  return callerTokens.some((tok) => orderTokens[0] === tok);
}

function buildMultipleMessage(entries: FormattedEntry[]): string {
  const top2 = entries.slice(0, 2);
  return `మీకు రెండు orders ఉన్నాయి అండి — ${top2[0].item.product} మరియు ${top2[1].item.product}. వీటిలో ఏ order గురించి తెలుసుకోవాలి?`;
}

async function fetchWebsiteOrdersByCaller(
  supabaseUrl: string,
  serviceRoleKey: string,
  callerLast10: string,
): Promise<WebsiteOrderRow[]> {
  const last4 = callerLast10.slice(-4);
  if (!last4) return [];

  const custParams = new URLSearchParams({
    select: "id,name,phone",
    phone: `ilike.*${last4}*`,
    limit: "50",
  });
  const customers = await fetchRestGet<CustomerRow[]>(
    supabaseUrl,
    serviceRoleKey,
    `customers?${custParams.toString()}`,
  );
  if (!Array.isArray(customers) || customers.length === 0) {
    return [];
  }

  const matchedIds = customers
    .filter((c) => last10Digits(c.phone) === callerLast10)
    .map((c) => c.id)
    .filter(Boolean);

  if (matchedIds.length === 0) {
    return [];
  }

  const days120AgoIso = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
  const orderParams = new URLSearchParams({
    select:
      "id,customer_id,product_id,quantity,fulfillment_type,delivery_status,order_date,updated_at,proof_of_delivery_timestamp,created_at,products(id,name),delivery_zones(id,transit_min_days,transit_max_days)",
    customer_id: `in.(${matchedIds.join(",")})`,
    created_at: `gte.${days120AgoIso}`,
    order: "created_at.desc",
    limit: "3",
  });

  const orders = await fetchRestGet<WebsiteOrderRow[]>(
    supabaseUrl,
    serviceRoleKey,
    `orders?${orderParams.toString()}`,
  );
  return Array.isArray(orders) ? orders : [];
}

async function fetchVoiceRequestsByCaller(
  supabaseUrl: string,
  serviceRoleKey: string,
  callerLast10: string,
): Promise<VoiceRequestRow[]> {
  const days30AgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const reqParams = new URLSearchParams({
    select: "id,product_name,quantity,status,created_at",
    caller_last10: `eq.${callerLast10}`,
    created_at: `gte.${days30AgoIso}`,
    order: "created_at.desc",
    limit: "3",
  });

  const requests = await fetchRestGet<VoiceRequestRow[]>(
    supabaseUrl,
    serviceRoleKey,
    `voice_order_requests?${reqParams.toString()}`,
  );
  return Array.isArray(requests) ? requests : [];
}

async function findOrderByNumber(
  supabaseUrl: string,
  serviceRoleKey: string,
  orderNumber: string,
): Promise<WebsiteOrderRow | null> {
  const cleaned = orderNumber.replace(/^#/, "").trim();
  if (!cleaned) return null;

  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleaned);
  if (isUuid) {
    const params = new URLSearchParams({
      select:
        "id,customer_id,product_id,quantity,fulfillment_type,delivery_status,order_date,updated_at,proof_of_delivery_timestamp,created_at,tracking_token,customers(id,name),products(id,name),delivery_zones(id,transit_min_days,transit_max_days)",
      or: `(id.eq.${cleaned},tracking_token.eq.${cleaned})`,
      limit: "1",
    });
    const rows = await fetchRestGet<WebsiteOrderRow[]>(
      supabaseUrl,
      serviceRoleKey,
      `orders?${params.toString()}`,
    );
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  }

  const strippedHex = cleaned.replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (strippedHex.length < 4) return null;

  const params = new URLSearchParams({
    select:
      "id,customer_id,product_id,quantity,fulfillment_type,delivery_status,order_date,updated_at,proof_of_delivery_timestamp,created_at,tracking_token,customers(id,name),products(id,name),delivery_zones(id,transit_min_days,transit_max_days)",
    order: "created_at.desc",
    limit: "200",
  });
  const rows = await fetchRestGet<WebsiteOrderRow[]>(
    supabaseUrl,
    serviceRoleKey,
    `orders?${params.toString()}`,
  );
  if (!Array.isArray(rows)) return null;

  return (
    rows.find((row) => {
      const idHex = (row.id || "").replace(/-/g, "").toLowerCase();
      const tokenHex = (row.tracking_token || "").replace(/-/g, "").toLowerCase();
      return idHex.startsWith(strippedHex) || (tokenHex.length > 0 && tokenHex.startsWith(strippedHex));
    }) ?? null
  );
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
    console.log("voice_order_status", "unauthorized");
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    console.log("voice_order_status", "bad_request");
    return jsonResponse({ error: "bad_request" }, 400);
  }

  if (rawBody.length >= 4000) {
    console.log("voice_order_status", "too_large");
    return jsonResponse({ error: "too_large" }, 413);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    console.log("voice_order_status", "bad_json");
    return jsonResponse({ error: "bad_request" }, 400);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.log("voice_order_status", "bad_request");
    return jsonResponse({ error: "bad_request" }, 400);
  }

  const payload = parsed as Record<string, unknown>;
  const callerLast10 = extractCallerLast10(payload);
  const productHint = asTrimmedText(payload.product_hint ?? payload.product_name, 120);
  const orderNumber = asTrimmedText(payload.order_number, 100);
  const customerName = asTrimmedText(payload.customer_name, 120);

  if (!callerLast10 && !orderNumber) {
    console.log("voice_order_status", "no_caller_number");
    return jsonResponse(
      {
        result: "no_caller_number",
        orders: [],
        message_for_caller: MSG_NO_CALLER_NUMBER,
      },
      200,
    );
  }

  try {
    const settingsRows = await fetchRestGet<Array<{ prep_days?: number | null }>>(
      supabaseUrl,
      serviceRoleKey,
      "shop_settings?select=prep_days&id=eq.1&limit=1",
    );
    const rawPrep = Array.isArray(settingsRows) && settingsRows.length > 0 ? settingsRows[0]?.prep_days : null;
    const prepDays =
      rawPrep !== null && rawPrep !== undefined && Number.isFinite(Number(rawPrep))
        ? Number(rawPrep)
        : 3;

    if (callerLast10) {
      // 3a. Website orders for caller's last 10 digits (last 120 days, newest first, limit 3)
      const websiteOrders = await fetchWebsiteOrdersByCaller(supabaseUrl, serviceRoleKey, callerLast10);
      const formattedOrders = websiteOrders.map((o) => formatWebsiteOrder(o, prepDays));

      if (formattedOrders.length > 0) {
        if (productHint) {
          const hintOrders = formattedOrders.filter((e) =>
            matchesProductHint(e.item.product, productHint)
          );
          if (hintOrders.length === 1) {
            console.log("voice_order_status", "found_order");
            return jsonResponse(
              {
                result: "found_order",
                orders: [hintOrders[0].item],
                message_for_caller: hintOrders[0].message,
              },
              200,
            );
          }
          if (hintOrders.length > 1) {
            const top2 = hintOrders.slice(0, 2);
            console.log("voice_order_status", "multiple");
            return jsonResponse(
              {
                result: "multiple",
                orders: top2.map((e) => e.item),
                message_for_caller: buildMultipleMessage(top2),
              },
              200,
            );
          }

          // No website order matched product_hint; check voice_order_requests before falling back
          const hintRequestsRows = await fetchVoiceRequestsByCaller(
            supabaseUrl,
            serviceRoleKey,
            callerLast10,
          );
          const hintRequests = hintRequestsRows
            .map(formatVoiceRequest)
            .filter((e) => matchesProductHint(e.item.product, productHint));

          if (hintRequests.length === 1) {
            console.log("voice_order_status", "found_request");
            return jsonResponse(
              {
                result: "found_request",
                orders: [hintRequests[0].item],
                message_for_caller: hintRequests[0].message,
              },
              200,
            );
          }
          if (hintRequests.length > 1) {
            const top2 = hintRequests.slice(0, 2);
            console.log("voice_order_status", "multiple");
            return jsonResponse(
              {
                result: "multiple",
                orders: top2.map((e) => e.item),
                message_for_caller: buildMultipleMessage(top2),
              },
              200,
            );
          }
        }

        if (formattedOrders.length === 1) {
          console.log("voice_order_status", "found_order");
          return jsonResponse(
            {
              result: "found_order",
              orders: [formattedOrders[0].item],
              message_for_caller: formattedOrders[0].message,
            },
            200,
          );
        }

        const top2 = formattedOrders.slice(0, 2);
        console.log("voice_order_status", "multiple");
        return jsonResponse(
          {
            result: "multiple",
            orders: top2.map((e) => e.item),
            message_for_caller: buildMultipleMessage(top2),
          },
          200,
        );
      }

      // 3b. voice_order_requests for same caller_last10 (last 30 days, limit 3)
      const voiceRequests = await fetchVoiceRequestsByCaller(
        supabaseUrl,
        serviceRoleKey,
        callerLast10,
      );
      const formattedRequests = voiceRequests.map(formatVoiceRequest);

      if (formattedRequests.length > 0) {
        const preferred = productHint
          ? formattedRequests.filter((e) => matchesProductHint(e.item.product, productHint))
          : [];
        const active = preferred.length > 0 ? preferred : formattedRequests;

        if (active.length === 1) {
          console.log("voice_order_status", "found_request");
          return jsonResponse(
            {
              result: "found_request",
              orders: [active[0].item],
              message_for_caller: active[0].message,
            },
            200,
          );
        }

        const top2 = active.slice(0, 2);
        console.log("voice_order_status", "multiple");
        return jsonResponse(
          {
            result: "multiple",
            orders: top2.map((e) => e.item),
            message_for_caller: buildMultipleMessage(top2),
          },
          200,
        );
      }
    }

    // 3c. Fallback by order_number + customer_name verification
    if (orderNumber) {
      const matchedOrder = await findOrderByNumber(supabaseUrl, serviceRoleKey, orderNumber);
      if (!matchedOrder || !doesCustomerNameMatch(matchedOrder.customers?.name, customerName)) {
        console.log("voice_order_status", "verify_failed");
        return jsonResponse(
          {
            result: "verify_failed",
            orders: [],
            message_for_caller: MSG_VERIFY_FAILED,
          },
          200,
        );
      }

      const formatted = formatWebsiteOrder(matchedOrder, prepDays);
      console.log("voice_order_status", "found_order");
      return jsonResponse(
        {
          result: "found_order",
          orders: [formatted.item],
          message_for_caller: formatted.message,
        },
        200,
      );
    }

    console.log("voice_order_status", "not_found");
    return jsonResponse(
      {
        result: "not_found",
        orders: [],
        message_for_caller: MSG_NOT_FOUND,
      },
      200,
    );
  } catch {
    console.log("voice_order_status", "lookup_error");
    return jsonResponse(
      {
        result: "not_found",
        orders: [],
        message_for_caller: MSG_NOT_FOUND,
      },
      200,
    );
  }
});
