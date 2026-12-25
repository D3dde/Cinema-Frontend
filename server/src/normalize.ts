/**
 * Title normalization + cross-chain film matching.
 *
 * The cinemas label the same film differently ("DUNE PARTE TRE |
 * ANTEPRIMA IMAX" vs "Dune: Parte Tre"), so we normalize and then cluster
 * titles by similarity to produce one canonical film key.
 */

const NOISE_PHRASES = [
  /film in inglese/g,
  /original version/g,
  /versione originale/g,
  /lingua originale/g,
  /v\.?\s?o\.?\b/g,
  /\bo\.?\s?v\.?\b/g,
  /\bsub-?it\b/g,
  /\bnew!?\b/g,
  /\banteprima\b/g,
  /\banteprime\b/g,
  /\briedizione\b/g,
  /\bre-?\s?release\b/g,
  // "25° Anniversario", "25th Anniversary": re-releases of the same film
  /\b\d+\s*(?:°|º|o|th|st|nd|rd)?\s*anniversar(?:io|y)\b/g,
  /\brassegna\b/g,
  /\bevento speciale\b/g,
  /\bcinemamma\b/g,
  /\bcinema gamma\b/g,
  /\bnuovo\b/g,
  // "C.A." = contenuto alternativo suffix used by Webtic/Arcadia
  /\bc\.?\s*a\.?\b/g,
];

const FORMAT_WORDS = new Set([
  "imax",
  "isense",
  "screenx",
  "xl",
  "luxe",
  "energia",
  "infinity",
  "vision",
  "dolby",
  "atmos",
  "4dx",
  "4k",
  "70mm",
  "35mm",
  "2d",
  "3d",
  "hfr",
]);

/**
 * Words that identify a projection format or premium hall in a raw title.
 * Shared by `detectHalls` and `cleanTitle` so "70mm Energia - Dune" is both
 * tagged as a 70 mm screening and displayed as just "Dune".
 */
const FORMAT_TOKEN =
  "(?:70\\s?mm|35\\s?mm|4k|hfr|imax|isense|screenx|xl|luxe|energia|infinity\\s+vision|dolby(?:\\s+atmos)?|atmos)";

/** Manual overrides for stubborn titles. Key = normalized variant, value = canonical key. */
const ALIASES: Record<string, string> = {
  // "the odyssey" english -> italian canonical
  "the odyssey": "odissea",
};

export function normalizeTitle(raw: string | undefined | null): string {
  if (!raw) return "";
  let s = raw.replace(/\u00a0/g, " ").toLowerCase();

  // drop premium-format / event suffix after a pipe
  s = s.split("|")[0];

  for (const re of NOISE_PHRASES) s = s.replace(re, " ");

  // rating / duration-ish tokens: v.m.14, vm14, 10+, 6+
  s = s.replace(/\bv\s?\.?\s?m\s?\.?\s?\d+/g, " ");
  s = s.replace(/\b\d+\s?\+/g, " ");

  // remove bracketed content [2026], (O.V.), (V.M.14)
  s = s.replace(/\[[^\]]*\]/g, " ");
  s = s.replace(/\([^)]*\)/g, " ");

  // remove accents
  s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // hyphen used as separator "a - b"
  s = s.replace(/\s[-–—]\s/g, " ");

  // strip punctuation / apostrophes
  s = s.replace(/['’`]/g, "");
  s = s.replace(/[^a-z0-9\s]/g, " ");

  const tokens = s
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => !FORMAT_WORDS.has(t));

  return tokens.join(" ").trim();
}

export function canonicalOverride(normalized: string): string | undefined {
  return ALIASES[normalized];
}

/* ----------------------------- similarity ----------------------------- */

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  const t = s.replace(/\s+/g, " ").trim();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

function dice(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return (2 * inter) / (a.size + b.size);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * 1 when the smaller title's tokens are all contained in the larger one
 * (e.g. "heart of the beast" ⊂ "heart of the beast nel profondo selvaggio"),
 * as long as the extra tokens are few (subtitle-like).
 */
function subsetScore(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size < 2) return 0;
  let inter = 0;
  for (const x of small) if (big.has(x)) inter++;
  if (inter !== small.size) return 0;
  return big.size - small.size <= 4 ? 1 : 0;
}

/**
 * Sequel/edition numbers ("2", "Part Two", "Parte Tre", "II", …) must match.
 * Without this guard "Dune - Parte Due" and "Dune - Parte Tre" are similar
 * enough to be merged into one film.
 */
const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  first: 1,
  prima: 1,
  primo: 1,
  two: 2,
  second: 2,
  seconda: 2,
  secondo: 2,
  due: 2,
  three: 3,
  third: 3,
  terza: 3,
  terzo: 3,
  tre: 3,
  four: 4,
  fourth: 4,
  quarta: 4,
  quattro: 4,
  five: 5,
  fifth: 5,
  quinta: 5,
  cinque: 5,
  six: 6,
  sei: 6,
  seven: 7,
  sette: 7,
  eight: 8,
  otto: 8,
  nine: 9,
  nove: 9,
  ten: 10,
  dieci: 10,
  ii: 2,
  iii: 3,
  iv: 4,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
};

function titleNumbers(title: string): Set<number> {
  const out = new Set<number>();
  for (const token of title.split(/\s+/)) {
    if (/^\d+$/.test(token)) out.add(parseInt(token, 10));
    else if (NUMBER_WORDS[token] !== undefined) out.add(NUMBER_WORDS[token]);
  }
  return out;
}

function sameNumbers(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false;
  for (const n of a) if (!b.has(n)) return false;
  return true;
}

export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (!sameNumbers(titleNumbers(a), titleNumbers(b))) return 0;
  const ta = new Set(a.split(" "));
  const tb = new Set(b.split(" "));
  return Math.max(dice(bigrams(a), bigrams(b)), jaccard(ta, tb), subsetScore(ta, tb));
}

/**
 * Cluster normalized titles into canonical film keys.
 * Deterministic and order-independent for a given input set.
 */
interface Cluster {
  key: string;
  members: Set<string>;
}

export class TitleClusterer {
  private clusters: Cluster[] = [];

  add(normalized: string): string {
    return this.addGroup([normalized]);
  }

  /**
   * Add variants that are known to be the same film (e.g. the Italian title and
   * the original title supplied by Webtic). Matching any variant pulls all of
   * them into the same cluster, so truncated or translated labels still merge.
   */
  addGroup(variants: string[]): string {
    const unique = [...new Set(variants.filter(Boolean))];
    if (unique.length === 0) return "";

    const override = unique.map((v) => canonicalOverride(v)).find(Boolean);
    if (override) {
      const cluster = this.ensure(override);
      for (const v of unique) cluster.members.add(v);
      return override;
    }

    const matches: { cluster: Cluster; score: number }[] = [];
    for (const cluster of this.clusters) {
      let score = 0;
      for (const member of cluster.members) {
        for (const variant of unique) {
          const s = similarity(variant, member);
          if (s > score) score = s;
        }
      }
      if (score >= 0.78) matches.push({ cluster, score });
    }

    if (matches.length > 0) {
      matches.sort((a, b) => b.score - a.score || a.cluster.key.localeCompare(b.cluster.key));
      const target = matches[0].cluster;
      for (const v of unique) target.members.add(v);
      // A title and its original title may each match a different cluster:
      // merge those clusters so the film is not duplicated.
      for (const { cluster } of matches.slice(1)) {
        if (cluster === target) continue;
        for (const member of cluster.members) target.members.add(member);
        this.clusters = this.clusters.filter((c) => c !== cluster);
      }
      return target.key;
    }

    const cluster = this.ensure(unique[0]);
    for (const v of unique) cluster.members.add(v);
    return cluster.key;
  }

  /** Canonical key currently containing `variant` (after any cluster merges). */
  keyFor(variant: string): string | undefined {
    return this.clusters.find((c) => c.members.has(variant))?.key;
  }

  private ensure(key: string): Cluster {
    let c = this.clusters.find((x) => x.key === key);
    if (!c) {
      c = { key, members: new Set() };
      this.clusters.push(c);
    }
    return c;
  }
}

/* ------------------------------ hall tags ------------------------------ */

const PREMIUM_HALLS = [
  "70MM",
  "35MM",
  "IMAX",
  "ISENSE",
  "SCREENX",
  "XL",
  "LUXE",
  "ENERGIA",
  "4DX",
  "DOLBY",
  "INFINITY VISION",
];

export function detectHalls(...texts: (string | undefined)[]): string[] {
  const joined = texts
    .filter(Boolean)
    .join(" ")
    .toUpperCase()
    // accept "70 MM" / "70mm" alike
    .replace(/(\d{2})\s*MM\b/g, "$1MM")
    // accept "InfinityVision", "INFINITY  VISION" and "INFINITY-VISION"
    .replace(/INFINITY[\s-]*VISION/g, "INFINITY VISION");
  const found = new Set<string>();
  for (const hall of PREMIUM_HALLS) {
    if (joined.includes(hall)) found.add(hall);
  }
  return [...found];
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map((n) => parseInt(n, 10));
  return (h || 0) * 60 + (m || 0);
}

const LEADING_MARKER =
  /^\s*\((?:o\.?\s?v\.?|lingua originale|v\.?\s?m\.?\s*\d+|\d+\+|ita|eng|en|fra|fr|ger|de|spa|es|esp|por|pt|rus|ru|jpn|ja|jp|ara|ar|ca)\)\s*/i;

/**
 * Human-facing cleanup of a raw title (strips O.V. / hall / C.A. decorations).
 * Handles the Webtic habit of prefixing titles with the format and hall, e.g.
 * "(O.V.) 70mm Energia - Dune: Part Three" → "Dune: Part Three".
 */
export function cleanTitle(raw: string): string {
  let s = raw.replace(/\u00a0/g, " ").trim();

  // leading language / age markers such as (O.V.), (Lingua Originale), (JP)
  let prev: string;
  do {
    prev = s;
    s = s.replace(LEADING_MARKER, "");
  } while (s !== prev);

  s = s.replace(/^\s*cinemamma\s*[-–—:|]\s*/i, "");

  // leading / trailing format and hall decorations, possibly combined
  do {
    prev = s;
    const leading = s.replace(new RegExp(`^\\s*${FORMAT_TOKEN}\\s*(?:[-–—:|]\\s*)?`, "i"), "");
    if (leading !== s && leading.trim().length >= 2) s = leading;
    const trailing = s.replace(new RegExp(`\\s*(?:[-–—:|]\\s*)?${FORMAT_TOKEN}\\s*$`, "i"), "");
    if (trailing !== s && trailing.trim().length >= 2) s = trailing;
  } while (s !== prev);

  // Webtic truncates some titles mid-way: drop an unclosed trailing bracket.
  s = s.replace(/\s*\([^)]*$/, "");

  return s
    .replace(/\s*\bC\.?\s*A\.?\s*$/i, "")
    .replace(/[\s\-–—:|,]+$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}
