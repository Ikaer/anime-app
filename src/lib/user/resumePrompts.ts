/**
 * « Tu l'as repris ? » store — `user/resume_prompts.json`: the dropped titles a
 * reporter saw an episode of, waiting for the owner's answer on `/to-watch`. The
 * rules are the client-safe `@/lib/domain/resumePrompts`; this module only reads
 * and writes the file.
 *
 * Off the seven-slice join, so a write here changes no assembled row and does
 * not invalidate the row cache.
 */
import { dataFile, readJsonFile, writeJsonFile } from '@/lib/store/jsonStore';
import { addResumePrompt, type ResumePrompts } from '@/lib/domain/resumePrompts';
import type { WatchSource } from '@/lib/domain/watchLog';

const RESUME_PROMPTS_FILE = dataFile('user/resume_prompts.json');

export function getResumePrompts(): ResumePrompts {
  return readJsonFile<ResumePrompts>(RESUME_PROMPTS_FILE, {});
}

/** Fold one reported viewing of a dropped title into its question. */
export function recordResumePrompt(
  canonicalId: string,
  event: { episode: number; at: string; source: WatchSource }
): void {
  writeJsonFile(RESUME_PROMPTS_FILE, addResumePrompt(getResumePrompts(), canonicalId, event));
}

/**
 * Drop a title's question — answered on `/to-watch`, or made moot by a status
 * write (`writePersonal`). Returns whether there was one; a no-op writes nothing.
 */
export function clearResumePrompt(canonicalId: string): boolean {
  const prompts = getResumePrompts();
  if (!(canonicalId in prompts)) return false;
  const next = { ...prompts };
  delete next[canonicalId];
  writeJsonFile(RESUME_PROMPTS_FILE, next);
  return true;
}
