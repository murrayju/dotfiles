import fs from 'fs-extra';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as os from 'os';

const HOME_DIR: string = os.homedir();
// gpg reads GNUPGHOME before it falls back to ~/.gnupg, so the step must write
// where gpg looks.
const GNUPG_DIR: string =
  process.env.GNUPGHOME ?? path.join(HOME_DIR, '.gnupg');
const AGENT_CONFIG_FILE: string = path.join(GNUPG_DIR, 'gpg-agent.conf');
const BACKUP_DIR: string = path.join(HOME_DIR, '.dotfiles_backup');
const PINENTRY_GUARD_SOURCE: string = path.join(
  __dirname,
  '..',
  'bin',
  'pinentry-guard',
);
const PINENTRY_GUARD_FILE: string = path.join(
  HOME_DIR,
  'bin',
  'pinentry-guard',
);
// gpg warns about a homedir that other users can read, and about a
// configuration file that they can read.
const GNUPG_DIR_MODE: number = 0o700;
const AGENT_CONFIG_MODE: number = 0o600;
const PINENTRY_GUARD_MODE: number = 0o755;

/**
 * The agent settings this repository manages. Values are seconds, and 34560000
 * is about 400 days.
 *
 * Each use resets `default-cache-ttl`, and `max-cache-ttl` caps the total
 * lifetime. The cache lives in the agent's memory, so it ends when the agent
 * process ends. A reboot always ends it.
 *
 * The step merges these keys only. An `enable-ssh-support`, a
 * `default-cache-ttl-ssh`, or any other line stays as it is.
 */
const CACHE_SETTINGS: Record<string, string> = {
  'default-cache-ttl': '34560000',
  'max-cache-ttl': '34560000',
};

/**
 * Return the settings to write. `pinentry-program` is managed only when the
 * guard script is in place, so a failure there leaves the old pinentry alone.
 */
function managedSettings(
  pinentryGuardInstalled: boolean,
): Record<string, string> {
  const settings: Record<string, string> = { ...CACHE_SETTINGS };
  if (pinentryGuardInstalled) {
    settings['pinentry-program'] = PINENTRY_GUARD_FILE;
  }
  return settings;
}

/**
 * Copy the pinentry guard to `~/bin`, like the Concentrate pruner.
 *
 * The guard refuses to draw a curses prompt on the pi terminal, because that
 * terminal carries the pi screen. A graphical pinentry still runs.
 */
function installPinentryGuard(): boolean {
  try {
    fs.ensureDirSync(path.dirname(PINENTRY_GUARD_FILE));
    fs.copySync(PINENTRY_GUARD_SOURCE, PINENTRY_GUARD_FILE);
    fs.chmodSync(PINENTRY_GUARD_FILE, PINENTRY_GUARD_MODE);
    return true;
  } catch (error) {
    console.warn(
      `⚠️  Could not install the pinentry guard at ${PINENTRY_GUARD_FILE}. The pinentry program stays as it is.`,
    );
    return false;
  }
}

/** Read the option name of a `name value` line. Comments and blanks have none. */
function readOptionName(line: string): string | undefined {
  const match = /^[ \t]*([A-Za-z0-9][A-Za-z0-9-]*)(?:[ \t]|$)/.exec(line);
  return match?.[1];
}

/**
 * Return `text` with the managed keys set to their values.
 *
 * Every occurrence of a managed key is rewritten in place, so a file with two
 * `default-cache-ttl` lines ends up with two equal ones. A managed key that is
 * missing is appended. Every other line is copied as it is.
 */
function upsertManagedSettings(
  text: string,
  settings: Record<string, string>,
): string {
  const seenSettings = new Set<string>();
  const lines = text.split('\n');
  const updatedLines = lines.map((line) => {
    const name = readOptionName(line);
    const value = name === undefined ? undefined : settings[name];
    if (name === undefined || value === undefined) {
      return line;
    }
    seenSettings.add(name);
    return `${name} ${value}`;
  });
  const missingSettings = Object.entries(settings).filter(
    ([name]) => !seenSettings.has(name),
  );
  if (missingSettings.length === 0) {
    return updatedLines.join('\n');
  }
  const appendedLines = missingSettings.map(
    ([name, value]) => `${name} ${value}`,
  );
  // Drop the empty last element that a trailing newline creates, so the new
  // keys do not land after a blank line.
  const body = updatedLines.join('\n').replace(/\n+$/, '');
  const separator = body === '' ? '' : '\n';
  return `${body}${separator}${appendedLines.join('\n')}\n`;
}

function replaceFile(file: string, text: string): void {
  const temporaryFile = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryFile, text, { mode: AGENT_CONFIG_MODE });
    fs.renameSync(temporaryFile, file);
  } finally {
    fs.rmSync(temporaryFile, { force: true });
  }
}

/** Return the file text, or `undefined` when the file does not exist. */
function readExistingFile(file: string): string | undefined {
  try {
    if (fs.lstatSync(file).isDirectory()) {
      throw new Error(`Refusing to change a directory: ${file}`);
    }
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

/**
 * Make the running agent read the new file.
 *
 * gpgconf sends the agent a SIGHUP. A missing gpg or a failed reload only
 * warns: the next agent start reads the file anyway.
 */
function reloadAgent(): void {
  try {
    execFileSync('gpgconf', ['--homedir', GNUPG_DIR, '--reload', 'gpg-agent'], {
      stdio: 'ignore',
    });
  } catch (error) {
    console.log(
      'Could not reload gpg-agent. The settings apply at the next start.',
    );
  }
}

/**
 * Keep the passphrase in the agent for the login session, so pinentry asks
 * once per boot instead of once per signature.
 *
 * The step writes only the managed keys, so the rest of the agent settings
 * stay under the user's control.
 */
export default async function configureGpgAgent(): Promise<void> {
  const pinentryGuardInstalled: boolean = installPinentryGuard();
  const settings: Record<string, string> = managedSettings(
    pinentryGuardInstalled,
  );

  fs.ensureDirSync(GNUPG_DIR, { mode: GNUPG_DIR_MODE });
  if ((fs.statSync(GNUPG_DIR).mode & 0o777) !== GNUPG_DIR_MODE) {
    fs.chmodSync(GNUPG_DIR, GNUPG_DIR_MODE);
    console.log(
      `✅ Restricted ${GNUPG_DIR} to mode ${GNUPG_DIR_MODE.toString(8)}`,
    );
  }

  const currentText: string = readExistingFile(AGENT_CONFIG_FILE) ?? '';
  const nextText: string = upsertManagedSettings(currentText, settings);
  if (currentText === nextText) {
    console.log(`✅ gpg-agent settings are in place (${AGENT_CONFIG_FILE})`);
    return;
  }

  if (currentText !== '') {
    fs.ensureDirSync(BACKUP_DIR);
    const backupFile = path.join(BACKUP_DIR, `gpg-agent.conf-${Date.now()}`);
    fs.writeFileSync(backupFile, currentText, { mode: AGENT_CONFIG_MODE });
    console.log(`⚠️  Changed the existing settings (backup: ${backupFile})`);
  }

  replaceFile(AGENT_CONFIG_FILE, nextText);
  console.log(`✅ gpg-agent settings written (${AGENT_CONFIG_FILE})`);
  reloadAgent();
}
