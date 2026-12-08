/**
 * Shared Nominatim Geocoding & Haversine Zone Matching for Supabase Edge Functions.
 * Ported from src/lib/nominatim.ts and src/components/DeliveryChecker.tsx.
 */

export interface NominatimPlace {
  placeId: string | number;
  displayName: string;
  lat: number;
  lon: number;
  pincode: string | null;
  type?: string;
  rawAddress?: Record<string, string>;
}

export interface DeliveryZoneRecord {
  id: string;
  zone_name: string;
  max_distance_km: number | null;
  fee: number | null;
  pincodes?: string[] | null;
  area_names?: string[] | null;
  transit_min_days?: number | null;
  transit_max_days?: number | null;
}

export interface GeoSupabaseClient {
  supabaseUrl: string;
  serviceRoleKey: string;
}

export interface ResolveZoneResult {
  zone: DeliveryZoneRecord | null;
  lat?: number | null;
  lng?: number | null;
  pincode?: string | null;
}

const DEFAULT_WORKSHOP_LAT = 17.4375;
const DEFAULT_WORKSHOP_LNG = 78.3975;
const NOMINATIM_TIMEOUT_MS = 4000;
const SUPABASE_TIMEOUT_MS = 4000;

/**
 * Calculates straight-line distance in kilometers between two GPS coordinates
 * using the Haversine formula.
 */
export function calculateHaversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Extracts a 6-digit Indian pincode from a text string, Nominatim address object, or display string.
 */
export function extractPincode(
  address?: Record<string, string> | string,
  displayName?: string,
): string | null {
  if (typeof address === "string") {
    const match = address.match(/\b\d{6}\b/);
    return match ? match[0] : null;
  }
  if (address?.postcode) {
    const clean = String(address.postcode).replace(/\D/g, "");
    if (clean.length === 6) return clean;
  }
  if (displayName) {
    const match = displayName.match(/\b\d{6}\b/);
    if (match) return match[0];
  }
  return null;
}

/**
 * Queries OpenStreetMap Nominatim for address coordinates in Hyderabad, India.
 * Never throws; returns [] on invalid input, timeout, or network error.
 */
export async function searchNominatim(query: string): Promise<NominatimPlace[]> {
  const trimmed = typeof query === "string" ? query.trim() : "";
  if (!trimmed || trimmed.length < 3) {
    return [];
  }

  const params = new URLSearchParams({
    q: `${trimmed}, Hyderabad, Telangana`,
    format: "json",
    addressdetails: "1",
    limit: "5",
    countrycodes: "in",
    viewbox: "78.15,17.65,78.70,17.15",
    bounded: "0",
  });

  const url = `https://nominatim.openstreetmap.org/search?${params.toString()}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      headers: {
        "User-Agent": "AtelierFurniture/1.0",
        "Accept": "application/json",
        "Accept-Language": "en-IN,en;q=0.9",
      },
    });

    if (!response.ok) {
      console.log("nominatim_http_error", response.status);
      return [];
    }

    const data = await response.json();
    if (!Array.isArray(data)) {
      console.log("nominatim_bad_json");
      return [];
    }

    const places: NominatimPlace[] = [];
    for (const raw of data) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const lat = Number.parseFloat(String(item.lat ?? ""));
      const lon = Number.parseFloat(String(item.lon ?? ""));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const rawAddress =
        item.address && typeof item.address === "object" && !Array.isArray(item.address)
          ? (item.address as Record<string, string>)
          : undefined;
      const displayName = typeof item.display_name === "string" ? item.display_name : "";
      const pincode = extractPincode(rawAddress, displayName);

      places.push({
        placeId:
          typeof item.place_id === "string" || typeof item.place_id === "number"
            ? item.place_id
            : `${lat},${lon}`,
        displayName,
        lat,
        lon,
        pincode,
        type: typeof item.type === "string" ? item.type : undefined,
        rawAddress,
      });
    }

    return places;
  } catch (err) {
    const isTimeout =
      controller.signal.aborted || (err instanceof Error && err.name === "AbortError");
    console.log(isTimeout ? "nominatim_timeout" : "nominatim_fetch_failed");
    return [];
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchRestJson<T>(
  client: GeoSupabaseClient,
  pathWithQuery: string,
): Promise<T | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SUPABASE_TIMEOUT_MS);

  try {
    const url = `${client.supabaseUrl.replace(/\/+$/, "")}/rest/v1/${pathWithQuery}`;
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "apikey": client.serviceRoleKey,
        "Authorization": `Bearer ${client.serviceRoleKey}`,
        "Accept": "application/json",
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      console.log("geo_db_http_error", res.status);
      return null;
    }

    return (await res.json()) as T;
  } catch {
    console.log("geo_db_fetch_failed");
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Geocodes an address with Nominatim and resolves the matching delivery zone
 * using DeliveryChecker.tsx evaluateDelivery rules. Never throws.
 */
export async function resolveZone(
  client: GeoSupabaseClient,
  address: string,
): Promise<ResolveZoneResult> {
  try {
    const trimmed = typeof address === "string" ? address.trim() : "";
    const addressPincode = extractPincode(trimmed);

    if (!trimmed) {
      return { zone: null, lat: null, lng: null, pincode: null };
    }

    const places = await searchNominatim(trimmed);
    const place = places.find((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));

    if (!place) {
      return { zone: null, lat: null, lng: null, pincode: addressPincode };
    }

    const resolvedPincode = addressPincode ?? place.pincode ?? null;

    const [settingsRows, zonesRows] = await Promise.all([
      fetchRestJson<Array<{ workshop_lat?: number | null; workshop_lng?: number | null }>>(
        client,
        "shop_settings?select=workshop_lat,workshop_lng&id=eq.1&limit=1",
      ),
      fetchRestJson<DeliveryZoneRecord[]>(
        client,
        "delivery_zones?select=id,zone_name,max_distance_km,fee,pincodes,area_names,transit_min_days,transit_max_days&order=max_distance_km.asc",
      ),
    ]);

    if (!Array.isArray(zonesRows) || zonesRows.length === 0) {
      return { zone: null, lat: place.lat, lng: place.lon, pincode: resolvedPincode };
    }

    const settings = Array.isArray(settingsRows) && settingsRows.length > 0 ? settingsRows[0] : null;
    const rawWorkshopLat = settings?.workshop_lat;
    const rawWorkshopLng = settings?.workshop_lng;
    const workshopLat =
      rawWorkshopLat !== undefined &&
      rawWorkshopLat !== null &&
      Number.isFinite(Number(rawWorkshopLat))
        ? Number(rawWorkshopLat)
        : DEFAULT_WORKSHOP_LAT;
    const workshopLng =
      rawWorkshopLng !== undefined &&
      rawWorkshopLng !== null &&
      Number.isFinite(Number(rawWorkshopLng))
        ? Number(rawWorkshopLng)
        : DEFAULT_WORKSHOP_LNG;

    const distance = calculateHaversineDistanceKm(
      workshopLat,
      workshopLng,
      place.lat,
      place.lon,
    );

    const sortedZones = [...zonesRows].sort(
      (a, b) => (a.max_distance_km ?? 999) - (b.max_distance_km ?? 999),
    );
    const matchedZone =
      sortedZones.find((z) => (z.max_distance_km ?? 0) >= distance) ?? null;

    return {
      zone: matchedZone,
      lat: place.lat,
      lng: place.lon,
      pincode: resolvedPincode,
    };
  } catch {
    console.log("geo_resolve_failed");
    return { zone: null };
  }
}
