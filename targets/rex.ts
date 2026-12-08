import fs from 'fs-extra';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import * as os from 'os';

const HOME_DIR: string = os.homedir();
const REX_INSTALL_URL: string = 'https://pkgs.superlogical.com/rex/install.sh';
const REX_INSTALL_COMMAND: string = `curl -fsSL ${REX_INSTALL_URL} | sh`;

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

/**
 * Run a shell command with the terminal attached.
 *
 * The Rex installer calls `sudo` on standard Linux distributions, so it keeps
 * the controlling terminal instead of using `runUnattended`. On Ctrl+C, the
 * parent waits for the child to exit so `sudo` restores terminal echo.
 */
function runCommand(shellCommand: string): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', ['-o', 'pipefail', '-c', shellCommand], {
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

/**
 * Install Rex on Linux when it is missing.
 *
 * On standard Linux distributions, the installer adds the Rex package
 * repository so normal system updates keep Rex current. Skips when Rex is
 * already installed so later bootstrap runs do not invoke `sudo`. Failures
 * warn without stopping the rest of the bootstrap.
 */
export default async function installRex(): Promise<void> {
  if (os.platform() !== 'linux') {
    console.log('Skipping Rex: only installed on Linux.');
    return;
  }

  const existing = findRex();
  if (existing) {
    console.log(`✅ Rex already installed (${existing})`);
    return;
  }

  console.log('Installing Rex...');
  let result: CommandResult = { code: -1, signal: null };
  try {
    result = await runCommand(REX_INSTALL_COMMAND);
  } catch {
    result = { code: -1, signal: null };
  }

  if (result.signal === 'SIGINT' || result.code === 130) {
    process.exit(130);
  }

  const installed = findRex();
  if (result.code !== 0) {
    if (installed) {
      console.warn(
        `⚠️  Rex is installed (${installed}), but the installer exited with an error. Check the output above.`,
      );
      return;
    }
    console.warn('⚠️  Rex installation failed. Install it manually with:');
    console.warn(`  ${REX_INSTALL_COMMAND}`);
    console.warn(
      `  Or without sudo: curl -fsSL ${REX_INSTALL_URL} | sh -s -- --user`,
    );
    return;
  }

  if (installed) {
    console.log(`✅ Rex installed (${installed})`);
    return;
  }
  console.log('✅ Rex installed, but it is not on the PATH of this shell yet.');
}
