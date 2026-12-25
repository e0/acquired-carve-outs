export const CATEGORIES = [
  "Books",
  "Movies & TV",
  "Podcasts & Audio",
  "Videos & Talks",
  "Articles & Essays",
  "Apps & Software",
  "Products & Gear",
  "Food & Drink",
  "Travel & Places",
  "Sports & Games",
  "Ideas & Culture",
] as const;

export type Category = (typeof CATEGORIES)[number];

export type HostType = "Ben" | "David" | "Both" | "Guest" | "Unattributed";

export interface RawCarveOut {
  name: string;
  link: string | null;
  carver?: string;
}

export interface RawEpisode {
  title: string;
  episode: string;
  date: string;
  carveOuts: RawCarveOut[];
  url?: string;
}

export interface CarveOutMeta {
  category: Category;
  tags: string[];
  host: HostType;
  guestName?: string;
  displayName: string;
}

export interface MetaStore {
  version: 1;
  generatedAt: string;
  items: Record<string, CarveOutMeta>;
}

export interface OverridesStore {
  [id: string]: Partial<CarveOutMeta>;
}

export interface EnrichedCarveOut {
  id: string;
  rawName: string;
  displayName: string;
  link: string | null;
  category: Category;
  tags: string[];
  host: HostType;
  guestName?: string;
  episodeTitle: string;
  episodeLabel: string;
  episodeDate: string;
  episodeTimestamp: number;
  episodeYear: number | null;
  episodeUrl?: string;
  episodeIndex: number;
  itemIndex: number;
}

export interface EnrichedEpisode {
  key: string;
  title: string;
  episode: string;
  date: string;
  timestamp: number;
  year: number | null;
  url?: string;
  episodeIndex: number;
  carveOuts: EnrichedCarveOut[];
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function getEpisodeKey(episode: Pick<RawEpisode, "url" | "title">): string {
  if (episode.url) {
    try {
      const parsed = new URL(episode.url);
      const segments = parsed.pathname.split("/").filter(Boolean);
      const last = segments[segments.length - 1];
      if (last) return last.toLowerCase();
    } catch {
      // Fallback to slugified title
    }
  }
  return slugify(episode.title);
}

export function getCarveOutId(
  episode: Pick<RawEpisode, "url" | "title">,
  itemIndex: number,
): string {
  return `${getEpisodeKey(episode)}::${itemIndex}`;
}

export function cleanText(input: string): string {
  return input
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
