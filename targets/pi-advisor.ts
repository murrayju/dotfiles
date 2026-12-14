import fs from 'fs-extra';
import * as path from 'path';
import * as os from 'os';
import { isDeepStrictEqual } from 'util';
import { fileURLToPath } from 'url';
import {
  newestModelForSelection,
  type CatalogModel,
} from '../bin/pi-model-catalog.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOME_DIR: string = os.homedir();
// The managed preferences, tracked in the repository. pi-advisor-flow also
// keeps settings in this file, so it is merged, never replaced.
const ADVISOR_SOURCE: string = path.join(__dirname, '..', 'pi', 'advisor.json');
const AGENT_DIR: string =
  process.env.PI_CODING_AGENT_DIR ?? path.join(HOME_DIR, '.pi', 'agent');
const ADVISOR_FILE: string = path.join(AGENT_DIR, 'advisor.json');
const MODELS_FILE: string = path.join(AGENT_DIR, 'models.json');
const API_KEY_VARIABLE: string = 'MYTHOS_API_KEY';
// The fallback uses Mythos only when its key is set. Otherwise the tracked
// Concentrate fallback model applies.
const MYTHOS_FALLBACK_MODEL: string = 'anthropic-mythos/claude-mythos-5-2';
const CONCENTRATE_MODEL_KEYS: string[] = ['advisor', 'advisorFallbackModel'];

function readJsonObject(file: string, label: string): Record<string, unknown> {
  const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object: ${file}`);
  }
  return value as Record<string, unknown>;
}

function replacePrivateFile(file: string, text: string, mode: number): void {
  fs.ensureDirSync(path.dirname(file));
  const temporaryFile = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryFile, text, { mode });
    fs.renameSync(temporaryFile, file);
  } finally {
    fs.rmSync(temporaryFile, { force: true });
  }
}

/** Return the Concentrate models in the catalog, or undefined without one. */
function concentrateCatalogModels(): CatalogModel[] | undefined {
  if (!fs.existsSync(MODELS_FILE)) {
    return undefined;
  }
  const config = readJsonObject(MODELS_FILE, 'Concentrate catalog');
  const providers = config.providers;
  const concentrate =
    providers && typeof providers === 'object' && !Array.isArray(providers)
      ? (providers as Record<string, unknown>).concentrate
      : undefined;
  const models =
    concentrate &&
    typeof concentrate === 'object' &&
    !Array.isArray(concentrate)
      ? (concentrate as Record<string, unknown>).models
      : undefined;
  return Array.isArray(models) ? (models as CatalogModel[]) : undefined;
}

/**
 * Resolve these keys when they hold a Concentrate pattern: `advisor` and
 * `advisorFallbackModel`. A missing catalog leaves the key alone, so a
 * machine without a Concentrate setup can still apply the other settings.
 */
function resolveManagedModels(
  managed: Record<string, unknown>,
): Record<string, unknown> {
  const selections = CONCENTRATE_MODEL_KEYS.filter((key) => {
    const value = managed[key];
    return typeof value === 'string' && value.startsWith('concentrate/');
  });
  return resolveConcentrateKeys(managed, selections);
}

function resolveConcentrateKeys(
  managed: Record<string, unknown>,
  selections: string[],
): Record<string, unknown> {
  if (selections.length === 0) {
    return managed;
  }
  const models = concentrateCatalogModels();
  if (!models) {
    console.warn(
      `⚠️  No Concentrate catalog at ${MODELS_FILE}; ${selections.join(', ')} left unchanged.`,
    );
    const rest: Record<string, unknown> = { ...managed };
    for (const key of selections) {
      delete rest[key];
    }
    return rest;
  }
  const next: Record<string, unknown> = { ...managed };
  for (const key of selections) {
    const selection = managed[key] as string;
    const resolved = newestModelForSelection(
      models,
      selection.slice('concentrate/'.length),
    );
    if (!resolved) {
      throw new Error(
        `No Concentrate model matches ${key} ${JSON.stringify(selection)} in ${MODELS_FILE}`,
      );
    }
    if (`concentrate/${resolved}` !== selection) {
      console.log(`Resolved ${key} ${selection} → concentrate/${resolved}`);
    }
    next[key] = `concentrate/${resolved}`;
  }
  return next;
}

/** `true` when the Mythos API key is present in the bootstrap environment. */
function hasMythosKey(): boolean {
  return (process.env[API_KEY_VARIABLE] ?? '').trim() !== '';
}

/** Use Mythos as the fallback only when its API key is set. */
function applyFallbackModel(
  managed: Record<string, unknown>,
): Record<string, unknown> {
  if (hasMythosKey()) {
    return { ...managed, advisorFallbackModel: MYTHOS_FALLBACK_MODEL };
  }
  return managed;
}

/**
 * Merge the tracked pi-advisor-flow settings into the global advisor.json.
 *
 * Only the keys in pi/advisor.json are written. Keys written by the extension
 * or by /advisor-settings stay as they are.
 */
export default async function installPiAdvisor(): Promise<void> {
  const managed = resolveManagedModels(
    applyFallbackModel(
      readJsonObject(ADVISOR_SOURCE, 'managed pi advisor settings'),
    ),
  );

  if (fs.existsSync(ADVISOR_FILE)) {
    const stats = fs.lstatSync(ADVISOR_FILE);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new Error(`Refusing to change a non-regular file: ${ADVISOR_FILE}`);
    }
  }

  const currentText: string = fs.existsSync(ADVISOR_FILE)
    ? fs.readFileSync(ADVISOR_FILE, 'utf8')
    : '';
  const current: Record<string, unknown> =
    currentText.trim() === ''
      ? {}
      : readJsonObject(ADVISOR_FILE, 'pi advisor settings');

  // Keep every key that this step does not manage, in its current order, and
  // append the managed keys that are new.
  const next: Record<string, unknown> = { ...current, ...managed };

  // A Mythos fallback from an earlier run is not valid without the key, even
  // when there is no catalog to resolve the Concentrate fallback against.
  if (
    !hasMythosKey() &&
    typeof next.advisorFallbackModel === 'string' &&
    next.advisorFallbackModel.startsWith('anthropic-mythos/')
  ) {
    delete next.advisorFallbackModel;
    console.log(
      `Removed the Mythos fallback because ${API_KEY_VARIABLE} is not set.`,
    );
  }

  if (isDeepStrictEqual(next, current)) {
    console.log(`✅ pi advisor settings already up to date (${ADVISOR_FILE})`);
    return;
  }

  const mode: number = fs.existsSync(ADVISOR_FILE)
    ? fs.statSync(ADVISOR_FILE).mode & 0o777
    : 0o600;
  replacePrivateFile(ADVISOR_FILE, `${JSON.stringify(next, null, 2)}\n`, mode);
  console.log(`✅ pi advisor settings updated (${ADVISOR_FILE})`);
}
