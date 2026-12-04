export type Chain = "uci" | "webtic";

export interface Cinema {
  id: string;
  name: string;
  shortName: string;
  chain: Chain;
  city: string;
  address?: string;
  sourceId: string;
  color: string;
  screens?: string[];
}


/** Seat availability for a single performance. */
export interface SeatAvailability {
  total: number;
  available: number;
  /** 0–100, rounded. */
  percentFree: number;
  /** Webtic occupancy level (0–4), when the source provides it. */
  level?: number;
  /** When this figure was fetched (ISO timestamp). */
  updatedAt: string;
}

/** Source-specific identifiers used to refresh seat availability. */
export interface ShowtimeSource {
  localId: string;
  eventId?: number;
  performanceId: number;
  screenId?: number;
}

export interface Showtime {
  id: string;
  cinemaId: string;
  cinemaName: string;
  cinemaShort: string;
  chain: Chain;
  filmKey: string;
  title: string;
  originalTitle?: string;
  year?: number;
  duration?: number;
  poster?: string;
  date: string;
  time: string;
  startsAt: string;
  room?: string;
  halls: string[];
  version?: string;
  language?: string;
  subtitled: boolean;
  originalVersion: boolean;
  bookingUrl?: string;
  source?: ShowtimeSource;
  availability?: SeatAvailability;
}

export interface LetterboxdInfo {
  url: string;
  slug?: string;
  rating?: number;
  reviewCount?: number;
  matchedTitle?: string;
  matchedYear?: number;
}

export interface FilmSummary {
  filmKey: string;
  title: string;
  originalTitle?: string;
  year?: number;
  duration?: number;
  poster?: string;
  cinemas: string[];
  showtimeCount: number;
  halls: string[];
  versions: string[];
  firstDate?: string;
  lastDate?: string;
  letterboxd?: LetterboxdInfo;
}

export interface CinemaFailure {
  cinemaId: string;
  cinemaName: string;
  error: string;
}

export interface FilmsResponse {
  from: string;
  to: string;
  films: FilmSummary[];
  failures?: CinemaFailure[];
}

export interface FilmShowtimesResponse {
  from: string;
  to: string;
  film?: FilmSummary;
  showtimes: Showtime[];
  failures?: CinemaFailure[];
}
