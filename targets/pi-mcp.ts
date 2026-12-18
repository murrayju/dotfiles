import fs from 'fs-extra';
import * as path from 'path';
import * as os from 'os';
import { isDeepStrictEqual } from 'util';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOME_DIR: string = os.homedir();
// The managed MCP servers, tracked in the repository. pi also keeps
// machine-local servers in this file, so it is merged, never replaced.
const MCP_SOURCE: string = path.join(__dirname, '..', 'pi', 'mcp.json');
const AGENT_DIR: string =
  process.env.PI_CODING_AGENT_DIR ?? path.join(HOME_DIR, '.pi', 'agent');
const MCP_FILE: string = path.join(AGENT_DIR, 'mcp.json');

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

/** A server map, which is an object of object entries. */
function readServerMap(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object: ${MCP_FILE}`);
  }
  return value as Record<string, unknown>;
}

/**
 * Add the managed servers to the current server map. A managed server replaces
 * the entry with the same name as a whole. Unmanaged servers stay as they are:
 * this step installs servers, it does not remove any.
 */
function mergeServers(
  current: unknown,
  managed: unknown,
): Record<string, unknown> {
  const currentServers = readServerMap(current, 'current mcpServers');
  const managedServers = readServerMap(managed, 'managed mcpServers');
  return { ...currentServers, ...managedServers };
}

/**
 * Merge the tracked pi MCP servers into the user-level mcp.json.
 *
 * Only the servers in pi/mcp.json are written. Servers added with
 * `pi mcp add` stay as they are.
 */
export default async function installPiMcp(): Promise<void> {
  const managed = readJsonObject(MCP_SOURCE, 'managed pi MCP servers');

  if (fs.existsSync(MCP_FILE)) {
    const stats = fs.lstatSync(MCP_FILE);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new Error(`Refusing to change a non-regular file: ${MCP_FILE}`);
    }
  }

  const currentText: string = fs.existsSync(MCP_FILE)
    ? fs.readFileSync(MCP_FILE, 'utf8')
    : '';
  const current: Record<string, unknown> =
    currentText.trim() === '' ? {} : readJsonObject(MCP_FILE, 'pi MCP servers');

  // Keep every key that this step does not manage, in its current order, and
  // append the managed keys that are new.
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(managed)) {
    next[key] =
      key === 'mcpServers' ? mergeServers(current[key], value) : value;
  }

  if (isDeepStrictEqual(next, current)) {
    console.log(`✅ pi MCP servers already up to date (${MCP_FILE})`);
    return;
  }

  const mode: number = fs.existsSync(MCP_FILE)
    ? fs.statSync(MCP_FILE).mode & 0o777
    : 0o600;
  replacePrivateFile(MCP_FILE, `${JSON.stringify(next, null, 2)}\n`, mode);
  console.log(`✅ pi MCP servers updated (${MCP_FILE})`);
}
