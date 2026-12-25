import fs from "fs";
import path from "path";
import { GoogleGenAI, Type } from "@google/genai";
import {
  CATEGORIES,
  cleanText,
  getCarveOutId,
  type CarveOutMeta,
  type Category,
  type HostType,
  type MetaStore,
  type OverridesStore,
  type RawEpisode,
} from "./src/types.ts";

const CARVE_OUTS_PATH = path.resolve("public/carve-outs.json");
const META_PATH = path.resolve("public/carve-outs-meta.json");
const OVERRIDES_PATH = path.resolve("data/overrides.json");

const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const BATCH_SIZE = 25;
const FORCE = process.argv.includes("--force");

const CATEGORY_SET = new Set<string>(CATEGORIES);
const VALID_HOSTS = new Set<HostType>(["Ben", "David", "Both", "Guest", "Unattributed"]);

interface PendingItem {
  id: string;
  episodeTitle: string;
  episodeDate: string;
  rawName: string;
  rawCarver?: string;
  link: string | null;
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function applyOverrides(
  items: Record<string, CarveOutMeta>,
  overrides: OverridesStore,
): Record<string, CarveOutMeta> {
  const merged: Record<string, CarveOutMeta> = { ...items };
  for (const [id, patch] of Object.entries(overrides)) {
    const existing = merged[id];
    if (!existing) continue;
    merged[id] = {
      ...existing,
      ...patch,
      tags: Array.isArray(patch.tags) ? patch.tags : existing.tags,
    };
  }
  return merged;
}

function normalizeMeta(raw: Partial<CarveOutMeta>, fallbackName: string): CarveOutMeta {
  const category: Category =
    raw.category && CATEGORY_SET.has(raw.category) ? (raw.category as Category) : "Ideas & Culture";
  const host: HostType = raw.host && VALID_HOSTS.has(raw.host) ? raw.host : "Unattributed";
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((t) => cleanText(String(t))).filter(Boolean))].slice(0, 3)
    : [];
  const displayName = cleanText(raw.displayName || fallbackName);
  const meta: CarveOutMeta = {
    category,
    tags,
    host,
    displayName,
  };
  if (host === "Guest" && raw.guestName) {
    meta.guestName = cleanText(raw.guestName);
  }
  return meta;
}

async function classifyBatch(
  ai: GoogleGenAI,
  batch: PendingItem[],
): Promise<Record<string, CarveOutMeta>> {
  const prompt = `You are classifying "Carve Outs" (recommendations) from the Acquired podcast.

For each item in the input array, return a structured classification object with:
- id: exact id from input
- category: MUST be exactly one of: ${CATEGORIES.join(", ")}
- tags: 1 to 3 concise, Title-Case secondary tags (e.g. "Biography", "History", "Aerospace", "Space", "Hardware", "Deep Tech", "Finance", "Sci-Fi", "Documentary", "Coffee", "Basketball", "Productivity"). Prefer specific domain tags when relevant.
- host: one of "Ben", "David", "Both", "Guest", "Unattributed".
  - Note: rawCarver was scraped by splitting on ":" so sometimes it contains a non-person prefix (like "The Beatles", "F1", "Books", "Bonus", "The Seinfeld Chronicles", "How to Make a Spaceship https"). In those cases, set host to "Unattributed" and reconstruct the full clean title in displayName!
  - If rawCarver is "David (bonus!)" -> host: "David".
  - If rawCarver is a guest's name (e.g. "Scott", "Taylor", "Brian") -> host: "Guest" and set guestName to that name.
- guestName: only when host is "Guest"
- displayName: lightly cleaned display title based strictly on rawName (and rawCarver only if rawCarver was a false-positive colon split of the title). Strip stray whitespace, zero-width characters, or leading bracket prefixes like "[Book] " only if redundant, and never invent descriptions or blurbs.

Input items:
${JSON.stringify(batch, null, 2)}`;

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            category: { type: Type.STRING, enum: [...CATEGORIES] },
            tags: { type: Type.ARRAY, items: { type: Type.STRING } },
            host: {
              type: Type.STRING,
              enum: ["Ben", "David", "Both", "Guest", "Unattributed"],
            },
            guestName: { type: Type.STRING },
            displayName: { type: Type.STRING },
          },
          required: ["id", "category", "tags", "host", "displayName"],
        },
      },
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error("Empty response from Gemini API");
  }

  const parsed = JSON.parse(text) as Array<Partial<CarveOutMeta> & { id: string }>;
  const lookup = new Map(batch.map((b) => [b.id, b]));
  const result: Record<string, CarveOutMeta> = {};

  for (const entry of parsed) {
    const src = lookup.get(entry.id);
    if (!src) continue;
    result[entry.id] = normalizeMeta(entry, src.rawName);
  }

  return result;
}

async function main() {
  const episodes = readJson<RawEpisode[]>(CARVE_OUTS_PATH, []);
  const existingStore = readJson<MetaStore>(META_PATH, {
    version: 1,
    generatedAt: new Date().toISOString(),
    items: {},
  });
  const overrides = readJson<OverridesStore>(OVERRIDES_PATH, {});

  const pending: PendingItem[] = [];
  const validIds = new Set<string>();

  for (const ep of episodes) {
    ep.carveOuts.forEach((co, idx) => {
      const id = getCarveOutId(ep, idx);
      validIds.add(id);
      if (FORCE || !existingStore.items[id]) {
        pending.push({
          id,
          episodeTitle: ep.title,
          episodeDate: ep.date,
          rawName: co.name,
          rawCarver: co.carver,
          link: co.link,
        });
      }
    });
  }

  const items: Record<string, CarveOutMeta> = {};
  for (const [id, meta] of Object.entries(existingStore.items)) {
    if (validIds.has(id)) {
      items[id] = meta;
    }
  }

  if (pending.length === 0) {
    console.log(
      `All ${validIds.size} carve-outs are already categorized. Re-applying overrides...`,
    );
  } else {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.error(
        `Found ${pending.length} uncategorized carve-outs, but GEMINI_API_KEY is not set.`,
      );
      console.error("Set GEMINI_API_KEY in your environment and re-run `vp run categorize`.");
      process.exit(1);
    }

    const ai = new GoogleGenAI({ apiKey });
    console.log(`Classifying ${pending.length} carve-outs using ${MODEL}...`);

    for (let i = 0; i < pending.length; i += BATCH_SIZE) {
      const batch = pending.slice(i, i + BATCH_SIZE);
      const batchNum = Math.floor(i / BATCH_SIZE) + 1;
      const totalBatches = Math.ceil(pending.length / BATCH_SIZE);
      console.log(`  Batch ${batchNum}/${totalBatches} (${batch.length} items)...`);
      const classified = await classifyBatch(ai, batch);
      Object.assign(items, classified);

      // Save incrementally after each batch
      const partialStore: MetaStore = {
        version: 1,
        generatedAt: new Date().toISOString(),
        items: applyOverrides(items, overrides),
      };
      fs.writeFileSync(META_PATH, JSON.stringify(partialStore, null, 2) + "\n");
    }
  }

  const finalStore: MetaStore = {
    version: 1,
    generatedAt: new Date().toISOString(),
    items: applyOverrides(items, overrides),
  };

  fs.writeFileSync(META_PATH, JSON.stringify(finalStore, null, 2) + "\n");
  console.log(
    `Wrote ${Object.keys(finalStore.items).length} entries to ${path.relative(process.cwd(), META_PATH)}.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
