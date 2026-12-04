import { cached } from "./cache.js";
import type { SeatAvailability, Showtime } from "./types.js";

/**
 * Best-effort seat availability for each performance.
 *
 * Webtic (Arcadia/Notorious) exposes aggregate seat counts through
 * `getEventOccupancy` (POST). UCI's public Webtic proxy exposes the taken seats
 * (`Occupancy`) and the hall layout (`Screen`), from which we compute the free
 * percentage. Both endpoints are unofficial and may change or disappear: every
 * failure simply leaves a showtime without an availability figure.
 */

const WEBTIC_API = "https://secure.webtic.it/api/wtjsonservices.ashx";
const UCI_API =
  "https://uci-website-webtic-proxy-production-1042268733238.europe-west8.run.app/Api2";

/** Occupancy changes often: keep it short so a re-selection refreshes it. */
const OCCUPANCY_TTL_MS = 2 * 60 * 1000;

/** Hall layouts are stable and heavier (UCI returns every seat). */
const SCREEN_TTL_MS = 24 * 60 * 60 * 1000;

const REQUEST_TIMEOUT_MS = 6000;
const CONCURRENCY = 6;

export interface AvailabilityOptions {
  /** Webtic cinemas (Arcadia Melzo/Stezzano, Notorious Curno). */
  webtic?: boolean;
  /** UCI Orio, through its public Webtic proxy. */
  uci?: boolean;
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

/* ------------------------------- Webtic ------------------------------- */

interface WebticOccupancyEntry {
  TotalPlaces?: number;
  AvailablePlaces?: number;
  Level?: number;
}

interface WebticOccupancyResponse {
  userdata?: { StatusOk?: boolean; Message?: string };
  DS?: { EventOccupancy?: Record<string, WebticOccupancyEntry> };
}

function fetchWebticOccupancy(localId: string, eventId: number) {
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

async function enrichWebtic(showtimes: Showtime[], deadline: number): Promise<void> {
  const groups = new Map<
    string,
    { localId: string; eventId: number; items: Showtime[] }
  >();

  for (const st of showtimes) {
    if (st.chain !== "webtic" || st.availability) continue;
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
      const occupancy = await fetchWebticOccupancy(group.localId, group.eventId);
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

/* -------------------------------- UCI -------------------------------- */

interface UciResponse<T> {
  Data?: T;
  Status?: { Success?: boolean; Message?: string };
}

interface UciScreenResponse {
  Screen?: { Seats?: unknown[] };
}

interface UciOccupancyResponse {
  Occupancy?: { Seats?: { SeatId?: string; SeatStatus?: string }[] };
}

function uciScreenTotal(localId: string, screenId: number) {
  return cached(`availability:uci:screen:${localId}:${screenId}`, SCREEN_TTL_MS, async () => {
    const res = await postJson<UciResponse<UciScreenResponse>>(`${UCI_API}/Screen`, {
      LocalId: Number(localId),
      ScreenId: screenId,
    });
    if (!res.Status?.Success) {
      throw new Error(res.Status?.Message || "UCI screen failed");
    }
    const seats = res.Data?.Screen?.Seats;
    if (!Array.isArray(seats) || seats.length === 0) throw new Error("empty UCI seat map");
    return seats.length;
  });
}

function uciTakenSeats(localId: string, performanceId: number) {
  return cached(`availability:uci:occupancy:${localId}:${performanceId}`, OCCUPANCY_TTL_MS, async () => {
    const res = await postJson<UciResponse<UciOccupancyResponse>>(`${UCI_API}/Occupancy`, {
      LocalId: Number(localId),
      PerformanceId: performanceId,
    });
    if (!res.Status?.Success) {
      throw new Error(res.Status?.Message || "UCI occupancy failed");
    }
    const ids = new Set<string>();
    for (const seat of res.Data?.Occupancy?.Seats ?? []) {
      if (seat.SeatId) ids.add(seat.SeatId);
    }
    return ids.size;
  });
}

async function enrichUci(showtimes: Showtime[], deadline: number): Promise<void> {
  const groups = new Map<
    string,
    { localId: string; performanceId: number; screenId?: number; items: Showtime[] }
  >();

  for (const st of showtimes) {
    if (st.chain !== "uci" || st.availability) continue;
    const src = st.source;
    if (!src?.localId || !src.performanceId) continue;
    const key = `${src.localId}:${src.performanceId}`;
    const group =
      groups.get(key) ??
      { localId: src.localId, performanceId: src.performanceId, screenId: src.screenId, items: [] };
    group.items.push(st);
    groups.set(key, group);
  }

  const list = [...groups.values()];
  const uniqueScreens = new Map<string, { localId: string; screenId: number }>();
  for (const group of list) {
    if (group.screenId === undefined) continue;
    uniqueScreens.set(`${group.localId}:${group.screenId}`, {
      localId: group.localId,
      screenId: group.screenId,
    });
  }

  const screens = new Map<string, number>();
  await mapLimit([...uniqueScreens.entries()], 4, async ([key, screen]) => {
    if (Date.now() > deadline) return;
    try {
      screens.set(key, await uciScreenTotal(screen.localId, screen.screenId));
    } catch {
      /* skip shows whose hall size cannot be read */
    }
  });

  await mapLimit(list, CONCURRENCY, async (group) => {
    if (Date.now() > deadline) return;
    const screenKey = group.screenId !== undefined ? `${group.localId}:${group.screenId}` : "";
    const total = screens.get(screenKey);
    if (!total) return;
    try {
      const taken = await uciTakenSeats(group.localId, group.performanceId);
      const value = toAvailability(total, total - taken, new Date().toISOString());
      if (!value) return;
      for (const st of group.items) st.availability = value;
    } catch {
      /* best effort */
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
    if (options.webtic) await enrichWebtic(showtimes, deadline);
    if (options.uci) await enrichUci(showtimes, deadline);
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
