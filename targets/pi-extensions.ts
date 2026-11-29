import { runUnattended } from './install-script.ts';
import { findPi } from './pi.ts';

/**
 * Install and update the pi packages that `pi/settings.json` declares.
 *
 * `pi update --extensions` is pi's own reconcile pass: it installs a declared
 * package that is missing from the pi npm directory (`npm:pi-advisor-flow` on
 * a fresh machine) and updates the ones that are already there. It reconciles
 * pi's whole list, so a package installed by hand is updated too; this step
 * does not filter it down to the managed sources. It has to run
 * after `pi-settings` merged the managed `packages` list into pi's settings
 * file, because pi only installs what its own settings file declares. The
 * bootstrap therefore runs this step last, after the Concentrate steps that
 * also write pi's settings and model catalog.
 *
 * One case is left to pi itself: a pinned source such as `npm:foo@1.2.3` is
 * not part of that update pass, so pi installs it on its next start instead.
 *
 * `./bs pi` runs the same pass earlier, to keep an existing install fresh. It
 * cannot install a package this bootstrap declares, because the settings merge
 * has not happened yet.
 *
 * The pass is best-effort: a missing pi, an offline machine, or a failing npm
 * only warns, so the rest of the bootstrap still runs, and pi retries the
 * install on its next start.
 */
export default async function installPiExtensions(): Promise<void> {
  const pi = findPi();
  if (!pi) {
    console.warn(
      '⚠️  Could not find pi, so its extensions were not installed.',
    );
    console.warn('  Run `reload`, then `./bs pi-extensions`.');
    return;
  }

  console.log('Installing or updating the pi packages in pi/settings.json...');
  let status: number | null = null;
  try {
    // The path is quoted because it comes from the home directory name.
    status = await runUnattended(`"${pi}" update --extensions`);
  } catch {
    status = -1;
  }
  if (status !== 0) {
    console.warn(
      '⚠️  `pi update --extensions` failed, so a declared package may be missing. Install it by hand with:',
    );
    console.warn('  pi update --extensions');
    return;
  }
  console.log('✅ pi extensions are installed and up to date');
  console.log(
    '  Start pi, or run `/reload` inside it, to load a newly installed extension.',
  );
}
