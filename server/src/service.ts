import { CINEMAS } from "./cinemas.js";
import { fetchUciProgramming } from "./sources/uci.js";
import { fetchWebticProgramming } from "./sources/webtic.js";
import { TitleClusterer, cleanTitle, normalizeTitle } from "./normalize.js";
import type {
  Cinema,
  CinemaFailure,
  FilmSummary,
  LetterboxdInfo,
  Showtime,
  SourceResult,
} from "./types.js";

async function fetchCinema(cinema: Cinema, from: string, to: string): Promise<SourceResult> {
  try {
    if (cinema.chain === "webtic") {
      return { showtimes: await fetchWebticProgramming(cinema, from, to), failures: [] };
    }
    return { showtimes: await fetchUciProgramming(cinema, from, to), failures: [] };
  } catch (err) {
    const failure: CinemaFailure = {
      cinemaId: cinema.id,
      cinemaName: cinema.name,
      error: err instanceof Error ? err.message : String(err),
    };
    return { showtimes: [], failures: [failure] };
  }
}

export interface Aggregated {
  showtimes: Showtime[];
  failures: CinemaFailure[];
}

/**
 * Cluster normalized internal keys into canonical film keys.
 * Exported so the static engine can re-cluster the union of live and snapshot
 * showtimes after a partial live refresh: clustering each subset separately can
 * pick different canonical keys for the same film and duplicate it in the UI.
 */
export function clusterShowtimes(showtimes: Showtime[]): void {
  // Process in sorted order so the mapping is deterministic for a given set.
  // Webtic also supplies an original title: treating it as a variant of the
  // same film fixes truncated titles and joins Italian/English labels.
  const variantsByKey = new Map<string, Set<string>>();
  for (const st of showtimes) {
    if (!st.filmKey) continue;
    let variants = variantsByKey.get(st.filmKey);
    if (!variants) {
      variants = new Set([st.filmKey]);
      variantsByKey.set(st.filmKey, variants);
    }
    const original = normalizeTitle(st.originalTitle);
    if (original) variants.add(original);
  }

  const clusterer = new TitleClusterer();
  for (const key of [...variantsByKey.keys()].sort()) {
    const variants = variantsByKey.get(key)!;
    clusterer.addGroup([key, ...[...variants].filter((v) => v !== key).sort()]);
  }
  for (const st of showtimes) {
    st.filmKey = clusterer.keyFor(st.filmKey) ?? st.filmKey;
  }
}

/**
 * Fetch + normalize + cluster showtimes for all (or selected) cinemas.
 */
export async function aggregate(
  from: string,
  to: string,
  cinemaIds?: string[],
): Promise<Aggregated> {
  const cinemas = cinemaIds?.length
    ? CINEMAS.filter((c) => cinemaIds.includes(c.id))
    : CINEMAS;

  const results = await Promise.all(cinemas.map((c) => fetchCinema(c, from, to)));
  const showtimes = results.flatMap((r) => r.showtimes);
  const failures = results.flatMap((r) => r.failures);

  clusterShowtimes(showtimes);

  showtimes.sort((a, b) =>
    a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.cinemaId.localeCompare(b.cinemaId),
  );

  return { showtimes, failures };
}

function pickMostCommon(values: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: string | undefined;
  let bestCount = -1;
  for (const [v, c] of counts) {
    if (c > bestCount || (c === bestCount && v.length > (best ?? "").length)) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

export function summarizeFilms(
  showtimes: Showtime[],
  filmsInfo?: Record<string, LetterboxdInfo>,
): FilmSummary[] {
  const groups = new Map<string, Showtime[]>();
  for (const st of showtimes) {
    const arr = groups.get(st.filmKey);
    if (arr) arr.push(st);
    else groups.set(st.filmKey, [st]);
  }

  const films: FilmSummary[] = [];
  for (const [filmKey, list] of groups) {
    const dates = list.map((s) => s.date).sort();
    films.push({
      filmKey,
      title: cleanTitle(pickMostCommon(list.map((s) => s.title)) ?? filmKey),
      originalTitle: cleanTitle(pickMostCommon(list.map((s) => s.originalTitle ?? "")) ?? ""),
      year: list.find((s) => s.year)?.year,
      duration: list.find((s) => s.duration)?.duration,
      poster: pickMostCommon(list.map((s) => s.poster ?? "")),
      cinemas: [...new Set(list.map((s) => s.cinemaId))],
      showtimeCount: list.length,
      halls: [...new Set(list.flatMap((s) => s.halls))].sort(),
      versions: [...new Set(list.map((s) => s.version).filter(Boolean) as string[])],
      firstDate: dates[0],
      lastDate: dates[dates.length - 1],
      letterboxd: filmsInfo?.[filmKey],
    });
  }

  films.sort((a, b) => a.title.localeCompare(b.title, "it"));
  return films;
}
