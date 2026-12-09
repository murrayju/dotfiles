import fs from 'fs-extra';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as os from 'os';
import { ghEnvironment } from './gh-stack.ts';

const RETRY_HINT =
  'Log in with `gh auth login`, then run `./bs ssh-authorized-keys`.';
// ssh refuses keys in a directory or file that other users can open.
const SSH_DIR_MODE = 0o700;
const AUTHORIZED_KEYS_MODE = 0o600;
const BEGIN_MARKER = '# BEGIN dotfiles github-authorized-keys';
const END_MARKER = '# END dotfiles github-authorized-keys';

const KEY_TYPE_SET = new Set<string>([
  'ssh-ed25519',
  'ssh-rsa',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'sk-ssh-ed25519@openssh.com',
  'sk-ecdsa-sha2-nistp256@openssh.com',
]);

const BASE64_KEY_PATTERN = /^AAAA[A-Za-z0-9+/]+=*$/;

export interface ParsedKeyLine {
  kind: 'plain' | 'restricted';
  keyMaterial: string;
}

export type GithubKeyParseResult =
  { ok: true; keys: string[] } | { ok: false; badLine: string };

export type MergeResult =
  | {
      ok: true;
      content: string;
      managedCount: number;
      absorbedCount: number;
      skippedRestrictedCount: number;
    }
  | { ok: false; error: string };

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t';
}

function findWhitespace(text: string, start: number): number {
  let i = start;
  while (i < text.length && !isWhitespace(text[i])) {
    i++;
  }
  return i;
}

function skipWhitespace(text: string, start: number): number {
  let i = start;
  while (i < text.length && isWhitespace(text[i])) {
    i++;
  }
  return i;
}

/** Advance past an OpenSSH options field, respecting double-quoted values. */
function skipOptionsField(text: string): number | undefined {
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '\\' && i + 1 < text.length) {
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (isWhitespace(ch)) {
      return i;
    }
  }
  return undefined;
}

/** Extract the key type and base64 blob from an authorized_keys line. */
export function parseAuthorizedKeyLine(
  line: string,
): ParsedKeyLine | undefined {
  const trimmed = line.replace(/\r$/, '').trimStart();
  if (!trimmed || trimmed.startsWith('#')) {
    return undefined;
  }

  const firstEnd = findWhitespace(trimmed, 0);
  const firstToken = trimmed.slice(0, firstEnd);
  if (KEY_TYPE_SET.has(firstToken)) {
    const keyStart = skipWhitespace(trimmed, firstEnd);
    const keyEnd = findWhitespace(trimmed, keyStart);
    const keyBlob = trimmed.slice(keyStart, keyEnd);
    if (BASE64_KEY_PATTERN.test(keyBlob)) {
      return { kind: 'plain', keyMaterial: `${firstToken} ${keyBlob}` };
    }
    return undefined;
  }

  // OpenSSH options form one whitespace-delimited field, except inside
  // double quotes. Skip that field, then read `<type> <base64>`.
  const optionsEnd = skipOptionsField(trimmed);
  if (optionsEnd === undefined) {
    return undefined;
  }
  const typeStart = skipWhitespace(trimmed, optionsEnd);
  const typeEnd = findWhitespace(trimmed, typeStart);
  const keyType = trimmed.slice(typeStart, typeEnd);
  if (!KEY_TYPE_SET.has(keyType)) {
    return undefined;
  }
  const keyStart = skipWhitespace(trimmed, typeEnd);
  const keyEnd = findWhitespace(trimmed, keyStart);
  const keyBlob = trimmed.slice(keyStart, keyEnd);
  if (!BASE64_KEY_PATTERN.test(keyBlob)) {
    return undefined;
  }
  return { kind: 'restricted', keyMaterial: `${keyType} ${keyBlob}` };
}

/** Validate every non-empty key line that GitHub returned. */
export function parseGithubKeyLines(rawOutput: string): GithubKeyParseResult {
  const keys: string[] = [];
  for (const rawLine of rawOutput.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    const parts = trimmed.split(' ');
    if (
      parts.length !== 2 ||
      !KEY_TYPE_SET.has(parts[0]) ||
      !BASE64_KEY_PATTERN.test(parts[1])
    ) {
      return { ok: false, badLine: trimmed };
    }
    keys.push(`${parts[0]} ${parts[1]}`);
  }
  return { ok: true, keys };
}

/**
 * Merge GitHub keys into the managed block of `authorized_keys`.
 *
 * Lines outside the managed block stay untouched, except option-free lines
 * whose key already appears in the GitHub list: those move into the managed
 * block so a later deletion on GitHub removes them here. Lines with an OpenSSH
 * options prefix stay outside, and the managed block omits their keys so the
 * restriction is never bypassed.
 */
export function mergeAuthorizedKeys(
  existingContent: string | undefined,
  login: string,
  githubKeys: string[],
): MergeResult {
  const lines: string[] =
    existingContent === undefined || existingContent === ''
      ? []
      : (existingContent.endsWith('\n')
          ? existingContent.slice(0, -1)
          : existingContent
        ).split('\n');

  const beginIndices: number[] = [];
  const endIndices: number[] = [];
  lines.forEach((line, index) => {
    const stripped = line.replace(/\r$/, '');
    if (stripped === BEGIN_MARKER) {
      beginIndices.push(index);
    } else if (stripped === END_MARKER) {
      endIndices.push(index);
    }
  });

  if (beginIndices.length > 1 || endIndices.length > 1) {
    return {
      ok: false,
      error: 'Found duplicate managed-block markers in authorized_keys.',
    };
  }
  if (beginIndices.length !== endIndices.length) {
    return {
      ok: false,
      error: 'Found an unmatched managed-block marker in authorized_keys.',
    };
  }
  if (beginIndices.length === 1 && beginIndices[0] > endIndices[0]) {
    return {
      ok: false,
      error: 'Found END marker before BEGIN marker in authorized_keys.',
    };
  }

  const hasBlock = beginIndices.length === 1;
  const beforeLines = hasBlock ? lines.slice(0, beginIndices[0]) : lines;
  const afterLines = hasBlock ? lines.slice(endIndices[0] + 1) : [];

  const uniqueGithubKeys = [...new Set(githubKeys)];
  const githubKeySet = new Set(uniqueGithubKeys);

  const restrictedKeys = new Set<string>();
  for (const line of [...beforeLines, ...afterLines]) {
    const parsed = parseAuthorizedKeyLine(line);
    if (parsed?.kind === 'restricted') {
      restrictedKeys.add(parsed.keyMaterial);
    }
  }

  let absorbedCount = 0;
  const keepUnmanagedLine = (line: string): boolean => {
    const parsed = parseAuthorizedKeyLine(line);
    if (
      parsed?.kind === 'plain' &&
      githubKeySet.has(parsed.keyMaterial) &&
      !restrictedKeys.has(parsed.keyMaterial)
    ) {
      absorbedCount++;
      return false;
    }
    return true;
  };

  const keptBefore = beforeLines.filter(keepUnmanagedLine);
  const keptAfter = afterLines.filter(keepUnmanagedLine);

  const managedKeys = uniqueGithubKeys.filter(
    (key) => !restrictedKeys.has(key),
  );
  const skippedRestrictedCount = uniqueGithubKeys.length - managedKeys.length;
  const managedBlock =
    managedKeys.length > 0
      ? [
          BEGIN_MARKER,
          ...managedKeys.map((key) => `${key} github:${login}`),
          END_MARKER,
        ]
      : [];

  if (!hasBlock && absorbedCount === 0 && managedBlock.length === 0) {
    return {
      ok: true,
      content: existingContent ?? '',
      managedCount: 0,
      absorbedCount: 0,
      skippedRestrictedCount,
    };
  }

  const outputLines = [...keptBefore, ...managedBlock, ...keptAfter];
  const content = outputLines.length > 0 ? `${outputLines.join('\n')}\n` : '';

  return {
    ok: true,
    content,
    managedCount: managedKeys.length,
    absorbedCount,
    skippedRestrictedCount,
  };
}

/** Run gh and return its trimmed stdout, or `undefined` when it fails. */
function ghOutput(args: string[], env: NodeJS.ProcessEnv): string | undefined {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env,
    }).trim();
  } catch {
    return undefined;
  }
}

/** Create `~/.ssh` if missing, and fix group or world access if open. */
function ensureSshDir(sshDir: string): void {
  if (!fs.existsSync(sshDir)) {
    fs.ensureDirSync(sshDir, { mode: SSH_DIR_MODE });
    fs.chmodSync(sshDir, SSH_DIR_MODE);
    return;
  }
  const stats = fs.statSync(sshDir);
  if (!stats.isDirectory()) {
    throw new Error(`${sshDir} exists and is not a directory.`);
  }
  if ((stats.mode & 0o077) !== 0) {
    fs.chmodSync(sshDir, SSH_DIR_MODE);
  }
}

/** Save a backup copy before absorbing pre-existing lines into the block. */
function backupAuthorizedKeys(homeDir: string, content: string): string {
  const backupDir = path.join(homeDir, '.dotfiles_backup');
  fs.ensureDirSync(backupDir);
  let backupPath = path.join(backupDir, 'authorized_keys');
  if (fs.existsSync(backupPath)) {
    backupPath = path.join(backupDir, `authorized_keys-${Date.now()}`);
  }
  fs.writeFileSync(backupPath, content, {
    encoding: 'utf8',
    mode: AUTHORIZED_KEYS_MODE,
  });
  fs.chmodSync(backupPath, AUTHORIZED_KEYS_MODE);
  return backupPath;
}

/** Replace `authorized_keys` atomically with mode 600. */
function writeAuthorizedKeysAtomically(
  sshDir: string,
  targetFile: string,
  content: string,
): void {
  const tempFile = path.join(
    sshDir,
    `.authorized_keys.tmp.${process.pid}.${Date.now()}`,
  );
  try {
    fs.writeFileSync(tempFile, content, {
      encoding: 'utf8',
      mode: AUTHORIZED_KEYS_MODE,
      flag: 'wx',
    });
    fs.chmodSync(tempFile, AUTHORIZED_KEYS_MODE);
    fs.renameSync(tempFile, targetFile);
  } catch (error) {
    if (fs.existsSync(tempFile)) {
      try {
        fs.unlinkSync(tempFile);
      } catch {
        // Keep the original write error.
      }
    }
    throw error;
  }
}

/**
 * Sync the GitHub SSH authentication keys into `~/.ssh/authorized_keys`.
 *
 * Uses `gh` to look up the logged-in account and read its public authentication
 * keys (`users/<login>/keys`), which requires no extra token scope. Writes the
 * keys into a marker-delimited block so manually added keys stay untouched and
 * keys deleted on GitHub are removed on the next run. Failures warn and do not
 * stop the rest of the bootstrap.
 */
export default async function configureSshAuthorizedKeys(): Promise<void> {
  const homeDir = os.homedir();
  const sshDir = path.join(homeDir, '.ssh');
  const authorizedKeysFile = path.join(sshDir, 'authorized_keys');

  const env = ghEnvironment();
  const login = ghOutput(['api', 'user', '--jq', '.login'], env);
  if (!login) {
    console.warn(
      `⚠️  Could not reach GitHub: gh is missing, offline, or not logged in. ${RETRY_HINT}`,
    );
    return;
  }

  // The list of authentication keys is public, so reading it needs no scope.
  const rawKeys = ghOutput(
    ['api', '--paginate', `users/${login}/keys`, '--jq', '.[].key'],
    env,
  );
  if (rawKeys === undefined) {
    console.warn(
      `⚠️  Could not read the GitHub SSH keys of ${login}. ${RETRY_HINT}`,
    );
    return;
  }

  const parsed = parseGithubKeyLines(rawKeys);
  if (!parsed.ok) {
    console.warn(
      `⚠️  GitHub returned an unexpected SSH key line for ${login}; leaving ${authorizedKeysFile} unchanged: ${parsed.badLine}`,
    );
    return;
  }

  if (parsed.keys.length === 0) {
    console.warn(
      `⚠️  GitHub returned no SSH authentication keys for ${login}; leaving ${authorizedKeysFile} unchanged. Remove the managed block by hand if you want to revoke all GitHub keys.`,
    );
    return;
  }

  try {
    ensureSshDir(sshDir);
  } catch (error) {
    console.warn(
      `⚠️  Could not prepare ${sshDir}: ${(error as Error).message}`,
    );
    return;
  }

  let existingStats: fs.Stats | undefined;
  try {
    existingStats = fs.lstatSync(authorizedKeysFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(
        `⚠️  Could not inspect ${authorizedKeysFile}: ${(error as Error).message}`,
      );
      return;
    }
  }

  let existingContent: string | undefined;
  let existingMode: number | undefined;
  if (existingStats) {
    if (existingStats.isSymbolicLink() || !existingStats.isFile()) {
      console.warn(
        `⚠️  Skipping ${authorizedKeysFile}: file is a symlink or not a regular file.`,
      );
      return;
    }
    existingMode = existingStats.mode;
    existingContent = fs.readFileSync(authorizedKeysFile, 'utf8');
  }

  const merged = mergeAuthorizedKeys(existingContent, login, parsed.keys);
  if (!merged.ok) {
    console.warn(
      `⚠️  ${merged.error} Leaving ${authorizedKeysFile} unchanged.`,
    );
    return;
  }

  if (existingContent === merged.content) {
    if (existingMode !== undefined && (existingMode & 0o077) !== 0) {
      fs.chmodSync(authorizedKeysFile, AUTHORIZED_KEYS_MODE);
      console.log(`✅ Fixed permissions on ${authorizedKeysFile} (mode 600)`);
    } else {
      console.log(`✅ Authorized keys are up to date (${authorizedKeysFile})`);
    }
    return;
  }

  if (merged.absorbedCount > 0 && existingContent !== undefined) {
    const backupPath = backupAuthorizedKeys(homeDir, existingContent);
    console.log(
      `ℹ️  Moved ${merged.absorbedCount} existing GitHub key(s) into the managed block (backup: ${backupPath})`,
    );
  }

  try {
    writeAuthorizedKeysAtomically(sshDir, authorizedKeysFile, merged.content);
  } catch (error) {
    console.warn(
      `⚠️  Could not write ${authorizedKeysFile}: ${(error as Error).message}`,
    );
    return;
  }

  const keyLabel = merged.managedCount === 1 ? 'key' : 'keys';
  console.log(
    `✅ Wrote ${merged.managedCount} GitHub authorized ${keyLabel} for ${login} (${authorizedKeysFile})`,
  );
  if (merged.skippedRestrictedCount > 0) {
    console.log(
      `ℹ️  Kept ${merged.skippedRestrictedCount} restricted local key(s) outside the managed block`,
    );
  }
}
