import { cached } from "./cache.js";
import type { SeatAvailability, Showtime } from "./types.js";

/**
 * Best-effort seat availability for each performance.
 *
 * All four cinemas are backed by Webtic, including UCI Orio (LocalId 5363).
 * `getEventOccupancy` returns total/free seats for every performance of an
 * event in one POST, so the same code path works everywhere. The endpoint is
 * unofficial and may change or disappear: every failure simply leaves a
 * showtime without an availability figure.
 */

const WEBTIC_API = "https://secure.webtic.it/api/wtjsonservices.ashx";

/** Occupancy changes often: keep it short so a re-selection refreshes it. */
const OCCUPANCY_TTL_MS = 2 * 60 * 1000;

const REQUEST_TIMEOUT_MS = 6000;
const CONCURRENCY = 6;

export interface AvailabilityOptions {
  /** Webtic-backed cinemas: Arcadia Melzo/Stezzano, Notorious Curno, UCI Orio. */
  webtic?: boolean;
  /** Overall time budget; incomplete performances are left without a figure. */
  budgetMs?: number;
}

function toAvailability(
  totalRaw: number,
  availableRaw: number,
  updatedAt: string,
  level?: number,
): SeatAvailability | undefined {
  const total = Math.round(totalRaw);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(availableRaw)) return undefined;
  const available = Math.max(0, Math.min(total, Math.round(availableRaw)));
  return {
    total,
    available,
    // Floor so a hall is never shown as 100% free when a seat is taken.
    percentFree: Math.floor((available / total) * 100),
    ...(level !== undefined ? { level } : {}),
    updatedAt,
  };
}

async function postJson<T>(url: string, body: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      await fn(items[index]);
    }
  });
  await Promise.all(workers);
}

interface WebticOccupancyEntry {
  TotalPlaces?: number;
  AvailablePlaces?: number;
  Level?: number;
}

interface WebticOccupancyResponse {
  userdata?: { StatusOk?: boolean; Message?: string };
  DS?: { EventOccupancy?: Record<string, WebticOccupancyEntry> };
}

function fetchEventOccupancy(localId: string, eventId: number) {
  return cached(`availability:webtic:${localId}:${eventId}`, OCCUPANCY_TTL_MS, async () => {
    const res = await postJson<WebticOccupancyResponse>(
      `${WEBTIC_API}?wtid=getEventOccupancy`,
      { data: { LocalId: Number(localId), EventId: eventId } },
    );
    if (!res.userdata?.StatusOk) {
      throw new Error(res.userdata?.Message || "Webtic occupancy failed");
    }
    return res.DS?.EventOccupancy ?? {};
  });
}

async function enrichViaWebtic(showtimes: Showtime[], deadline: number): Promise<void> {
  const groups = new Map<string, { localId: string; eventId: number; items: Showtime[] }>();

  for (const st of showtimes) {
    if (st.availability) continue;
    const { localId, eventId } = st.source ?? {};
    if (!localId || !eventId) continue;
    const key = `${localId}:${eventId}`;
    const group = groups.get(key) ?? { localId, eventId, items: [] };
    group.items.push(st);
    groups.set(key, group);
  }

  await mapLimit([...groups.values()], CONCURRENCY, async (group) => {
    if (Date.now() > deadline) return;
    try {
      const occupancy = await fetchEventOccupancy(group.localId, group.eventId);
      const updatedAt = new Date().toISOString();
      for (const st of group.items) {
        const entry = occupancy[String(st.source?.performanceId)];
        if (!entry) continue;
        const value = toAvailability(
          entry.TotalPlaces ?? 0,
          entry.AvailablePlaces ?? 0,
          updatedAt,
          entry.Level,
        );
        if (value) st.availability = value;
      }
    } catch {
      /* best effort: leave these showtimes without availability */
    }
  });
}

/* ----------------------------- public API ----------------------------- */

export async function enrichAvailability(
  showtimes: Showtime[],
  options: AvailabilityOptions = {},
): Promise<{ total: number; withAvailability: number }> {
  const budgetMs = Math.max(1000, options.budgetMs ?? 10_000);
  const deadline = Date.now() + budgetMs;

  const work = (async () => {
    if (options.webtic) await enrichViaWebtic(showtimes, deadline);
  })().catch(() => {
    /* best effort: never make the caller fail because of availability */
  });

  // Never make the UI (or an API request) wait for slow upstream calls: return
  // what has been collected by the deadline and let the rest finish in the
  // background.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  return {
    total: showtimes.length,
    withAvailability: showtimes.filter((s) => s.availability).length,
  };
}
