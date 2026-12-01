import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const GIT_SIGNING_SUBCOMMANDS: string[] = [
  'commit',
  'tag',
  'merge',
  'pull',
  'rebase',
  'cherry-pick',
  'revert',
  'am',
];

// Subcommands that only report or undo work make no commit, so they never sign.
const GIT_WITHOUT_COMMIT_FLAGS: RegExp =
  /--(abort|continue|skip|quit|no-commit)\b/;
// A tag listing, deletion, or check creates no tag object, so it never signs.
const GIT_TAG_WITHOUT_CREATE_FLAGS: RegExp =
  /(^|\s)(-l|--list|-d|--delete|-v|--verify|-n|--contains|--points-at|--merged|--no-merged|--column)(\s|$)/;

interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

/**
 * Build the environment for a gpg call from this extension.
 *
 * `GPG_TTY` points at the pi terminal. The call drops it, so a failing option
 * can never draw pinentry there. `PINENTRY_USER_DATA` stays set, so the
 * pinentry guard refuses to prompt as well.
 */
function gpgEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env };
  delete environment.GPG_TTY;
  environment.PINENTRY_USER_DATA = 'pi';
  return environment;
}

function runCommand(
  command: string,
  args: string[],
  cwd: string | undefined,
  input?: string,
): CommandResult {
  const result = spawnSync(command, args, {
    cwd,
    env: gpgEnvironment(),
    input,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

/** Read the colon-separated records that `gpg --with-colons` prints. */
function colonRecords(text: string): string[][] {
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => line.split(':'));
}

/** Return the value of one git config key, or an empty string. */
function gitConfig(key: string, cwd: string): string {
  return runCommand('git', ['config', '--get', key], cwd).stdout.trim();
}

/**
 * Read a git boolean that the command line can override.
 *
 * `git -c commit.gpgsign=false commit` signs nothing, and the stored value does
 * not show that.
 */
function gitBooleanSetting(command: string, key: string, cwd: string): boolean {
  const inlinePattern = new RegExp(
    `-c\\s+${key.replaceAll('.', '\\.')}=(\\S+)`,
  );
  const inlineMatch = inlinePattern.exec(command);
  if (inlineMatch !== null) {
    return ['true', 'yes', 'on', '1'].includes(inlineMatch[1]!.toLowerCase());
  }
  return gitConfig(key, cwd) === 'true';
}

/**
 * Return the key that git signs with, or `undefined` when git does not need one
 * from this script.
 *
 * git can sign with an ssh or x509 key, and this extension does not handle
 * those formats.
 */
export function signingKeySelector(cwd: string): string | undefined {
  const format = gitConfig('gpg.format', cwd);
  if (format === 'ssh' || format === 'x509') {
    return undefined;
  }
  const configuredKey = gitConfig('user.signingkey', cwd);
  if (configuredKey.length > 0) {
    return configuredKey;
  }
  const email = gitConfig('user.email', cwd);
  return email.length > 0 ? email : undefined;
}

/** Return true when git sign with something other than gpg. */
function gitUsesAnotherSigner(cwd: string): boolean {
  const format = gitConfig('gpg.format', cwd);
  return format === 'ssh' || format === 'x509';
}

/**
 * Return the keygrips that can sign, for the key behind `selector`.
 *
 * The `grp` record follows the `sec` or `ssb` record it belongs to, so the
 * capabilities of the record before it decide whether the keygrip counts.
 */
export function signingKeygrips(
  selector: string | undefined,
  cwd: string,
): string[] {
  const args: string[] = [
    '--with-colons',
    '--with-keygrip',
    '--list-secret-keys',
  ];
  if (selector !== undefined) {
    args.push(selector);
  }
  const result = runCommand('gpg', args, cwd);
  if (result.status !== 0) {
    return [];
  }
  const keygrips: string[] = [];
  let canSign = false;
  for (const record of colonRecords(result.stdout)) {
    const [recordType] = record;
    if (recordType === 'sec' || recordType === 'ssb') {
      const capabilities = record[11] ?? '';
      canSign = capabilities.includes('s') || capabilities.includes('S');
      continue;
    }
    if (recordType === 'grp' && canSign) {
      const keygrip = record[9] ?? '';
      if (keygrip.length > 0) {
        keygrips.push(keygrip);
      }
    }
  }
  return keygrips;
}

/**
 * Return true when gpg-agent holds the passphrase for all of the keygrips.
 *
 * `keyinfo --list` prints `S KEYINFO <keygrip> <type> <ttl> <cached> ...`, and
 * the cached field is `1` while the agent can sign without a prompt.
 */
export function keygripsAreCached(keygrips: string[], cwd: string): boolean {
  if (keygrips.length === 0) {
    return true;
  }
  const result = runCommand(
    'gpg-connect-agent',
    ['keyinfo --list', '/bye'],
    cwd,
  );
  if (result.status !== 0) {
    return false;
  }
  const cachedKeygrips = new Set<string>();
  for (const line of result.stdout.split('\n')) {
    const fields = line.split(' ').filter((field) => field.length > 0);
    if (fields[0] === 'S' && fields[1] === 'KEYINFO' && fields[6] === '1') {
      const keygrip = fields[2];
      if (keygrip !== undefined) {
        cachedKeygrips.add(keygrip);
      }
    }
  }
  return keygrips.every((keygrip) => cachedKeygrips.has(keygrip));
}

export interface UnlockResult {
  ok: boolean;
  message: string;
}

/**
 * Sign a throwaway file with the passphrase, which makes gpg-agent cache it.
 *
 * The passphrase travels on stdin only, so it never appears in the process
 * list. A wrong passphrase fails at once, so this call also checks the input.
 * The agent then signs without a pinentry for the rest of its cache lifetime.
 */
export function unlockSigningKey(
  selector: string | undefined,
  passphrase: string,
  cwd: string,
): UnlockResult {
  const workDirectory = mkdtempSync(path.join(os.tmpdir(), 'pi-gpg-unlock-'));
  try {
    const challengeFile = path.join(workDirectory, 'challenge.txt');
    const signatureFile = path.join(workDirectory, 'challenge.sig');
    writeFileSync(challengeFile, 'pi gpg unlock\n', { mode: 0o600 });
    const args: string[] = [
      '--batch',
      '--pinentry-mode',
      'loopback',
      '--passphrase-fd',
      '0',
      '--detach-sign',
      '--output',
      signatureFile,
    ];
    if (selector !== undefined) {
      args.push('--local-user', selector);
    }
    args.push(challengeFile);
    const result = runCommand('gpg', args, cwd, `${passphrase}\n`);
    if (result.status === 0) {
      return { ok: true, message: 'gpg-agent cached the passphrase' };
    }
    const lastLine = result.stderr
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .pop();
    return { ok: false, message: lastLine ?? 'gpg refused the passphrase' };
  } finally {
    rmSync(workDirectory, { recursive: true, force: true });
  }
}

/** The git options that take a separate value, so the subcommand comes later. */
const GIT_OPTIONS_WITH_VALUE: Set<string> = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
  '--config-env',
  '--attr-source',
  '--super-prefix',
]);

interface GitInvocation {
  subcommand: string;
  argumentsText: string;
}

/**
 * Find every git invocation in a shell command line.
 *
 * The subcommand follows the global options, so `git -c commit.gpgsign=false
 * commit` signs nothing. A later word that happens to equal a subcommand is
 * not one: `git config --get commit.gpgsign` is a read. A chained command has
 * more than one invocation, and any of them can sign.
 */
function gitInvocations(command: string): GitInvocation[] {
  const tokens = command.split(/\s+/).filter((token) => token.length > 0);
  const invocations: GitInvocation[] = [];
  for (let gitIndex = 0; gitIndex < tokens.length; gitIndex++) {
    const token = tokens[gitIndex]!;
    if (token !== 'git' && !token.endsWith('/git')) {
      continue;
    }
    let index = gitIndex + 1;
    while (index < tokens.length) {
      const option = tokens[index]!;
      if (!option.startsWith('-')) {
        break;
      }
      const takesValue = GIT_OPTIONS_WITH_VALUE.has(option);
      index += takesValue ? 2 : 1;
    }
    const subcommand = tokens[index];
    if (subcommand !== undefined) {
      invocations.push({
        subcommand,
        argumentsText: tokens.slice(index + 1).join(' '),
      });
    }
  }
  return invocations;
}

/**
 * Return true when the command can make gpg ask for the signing passphrase.
 *
 * git signs a commit through `commit.gpgsign`, and a tag through `tag.gpgsign`,
 * for every subcommand that creates a commit or a tag. A signoff flag
 * (`git commit -s`) does not sign, so only `git tag` treats `-s` as a request
 * for a signature. A listing, a deletion, or an undo makes no object, so it
 * needs no passphrase.
 */
export function isGpgSigningCommand(command: string, cwd: string): boolean {
  for (const invocation of gitInvocations(command)) {
    if (!GIT_SIGNING_SUBCOMMANDS.includes(invocation.subcommand)) {
      continue;
    }
    const argumentsText = invocation.argumentsText;
    const subcommand = invocation.subcommand;
    if (
      /--no-gpg-sign\b/.test(argumentsText) ||
      GIT_WITHOUT_COMMIT_FLAGS.test(argumentsText) ||
      gitUsesAnotherSigner(cwd)
    ) {
      continue;
    }
    if (/(^|\s)-S(\s|$)|--gpg-sign\b/.test(argumentsText)) {
      return true;
    }
    if (subcommand === 'tag') {
      if (/(^|\s)-s(\s|$)|--sign\b/.test(argumentsText)) {
        return true;
      }
      if (
        argumentsText.length > 0 &&
        !GIT_TAG_WITHOUT_CREATE_FLAGS.test(argumentsText) &&
        gitBooleanSetting(command, 'tag.gpgsign', cwd)
      ) {
        return true;
      }
      continue;
    }
    if (gitBooleanSetting(command, 'commit.gpgsign', cwd)) {
      return true;
    }
  }
  if (/\bgpg\b/.test(command)) {
    return /(^|\s)(--sign|--detach-sign|--clear-sign|--decrypt|-s|-b|-d)(\s|$)/.test(
      command,
    );
  }
  return false;
}
