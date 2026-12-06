import { NextApiRequest, NextApiResponse } from 'next';
import fs from 'fs';
import {
  AppSettings,
  SETTINGS_FIELDS,
  SECRET_FIELDS,
  PREFERENCE_FIELDS,
  PREFERENCE_VALUES,
  readSettings,
  saveSettings,
  resolveSetting,
  getLocalProviderEnabledMode,
  getLocalPrecedenceMode,
  getSimklSyncMode,
  getStoredCatalogPrecedence,
  getCatalogPrecedenceByField,
  sanitizeCatalogPrecedence,
} from '@/lib/config/settings';
import {
  CONFIGURABLE_CATALOG_FIELDS,
  CATALOG_CONTRIBUTORS,
  CATALOG_PRECEDENCE_BY_FIELD,
  DEFAULT_CATALOG_PRECEDENCE,
} from '@/lib/domain/animeUtils';
import {
  hasWritableExternal,
  isLocalProviderEnabled,
  getResolvedPersonalPrecedence,
} from '@/lib/providers/registry';
import {
  BootstrapConfig,
  readBootstrapConfig,
  writeBootstrapConfig,
  bootstrapConfigFile,
  resolveLogsPath,
} from '@/lib/store/bootstrap';
import { DATA_PATH } from '@/lib/store/jsonStore';
import { getMalRedirectUri, getSimklRedirectUri, getAnilistRedirectUri } from '@/lib/redirectUri';

/**
 * Redacted settings API. GET never returns a secret's value (only `{ set }`);
 * POST leaves a stored secret untouched when its field arrives blank. The one
 * genuinely new attack surface over env config is this browser endpoint, so the
 * redaction rules live here.
 */

interface FieldStatus {
  secret: boolean;
  /** Has a value from settings.json OR env. */
  set: boolean;
  /** The effective value comes from env (no stored override). */
  fromEnv: boolean;
  /** Raw stored value — NON-SECRET fields only, so the form shows what's persisted. */
  stored?: string;
}

// The two Tier-0 (bootstrap) paths get their own shape: they live in
// ~/.anime-app/config.json (NOT settings.json), an env var still wins over the
// file, and a change only takes effect on restart (resolved at import time).
interface BootstrapFieldStatus {
  /** Value stored in config.json (editable), '' if none. */
  stored: string;
  /** What the path resolves to now (env → config → default) — applied on restart. */
  resolved: string;
  /** An env var is set, which overrides the config file until removed. */
  fromEnv: boolean;
}

const BOOTSTRAP_KEYS: (keyof BootstrapConfig)[] = ['dataPath', 'logsPath'];

function handleGet(req: NextApiRequest, res: NextApiResponse) {
  const stored = readSettings();
  const fields: Record<string, FieldStatus> = {};

  for (const field of SETTINGS_FIELDS) {
    const secret = SECRET_FIELDS.includes(field);
    const storedValue = stored[field];
    const hasStored = typeof storedValue === 'string' && storedValue.trim() !== '';
    const set = resolveSetting(field) !== undefined;
    fields[field] = {
      secret,
      set,
      fromEnv: !hasStored && set,
      ...(secret ? {} : { stored: hasStored ? (storedValue as string) : '' }),
    };
  }

  const bootStored = readBootstrapConfig();
  const bootstrap: Record<keyof BootstrapConfig, BootstrapFieldStatus> = {
    dataPath: {
      stored: bootStored.dataPath ?? '',
      resolved: DATA_PATH, // frozen at boot — the folder actually in use now
      fromEnv: !!process.env.DATA_PATH,
    },
    logsPath: {
      stored: bootStored.logsPath ?? '',
      // Since the connection log moved into the store, the one writer here is
      // the perf log (`lib/store/perf.ts`) — real diagnostics, as reserved.
      resolved: resolveLogsPath(),
      fromEnv: !!process.env.LOGS_PATH,
    },
  };

  res.json({
    fields,
    bootstrap,
    // Non-secret local-provider preferences — stored modes
    // plus the server-resolved facts so the UI can show "Auto — currently: …".
    preferences: {
      localProviderEnabled: getLocalProviderEnabledMode(),
      localPrecedenceMode: getLocalPrecedenceMode(),
      simklSyncMode: getSimklSyncMode(),
      resolved: {
        enabled: isLocalProviderEnabled(),
        hasWritableExternal: hasWritableExternal(),
        precedenceOrder: getResolvedPersonalPrecedence(),
      },
    },
    // Catalog precedence (E5). `stored` is what the user set (sparse — the form
    // shows every other field as "default"); `resolved` is what the merge
    // actually uses, so the UI never has to re-layer the shipped defaults
    // itself. The field/contributor lists ride along so the form's options come
    // from the same constants the POST validates against.
    catalogPrecedence: {
      stored: getStoredCatalogPrecedence(),
      resolved: getCatalogPrecedenceByField(),
      // The shipped map WITHOUT the user's overrides, so the form can label the
      // option that is the default — which is the only way to see how to revert
      // a field once it has been repointed.
      shipped: CATALOG_PRECEDENCE_BY_FIELD,
      fields: CONFIGURABLE_CATALOG_FIELDS,
      contributors: CATALOG_CONTRIBUTORS,
      defaultOrder: DEFAULT_CATALOG_PRECEDENCE,
    },
    // The exact URI each OAuth flow will send — what the user must register with
    // the provider. Same derivation as the flow (env → request host).
    derivedRedirectUris: {
      mal: getMalRedirectUri(req),
      simkl: getSimklRedirectUri(req),
      anilist: getAnilistRedirectUri(req),
    },
  });
}

function handlePost(req: NextApiRequest, res: NextApiResponse) {
  const body = (req.body ?? {}) as Record<string, unknown>;

  // ── Tier 1: settings.json ──
  const next: AppSettings = { ...readSettings() };
  for (const field of SETTINGS_FIELDS) {
    if (!(field in body)) continue; // not submitted → leave as-is
    const raw = body[field];
    const value = typeof raw === 'string' ? raw.trim() : '';

    if (SECRET_FIELDS.includes(field)) {
      // Blank secret = "no change" (the GET never handed the value back).
      if (value === '') continue;
      next[field] = value;
    } else {
      // Blank non-secret = the user cleared the field.
      if (value === '') delete next[field];
      else next[field] = value;
    }
  }
  // Non-secret preference enums: an unrecognized value clears
  // the field → it falls back to the `auto` default. saveSettings only persists
  // recognized non-default values, so the store stays sparse.
  for (const field of PREFERENCE_FIELDS) {
    if (!(field in body)) continue;
    const raw = body[field];
    if (typeof raw === 'string' && PREFERENCE_VALUES[field].includes(raw)) next[field] = raw as never;
    else delete next[field];
  }
  // Catalog precedence: a submitted map REPLACES the stored one wholesale (it is
  // one control, not a set of independent fields — the form always sends every
  // configurable field), and `sanitizeCatalogPrecedence` drops the no-ops so
  // "back to default" is expressed by simply not surviving the filter.
  if ('catalogPrecedence' in body) {
    const sanitized = sanitizeCatalogPrecedence(body.catalogPrecedence);
    if (Object.keys(sanitized).length > 0) next.catalogPrecedence = sanitized;
    else delete next.catalogPrecedence;
  }
  saveSettings(next);

  // ── Tier 0: ~/.anime-app/config.json (data/log folders) ──
  const bootPatch: BootstrapConfig = {};
  let touchedBoot = false;
  for (const key of BOOTSTRAP_KEYS) {
    if (!(key in body)) continue;
    touchedBoot = true;
    const raw = body[key];
    const value = typeof raw === 'string' ? raw.trim() : '';
    bootPatch[key] = value === '' ? undefined : value; // blank clears the key
  }
  if (touchedBoot) {
    const merged = { ...readBootstrapConfig(), ...bootPatch };
    const wouldBeEmpty = !merged.dataPath && !merged.logsPath;
    // Don't create an empty config file for nothing; still write to clear an
    // existing one.
    if (!wouldBeEmpty || fs.existsSync(bootstrapConfigFile())) {
      writeBootstrapConfig(bootPatch);
    }
  }

  handleGet(req, res); // echo the redacted post-write state
}

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    switch (req.method) {
      case 'GET':
        return handleGet(req, res);
      case 'POST':
        return handlePost(req, res);
      default:
        res.setHeader('Allow', ['GET', 'POST']);
        return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
    }
  } catch (error) {
    console.error('Settings API error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
