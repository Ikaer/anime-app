/**
 * The TVDB/TMDB ↔ AniList/MAL mapping, `cache/anime_mapping.json` — Fribb's
 * anime-lists reduced to the fields `@/lib/domain/animeMapping` reads (~40k rows
 * → a few MB). In `cache/`: rebuildable, delete-and-refetch is a fix.
 *
 * Fetched lazily by the first webhook that needs it, then refreshed when older
 * than `MAX_AGE_MS` — the dataset moves with each new season, so a show that
 * premiered last week resolves after the next refresh. A failed refresh keeps
 * the stale copy: an old mapping still resolves every show it knew.
 *
 * Server-only.
 */
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { buildMappingIndex, reduceFribbRow, type MappingEntry, type MappingIndex } from '@/lib/domain/animeMapping';

const MAPPING_FILE = dataFile('cache/anime_mapping.json');
const SOURCE_URL = 'https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json';
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/** Bump when `reduceFribbRow` keeps a new field: an older copy is refetched at once. */
const MAPPING_VERSION = 2;

interface MappingFile {
  v?: number;
  fetchedAt: number;
  entries: MappingEntry[];
}

let memo: { file: MappingFile; index: MappingIndex } | undefined;

function indexOf(file: MappingFile): MappingIndex {
  if (memo?.file !== file) memo = { file, index: buildMappingIndex(file.entries) };
  return memo.index;
}

async function download(): Promise<MappingFile> {
  const res = await fetch(SOURCE_URL);
  if (!res.ok) throw new Error(`anime-lists fetch failed: HTTP ${res.status}`);
  const rows = (await res.json()) as Record<string, unknown>[];
  if (!Array.isArray(rows) || rows.length < 1000) throw new Error('anime-lists: unexpected payload');
  const entries = rows.map(reduceFribbRow).filter((e): e is MappingEntry => e !== null);
  const file: MappingFile = { v: MAPPING_VERSION, fetchedAt: Date.now(), entries };
  writeJsonFile(MAPPING_FILE, file);
  return file;
}

let inflight: Promise<MappingFile> | undefined;

/** The index, fetching or refreshing the dataset when needed. */
export async function getMappingIndex(): Promise<{ index: MappingIndex; fetchedAt: number; refreshError?: string }> {
  const stored = readJsonFile<MappingFile | null>(MAPPING_FILE, null);
  if (stored && stored.v === MAPPING_VERSION && Date.now() - stored.fetchedAt < MAX_AGE_MS) return { index: indexOf(stored), fetchedAt: stored.fetchedAt };
  try {
    inflight ??= download().finally(() => { inflight = undefined; });
    const file = await inflight;
    return { index: indexOf(file), fetchedAt: file.fetchedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!stored) throw error;
    return { index: indexOf(stored), fetchedAt: stored.fetchedAt, refreshError: message };
  }
}
