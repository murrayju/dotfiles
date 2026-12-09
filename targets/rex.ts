import fs from 'fs-extra';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import * as os from 'os';

const HOME_DIR: string = os.homedir();
const REX_INSTALL_URL: string = 'https://pkgs.superlogical.com/rex/install.sh';
const REX_INSTALL_COMMAND: string = `curl -fsSL ${REX_INSTALL_URL} | sh`;
const REX_TAILSCALE_DROPIN_NAME: string = '10-tailscale.conf';
export const REX_ENABLE_ENV_VAR: string = 'DOTFILES_ENABLE_REX';

/** Return true when Rex bootstrap setup is enabled in the environment. */
export function isRexEnabled(): boolean {
  const value = (process.env[REX_ENABLE_ENV_VAR] ?? '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

/**
 * Return true when `binary` is Superlogical's Rex.
 *
 * Some Linux distributions ship a Perl tool also named `rex`. That tool treats
 * `version` as a task and looks for a Rexfile in the working directory, so this
 * runs from the temporary directory with a timeout.
 */
function isSuperlogicalRex(binary: string): boolean {
  try {
    if (!fs.statSync(binary).isFile()) {
      return false;
    }
  } catch {
    return false;
  }
  const result = spawnSync(binary, ['version'], {
    cwd: os.tmpdir(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 5000,
  });
  return result.status === 0 && /^rex\s+\S/i.test(result.stdout);
}

/** Return the path to an installed Rex binary, if there is one. */
export function findRex(): string | undefined {
  const pathDirs = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean);
  const candidates = [
    ...new Set([
      ...pathDirs.map((dir) => path.join(dir, 'rex')),
      '/usr/bin/rex',
      '/usr/local/bin/rex',
      path.join(HOME_DIR, '.local/bin/rex'),
    ]),
  ];
  for (const candidate of candidates) {
    if (isSuperlogicalRex(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

interface CommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface RexTailscaleStatus {
  state: string;
  dnsName?: string;
  httpsUrl?: string;
  authUrl?: string;
}

interface RexServerStatus {
  tailscale?: RexTailscaleStatus;
}

/** Return true when a child process stopped from Ctrl+C. */
function isInterrupted(result: CommandResult): boolean {
  return result.signal === 'SIGINT' || result.code === 130;
}

/**
 * Run a process with the terminal attached.
 *
 * The Rex installer calls `sudo` on standard Linux distributions, so it keeps
 * the controlling terminal instead of using `runUnattended`. On Ctrl+C, the
 * parent waits for the child to exit so `sudo` restores terminal echo.
 */
function runProcess(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
    });

    const ignoreSigint = () => {};
    process.on('SIGINT', ignoreSigint);
    const cleanup = () => {
      process.off('SIGINT', ignoreSigint);
    };

    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('exit', (code, signal) => {
      cleanup();
      resolve({ code, signal });
    });
  });
}

/** Return true when a systemd user unit is enabled. */
function isUserUnitEnabled(unit: string): boolean {
  const result = spawnSync('systemctl', ['--user', 'is-enabled', unit], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 5000,
  });
  return result.status === 0 && result.stdout.trim() === 'enabled';
}

/** Return true when a systemd user unit is active. */
function isUserUnitActive(unit: string): boolean {
  const result = spawnSync('systemctl', ['--user', 'is-active', unit], {
    stdio: 'ignore',
    timeout: 5000,
  });
  return result.status === 0;
}

/** Return true when a systemd user unit is both enabled and active. */
function isUserUnitEnabledAndActive(unit: string): boolean {
  return isUserUnitEnabled(unit) && isUserUnitActive(unit);
}

/**
 * Return true when a systemd user unit already manages the Rex server.
 *
 * `rex server install` enables `rex.socket`. Users can also switch to
 * `rex.service`, so either unit counts as installed.
 */
function isRexServerInstalled(): boolean {
  return (
    isUserUnitEnabledAndActive('rex.socket') ||
    isUserUnitEnabledAndActive('rex.service')
  );
}

/** Return the systemd user unit configuration directory. */
function systemdUserConfigDir(): string {
  const xdgConfigHome = process.env.XDG_CONFIG_HOME;
  const configHome =
    xdgConfigHome && path.isAbsolute(xdgConfigHome)
      ? xdgConfigHome
      : path.join(HOME_DIR, '.config');
  return path.join(configHome, 'systemd', 'user');
}

/** Format an argument for a systemd ExecStart= line. */
function formatSystemdArg(value: string): string {
  const escapedSpecifiers = value.replaceAll('%', '%%');
  if (!/[\s"'\\]/.test(escapedSpecifiers)) {
    return escapedSpecifiers;
  }
  const escaped = escapedSpecifiers
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"');
  return `"${escaped}"`;
}

/** Build the systemd drop-in content that starts Rex with built-in Tailscale. */
function rexTailscaleDropInContent(rexBin: string): string {
  return [
    '# Managed by dotfiles (./bs rex)',
    '[Service]',
    'ExecStart=',
    `ExecStart=${formatSystemdArg(rexBin)} server run --log-format text --tailscale`,
    '',
  ].join('\n');
}

/** Return a non-empty string field from an object, or undefined. */
function readStringField(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Read local Rex server status JSON without auto-starting a server. */
function readRexServerStatus(rexBin: string): RexServerStatus | undefined {
  const result = spawnSync(
    rexBin,
    ['server', 'status', '--autostart=false', '--json'],
    {
      cwd: os.tmpdir(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    },
  );
  if (result.error || result.status !== 0) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return undefined;
  }

  const root = parsed as Record<string, unknown>;
  const rawTailscale = root.tailscale;
  if (
    !rawTailscale ||
    typeof rawTailscale !== 'object' ||
    Array.isArray(rawTailscale)
  ) {
    return {};
  }

  const ts = rawTailscale as Record<string, unknown>;
  const state = readStringField(ts, 'state');
  if (!state) {
    return {};
  }

  const rawHttps = ts.https;
  const httpsUrl =
    rawHttps && typeof rawHttps === 'object' && !Array.isArray(rawHttps)
      ? readStringField(rawHttps as Record<string, unknown>, 'url')
      : undefined;

  return {
    tailscale: {
      state,
      dnsName: readStringField(ts, 'dns_name'),
      httpsUrl,
      authUrl: readStringField(ts, 'auth_url'),
    },
  };
}

/** Install the Rex binary when it is missing and return its path. */
async function ensureRexInstalled(): Promise<string | undefined> {
  const existing = findRex();
  if (existing) {
    console.log(`✅ Rex already installed (${existing})`);
    return existing;
  }

  console.log('Installing Rex...');
  let result: CommandResult = { code: -1, signal: null };
  try {
    result = await runProcess('/bin/bash', [
      '-o',
      'pipefail',
      '-c',
      REX_INSTALL_COMMAND,
    ]);
  } catch {
    result = { code: -1, signal: null };
  }

  if (isInterrupted(result)) {
    process.exit(130);
  }

  const installed = findRex();
  if (result.code !== 0) {
    if (installed) {
      console.warn(
        `⚠️  Rex is installed (${installed}), but the installer exited with an error. Check the output above.`,
      );
      return undefined;
    }
    console.warn('⚠️  Rex installation failed. Install it manually with:');
    console.warn(`  ${REX_INSTALL_COMMAND}`);
    console.warn(
      `  Or without sudo: curl -fsSL ${REX_INSTALL_URL} | sh -s -- --user`,
    );
    return undefined;
  }

  if (installed) {
    console.log(`✅ Rex installed (${installed})`);
    return installed;
  }
  console.log('✅ Rex installed, but it is not on the PATH of this shell yet.');
  return undefined;
}

/** Run `rex server install` when no systemd user unit manages Rex yet. */
async function ensureRexServerInstalled(rexBin: string): Promise<boolean> {
  if (isRexServerInstalled()) {
    console.log('✅ Rex server already installed');
    return true;
  }

  console.log('Installing Rex server...');
  let result: CommandResult = { code: -1, signal: null };
  try {
    result = await runProcess(rexBin, ['server', 'install']);
  } catch {
    result = { code: -1, signal: null };
  }

  if (isInterrupted(result)) {
    process.exit(130);
  }

  if (result.code !== 0) {
    console.warn(
      '⚠️  Rex server installation failed (or systemd is not available). Run `rex server install` to try again.',
    );
    return false;
  }

  console.log('✅ Rex server installed');
  return true;
}

/**
 * Configure `rex.service` to start at boot with `--tailscale`.
 *
 * Writes a `10-tailscale.conf` drop-in (before `override.conf`, so manual
 * `systemctl --user edit rex.service` overrides still take precedence) and
 * enables `rex.service` without restarting an active server.
 */
function ensureRexTailscaleService(rexBin: string): void {
  const dropInPath = path.join(
    systemdUserConfigDir(),
    'rex.service.d',
    REX_TAILSCALE_DROPIN_NAME,
  );
  const expectedContent = rexTailscaleDropInContent(rexBin);

  let existingContent: string | undefined;
  try {
    existingContent = fs.readFileSync(dropInPath, 'utf8');
  } catch {
    existingContent = undefined;
  }

  let dropInUpdated = false;
  if (existingContent !== expectedContent) {
    try {
      fs.ensureDirSync(path.dirname(dropInPath));
      fs.writeFileSync(dropInPath, expectedContent, 'utf8');
      dropInUpdated = true;
    } catch {
      console.warn(`⚠️  Could not write Rex systemd drop-in (${dropInPath}).`);
      return;
    }
  }

  const needsReloadResult = spawnSync(
    'systemctl',
    ['--user', 'show', 'rex.service', '-p', 'NeedDaemonReload', '--value'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    },
  );
  const needsReload =
    needsReloadResult.status === 0 && needsReloadResult.stdout.trim() === 'yes';

  if (dropInUpdated || needsReload) {
    const reload = spawnSync('systemctl', ['--user', 'daemon-reload'], {
      stdio: 'inherit',
      timeout: 10000,
    });
    if (reload.error || reload.status !== 0) {
      console.warn(
        '⚠️  Wrote Rex systemd drop-in, but `systemctl --user daemon-reload` failed.',
      );
      return;
    }
  }

  const effective = spawnSync(
    'systemctl',
    ['--user', 'show', 'rex.service', '-p', 'ExecStart', '--value'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    },
  );
  const hasTailscaleFlag =
    effective.status !== 0 || effective.stdout.includes('--tailscale');
  if (!hasTailscaleFlag) {
    console.warn(
      '⚠️  rex.service ExecStart does not include --tailscale (check `systemctl --user cat rex.service` for a conflicting override).',
    );
  }

  const enabled = isUserUnitEnabled('rex.service');
  const active = isUserUnitActive('rex.service');
  if (enabled && active) {
    if (hasTailscaleFlag) {
      console.log(
        dropInUpdated
          ? `✅ Rex server configured for Tailscale at boot (${dropInPath})`
          : '✅ Rex server already configured for Tailscale at boot',
      );
    }
    return;
  }

  // Avoid restarting an active server, which would kill running sessions.
  const enableArgs = active
    ? ['--user', 'enable', 'rex.service']
    : ['--user', 'enable', '--now', 'rex.service'];
  const enableResult = spawnSync('systemctl', enableArgs, {
    stdio: 'inherit',
    timeout: 15000,
  });
  if (enableResult.error || enableResult.status !== 0) {
    console.warn(
      '⚠️  Could not enable rex.service for boot. Run `systemctl --user enable --now rex.service` to try again.',
    );
    return;
  }

  if (hasTailscaleFlag) {
    console.log('✅ Rex server enabled for Tailscale at boot');
  }
}

/** Run `rex server tailscale on` when built-in Tailscale is off. */
async function ensureRexTailscale(rexBin: string): Promise<void> {
  const status = readRexServerStatus(rexBin);
  if (!status) {
    console.warn(
      '⚠️  Could not read Rex server status. Run `rex server status` and `rex server tailscale on` manually.',
    );
    return;
  }

  if (!status.tailscale) {
    console.log(
      'Skipping Rex Tailscale: this server does not support built-in Tailscale.',
    );
    return;
  }

  switch (status.tailscale.state) {
    case 'running': {
      const endpoint = status.tailscale.httpsUrl ?? status.tailscale.dnsName;
      console.log(
        endpoint
          ? `✅ Rex Tailscale already running (${endpoint})`
          : '✅ Rex Tailscale already running',
      );
      return;
    }
    case 'starting':
      console.log(
        '✅ Rex Tailscale is starting (run `rex server status` for progress or a sign-in link)',
      );
      return;
    case 'needs_login':
      if (status.tailscale.authUrl) {
        console.warn(
          `⚠️  Rex Tailscale is enabled and waiting for sign-in: ${status.tailscale.authUrl}`,
        );
      } else {
        console.warn(
          '⚠️  Rex Tailscale is enabled and waiting for sign-in. Run `rex server status` or `rex server tailscale login` for the sign-in link.',
        );
      }
      return;
    case 'needs_machine_approval':
      console.warn(
        '⚠️  Rex Tailscale is enabled and waiting for machine approval in your tailnet admin console.',
      );
      return;
    case 'disabled':
      break;
    default:
      console.log(
        `Skipping Rex Tailscale: state is "${status.tailscale.state}".`,
      );
      return;
  }

  console.log('Enabling Rex Tailscale...');
  let result: CommandResult = { code: -1, signal: null };
  try {
    result = await runProcess(rexBin, [
      'server',
      'tailscale',
      'on',
      '--autostart=false',
    ]);
  } catch {
    result = { code: -1, signal: null };
  }

  if (isInterrupted(result)) {
    process.exit(130);
  }

  if (result.code !== 0) {
    console.warn(
      '⚠️  Could not enable Rex Tailscale. Run `rex server tailscale on` to try again.',
    );
    return;
  }

  console.log(
    '✅ Rex Tailscale enabled (for a new node, run `rex server status` or `rex server tailscale login` for the sign-in link)',
  );
}

/**
 * Install and configure Rex on Linux.
 *
 * Installs the Rex package when missing, enables the systemd user server with
 * `rex server install` when needed, configures `rex.service` to start at boot
 * with `--tailscale`, and turns on built-in Tailscale with
 * `rex server tailscale on` if the running server still has it disabled.
 * Failures warn without stopping the rest of the bootstrap.
 */
export default async function installRex(): Promise<void> {
  if (os.platform() !== 'linux') {
    console.log('Skipping Rex: only installed on Linux.');
    return;
  }

  const rexBin = await ensureRexInstalled();
  if (!rexBin) {
    return;
  }

  if (!(await ensureRexServerInstalled(rexBin))) {
    return;
  }

  ensureRexTailscaleService(rexBin);

  await ensureRexTailscale(rexBin);
}
