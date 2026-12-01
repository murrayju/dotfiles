import {
  isToolCallEventType,
  type ExtensionAPI,
  type ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { matchesKey, truncateToWidth } from '@earendil-works/pi-tui';
import {
  isGpgSigningCommand,
  keygripsAreCached,
  signingKeygrips,
  signingKeySelector,
  unlockSigningKey,
} from './signing.ts';

/**
 * Mark every command that starts in pi.
 *
 * The pinentry guard reads this value and refuses to draw a curses prompt on
 * the pi terminal. gpg forwards the value from the caller to pinentry.
 */
process.env.PINENTRY_USER_DATA ??= 'pi';

const CANCELLED: string = 'cancelled';

/**
 * Ask for the passphrase with a hidden input.
 *
 * pi has no masked dialog, so this builds the small component itself. The
 * component keeps the value out of the screen: it draws one bullet per typed
 * character.
 */
function askPassphrase(
  ctx: ExtensionContext,
  title: string,
): Promise<string | undefined> {
  return ctx.ui.custom<string | undefined>(
    (tui, _theme, _keybindings, done) => {
      let value = '';
      return {
        render(width: number): string[] {
          const masked = '•'.repeat(value.length);
          const body = masked.length > 0 ? masked : '(typing is hidden)';
          return [
            truncateToWidth(title, width, ''),
            truncateToWidth(body, width, ''),
            truncateToWidth('enter accepts, escape cancels', width, ''),
          ];
        },
        handleInput(data: string): void {
          if (matchesKey(data, 'enter') || matchesKey(data, 'return')) {
            done(value);
            return;
          }
          if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) {
            done(undefined);
            return;
          }
          if (matchesKey(data, 'backspace')) {
            value = value.slice(0, -1);
            tui.requestRender();
            return;
          }
          for (const character of data) {
            if (character >= ' ' && character !== '\x7f') {
              value += character;
            }
          }
          tui.requestRender();
        },
        invalidate(): void {},
      };
    },
  );
}

interface UnlockAttempt {
  ok: boolean;
  message: string;
}

/**
 * Ask for the passphrase and make gpg-agent cache it.
 *
 * The extension never writes the passphrase anywhere. It goes to one gpg
 * process on stdin, and that process asks the agent to cache it.
 */
async function unlockWithPrompt(
  ctx: ExtensionContext,
  cwd: string,
): Promise<UnlockAttempt> {
  const passphrase = await askPassphrase(
    ctx,
    'gpg passphrase for the signing key',
  );
  if (passphrase === undefined) {
    return { ok: false, message: CANCELLED };
  }
  if (passphrase.length === 0) {
    return { ok: false, message: 'the passphrase was empty' };
  }
  return unlockSigningKey(signingKeySelector(cwd), passphrase, cwd);
}

/** Return true when gpg-agent can sign without a prompt. */
function signingKeyIsCached(cwd: string): boolean {
  return keygripsAreCached(signingKeygrips(signingKeySelector(cwd), cwd), cwd);
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand('gpg-unlock', {
    description:
      'Ask for the gpg passphrase and cache it in gpg-agent, so signed commits do not prompt',
    handler: async (_args, ctx) => {
      const attempt = await unlockWithPrompt(ctx, ctx.cwd);
      if (attempt.ok) {
        ctx.ui.notify('gpg-agent holds the passphrase now.', 'info');
        return;
      }
      if (attempt.message !== CANCELLED) {
        ctx.ui.notify(
          `gpg did not unlock the signing key: ${attempt.message}`,
          'error',
        );
      }
    },
  });

  pi.on('tool_call', async (event, ctx) => {
    if (!isToolCallEventType('bash', event)) {
      return;
    }
    if (!isGpgSigningCommand(event.input.command, ctx.cwd)) {
      return;
    }
    if (signingKeyIsCached(ctx.cwd)) {
      return;
    }
    if (!ctx.hasUI) {
      return {
        block: true,
        reason:
          'the gpg signing key is locked and this run has no dialog for the passphrase. Run /gpg-unlock first.',
      };
    }
    const attempt = await unlockWithPrompt(ctx, ctx.cwd);
    if (attempt.ok) {
      ctx.ui.notify('gpg-agent holds the passphrase now.', 'info');
      return;
    }
    if (attempt.message === CANCELLED) {
      return {
        block: true,
        reason:
          'the gpg signing key is locked, so the command did not run. Run /gpg-unlock when ready.',
      };
    }
    return {
      block: true,
      reason: `gpg did not accept the passphrase: ${attempt.message}`,
    };
  });
}
