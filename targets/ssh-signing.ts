import fs from 'fs-extra';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import * as os from 'os';
import { ghEnvironment } from './gh-stack.ts';

const HOME_DIR: string = os.homedir();
const SSH_DIR: string = path.join(HOME_DIR, '.ssh');
// dotfiles/.gitconfig names this public key in `user.signingkey`.
const SIGNING_KEY_FILE: string = path.join(SSH_DIR, 'id_ed25519');
const SIGNING_PUBLIC_KEY_FILE: string = `${SIGNING_KEY_FILE}.pub`;
const LOCAL_GIT_CONFIG_FILE: string = path.join(HOME_DIR, '.gitconfig.local');
// dotfiles/.gitconfig names this file in `gpg.ssh.allowedSignersFile`.
const ALLOWED_SIGNERS_FILE: string = path.join(SSH_DIR, 'allowed_signers');
const RETRY_HINT = 'Log in with `gh auth login`, then run `./bs ssh-signing`.';
// ssh refuses keys in a directory that other users can open.
const SSH_DIR_MODE: number = 0o700;
const SIGNING_KEY_SCOPE = 'admin:ssh_signing_key';
// A GnuPG key ID or fingerprint, with an optional `!` suffix. An SSH signing
// key is a path or a `key::` literal, so it never matches.
const GPG_KEY_ID_PATTERN = '^[0-9A-Fa-f]{8,40}!?$';

/** The short host name, which names the key on GitHub. */
function machineName(): string {
  return os.hostname().replace(/\.local$/, '');
}

/** Return `<type> <base64>` from a public key line, without the comment. */
function keyMaterial(publicKeyLine: string): string {
  return publicKeyLine.trim().split(/\s+/).slice(0, 2).join(' ');
}

/** True when ssh-keygen can read the private key with an empty passphrase. */
function keyHasNoPassphrase(): boolean {
  const result = spawnSync(
    'ssh-keygen',
    ['-y', '-P', '', '-f', SIGNING_KEY_FILE],
    { stdio: 'ignore' },
  );
  return result.status === 0;
}

/**
 * Make sure this machine has its own signing key.
 *
 * A new key has no passphrase, so git signs without a prompt. That matters
 * because pi runs git in a terminal that cannot show a prompt. Each machine
 * has its own key, so a lost machine costs one key on GitHub.
 */
function ensureSigningKey(): void {
  fs.ensureDirSync(SSH_DIR, { mode: SSH_DIR_MODE });
  fs.chmodSync(SSH_DIR, SSH_DIR_MODE);

  if (!fs.existsSync(SIGNING_KEY_FILE)) {
    console.log(`Creating ${SIGNING_KEY_FILE}...`);
    execFileSync(
      'ssh-keygen',
      [
        '-q',
        '-t',
        'ed25519',
        '-N',
        '',
        '-C',
        `${os.userInfo().username}@${machineName()}`,
        '-f',
        SIGNING_KEY_FILE,
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    console.log(`✅ Created ${SIGNING_KEY_FILE}`);
    return;
  }

  if (!keyHasNoPassphrase()) {
    console.warn(
      `⚠️  ${SIGNING_KEY_FILE} has a passphrase. git asks for it at each signature unless ssh-agent holds the key.`,
    );
  }
  if (!fs.existsSync(SIGNING_PUBLIC_KEY_FILE)) {
    // ssh-keygen asks for the passphrase on the terminal, if there is one.
    const publicKey: string = execFileSync(
      'ssh-keygen',
      ['-y', '-f', SIGNING_KEY_FILE],
      { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] },
    );
    fs.writeFileSync(SIGNING_PUBLIC_KEY_FILE, publicKey, { mode: 0o644 });
    console.log(`✅ Wrote ${SIGNING_PUBLIC_KEY_FILE}`);
  }
  console.log(`✅ Signing key is in place (${SIGNING_PUBLIC_KEY_FILE})`);
}

/**
 * Remove a GnuPG `user.signingkey` from `~/.gitconfig.local`.
 *
 * That file loads last, so an old GnuPG key ID there hides the SSH key that
 * dotfiles/.gitconfig names, and every signature fails.
 */
function removeGpgSigningKeyOverride(): void {
  if (!fs.existsSync(LOCAL_GIT_CONFIG_FILE)) {
    return;
  }
  // git exits 5 when no value matches.
  const result = spawnSync(
    'git',
    [
      'config',
      '--file',
      LOCAL_GIT_CONFIG_FILE,
      '--unset-all',
      'user.signingkey',
      GPG_KEY_ID_PATTERN,
    ],
    { stdio: 'ignore' },
  );
  if (result.status === 0) {
    console.log(
      `✅ Removed the GnuPG user.signingkey from ${LOCAL_GIT_CONFIG_FILE}`,
    );
  }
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

/** Add the key on GitHub. Return gh's error text when it fails. */
function addSigningKey(env: NodeJS.ProcessEnv): string | undefined {
  const result = spawnSync(
    'gh',
    [
      'ssh-key',
      'add',
      SIGNING_PUBLIC_KEY_FILE,
      '--type',
      'signing',
      '--title',
      machineName(),
    ],
    { encoding: 'utf8', stdio: ['ignore', 'inherit', 'pipe'], env },
  );
  if (result.status === 0) {
    return undefined;
  }
  return result.stderr || result.error?.message || 'gh ssh-key add failed';
}

/**
 * Ask for the token scope that adds signing keys.
 *
 * gh shows a one-time code and opens the browser, so the prompts stay on.
 */
function refreshSigningKeyScope(env: NodeJS.ProcessEnv): boolean {
  const interactiveEnv: NodeJS.ProcessEnv = { ...env };
  delete interactiveEnv.GH_PROMPT_DISABLED;
  const result = spawnSync(
    'gh',
    ['auth', 'refresh', '-h', 'github.com', '-s', SIGNING_KEY_SCOPE],
    { stdio: 'inherit', env: interactiveEnv },
  );
  return result.status === 0;
}

/**
 * Register the key with GitHub as a signing key, so GitHub shows the commits
 * as Verified. Only the upload needs `admin:ssh_signing_key`.
 */
function registerSigningKey(
  env: NodeJS.ProcessEnv,
  githubKeys: string[],
  localKey: string,
): void {
  if (githubKeys.includes(localKey)) {
    console.log(`✅ GitHub has the signing key of ${machineName()}`);
    return;
  }

  console.log(`Adding the signing key of ${machineName()} to GitHub...`);
  let error: string | undefined = addSigningKey(env);
  if (error?.includes(SIGNING_KEY_SCOPE)) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      console.warn(
        `⚠️  gh needs the ${SIGNING_KEY_SCOPE} scope. Run \`gh auth refresh -h github.com -s ${SIGNING_KEY_SCOPE}\`, then \`./bs ssh-signing\`.`,
      );
      return;
    }
    console.log(`gh needs the ${SIGNING_KEY_SCOPE} scope to add the key.`);
    if (refreshSigningKeyScope(env)) {
      error = addSigningKey(env);
    }
  }
  if (error !== undefined) {
    console.warn(`⚠️  Could not add the signing key to GitHub:\n${error}`);
    console.warn(`  ${RETRY_HINT}`);
    return;
  }
  console.log(`✅ Added the signing key of ${machineName()} to GitHub`);
}

/**
 * Write the keys that git accepts when it checks a signature.
 *
 * The file trusts the GitHub signing keys of `login`, which are the keys of
 * all your machines, and this machine's key. Each line names `login` as the
 * signer, so git shows `Good "git" signature for <login>`. The GitHub list is
 * the source, so a key that you delete on GitHub stops being trusted at the
 * next bootstrap.
 */
function writeAllowedSigners(login: string, keys: string[]): void {
  const text: string = keys
    .map((key) => `${login} namespaces="git" ${key}\n`)
    .join('');
  const currentText: string | undefined = fs.existsSync(ALLOWED_SIGNERS_FILE)
    ? fs.readFileSync(ALLOWED_SIGNERS_FILE, 'utf8')
    : undefined;
  if (currentText === text) {
    console.log(`✅ Allowed signers are up to date (${ALLOWED_SIGNERS_FILE})`);
    return;
  }
  fs.writeFileSync(ALLOWED_SIGNERS_FILE, text, { mode: 0o644 });
  console.log(
    `✅ Wrote ${keys.length} allowed signing keys (${ALLOWED_SIGNERS_FILE})`,
  );
}

/**
 * Sign commits and tags with this machine's SSH key, and check signatures
 * with the GitHub signing keys.
 *
 * dotfiles/.gitconfig selects SSH signing and names the key and the allowed
 * signers file. This step creates the key, clears an old GnuPG override,
 * registers the key with GitHub, and writes the allowed signers. It runs after
 * mise, because `gh` comes from mise. A failure warns and does not stop the
 * rest of the bootstrap.
 */
export default async function configureSshSigning(): Promise<void> {
  try {
    ensureSigningKey();
  } catch (error) {
    console.warn(
      `⚠️  Could not prepare ${SIGNING_PUBLIC_KEY_FILE}, so git cannot sign: ${(error as Error).message}`,
    );
    return;
  }
  removeGpgSigningKeyOverride();

  const env: NodeJS.ProcessEnv = ghEnvironment();
  const login: string | undefined = ghOutput(
    ['api', 'user', '--jq', '.login'],
    env,
  );
  if (!login) {
    console.warn(
      `⚠️  Could not reach GitHub: gh is missing, offline, or not logged in. ${RETRY_HINT}`,
    );
    return;
  }
  // The list of signing keys is public, so reading it needs no extra scope.
  const githubKeyLines: string | undefined = ghOutput(
    ['api', '--paginate', `users/${login}/ssh_signing_keys`, '--jq', '.[].key'],
    env,
  );
  if (githubKeyLines === undefined) {
    console.warn(
      `⚠️  Could not read the GitHub signing keys of ${login}. ${RETRY_HINT}`,
    );
    return;
  }
  const githubKeys: string[] = githubKeyLines
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(keyMaterial);
  const localKey: string = keyMaterial(
    fs.readFileSync(SIGNING_PUBLIC_KEY_FILE, 'utf8'),
  );

  registerSigningKey(env, githubKeys, localKey);
  // Add this machine's key also when the upload failed, so local commits
  // still pass the check.
  writeAllowedSigners(login, [...new Set([...githubKeys, localKey])]);
}
