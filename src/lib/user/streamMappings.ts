/**
 * `user/stream_mappings.json` — the owner's confirmations of which title a
 * streaming-site season is (see `@/lib/domain/streamMapping`).
 *
 * ⚠️ Durable user data: each entry is a judgement the owner made once, and no
 * provider can re-supply it. Off the seven-slice join.
 */
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import type { StreamMapping, StreamMappings } from '@/lib/domain/streamMapping';

const FILE = dataFile('user/stream_mappings.json');

export function getStreamMappings(): StreamMappings {
  return readJsonFile<StreamMappings>(FILE, {});
}

export function setStreamMapping(key: string, mapping: StreamMapping): void {
  writeJsonFile(FILE, { ...getStreamMappings(), [key]: mapping });
}

export function removeStreamMapping(key: string): boolean {
  const all = getStreamMappings();
  if (!(key in all)) return false;
  const next = { ...all };
  delete next[key];
  writeJsonFile(FILE, next);
  return true;
}
