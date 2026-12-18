# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository Overview

This is a personal dotfiles repository based on Mathias Bynens' dotfiles, providing comprehensive development environment configurations for macOS and Linux. The repository uses a modular approach with separate files for different aspects of shell configuration, an OS overlay for each shared file, and includes a modern Neovim setup with LSP support.

## Key Commands

### Installation and Setup
```bash
# Fresh installation (clones and runs modern bootstrap)
git clone https://github.com/murrayju/dotfiles.git ~/.dotfiles && cd ~/.dotfiles && ./bs

# Update existing installation (also installs the Brewfile and mise tools)
cd ~/.dotfiles && ./bs

# Linux only: install the distro packages the dotfiles rely on (needs sudo)
cd ~/.dotfiles && ./bs apt

# Create this machine's SSH signing key and add it to GitHub (the bootstrap does this too)
cd ~/.dotfiles && ./bs ssh-signing

# Sync GitHub SSH authentication keys into ~/.ssh/authorized_keys (the bootstrap does this too)
cd ~/.dotfiles && ./bs ssh-authorized-keys

# Linux only: install Rex, install the server, and enable Tailscale if needed (opt-in; set DOTFILES_ENABLE_REX=1 to include in ./bs)
cd ~/.dotfiles && ./bs rex

# Install or upgrade the GitHub CLI `gh stack` extension (the bootstrap does this too)
cd ~/.dotfiles && ./bs gh-stack

# Install or re-check pi (the bootstrap does this too)
cd ~/.dotfiles && ./bs pi

# Install or update the pi packages that pi/settings.json declares (the bootstrap does this too)
cd ~/.dotfiles && ./bs pi-extensions

# Install or update the Pi Herdr subagents extension (the bootstrap does this too)
cd ~/.dotfiles && ./bs pi-herdr-subagents

# Install or re-check the Concentrate CLI (`cn`; the bootstrap does this too)
cd ~/.dotfiles && ./bs concentrate

# Ask for the Concentrate AI API key when cn has none saved (the bootstrap does this too)
cd ~/.dotfiles && ./bs concentrate-key

# Connect pi to Concentrate with `cn configure pi` when cn has a saved key (the bootstrap does this too)
cd ~/.dotfiles && ./bs concentrate-configure

# Install the Pi catalog pruner and refresh the model list (the bootstrap does this too)
cd ~/.dotfiles && ./bs concentrate-prune

# Apply the tracked pi preferences (the bootstrap does this too)
cd ~/.dotfiles && ./bs pi-settings

# Apply the tracked pi-advisor-flow settings (the bootstrap does this too)
cd ~/.dotfiles && ./bs pi-advisor

# Add the Anthropic Mythos model with its own key (the bootstrap does this too)
cd ~/.dotfiles && ./bs pi-mythos

# Apply the tracked pi MCP servers (the bootstrap does this too)
cd ~/.dotfiles && ./bs pi-mcp

# Configure macOS system preferences (requires admin privileges)
./macos.sh
```

### Development
```bash
# Reload shell configuration
reload

# Update all package managers
update

# List all aliases
alias
```

## Architecture and Structure

### Core Configuration System
- **Main shell files**: `.bash_profile`, `.zshrc` handle shell initialization
- **Modular components**: `.aliases`, `.functions`, `.exports` provide specific functionality
- **OS overlays**: `.aliases_darwin`/`.aliases_linux`, `.functions_darwin`/`.functions_linux`, `.exports_darwin`/`.exports_linux` are sourced right after their shared counterpart, based on `$OSTYPE`. Anything platform-specific (Finder/`defaults`/`pbcopy` on macOS, `ip`/`loginctl`/bwrap on Linux) goes in the overlay, never in the shared file.
- **Local customization**: `~/.extra` and `~/.path` for machine-specific settings (not tracked)
- **Cross-platform**: `win/` directory contains Windows-specific configurations

### Key Configuration Files
- `.vimrc` - Comprehensive Vim setup with vim-plug plugin manager
- `.tmux.conf` - Tmux configuration with TPM (Tmux Plugin Manager)
- `.gitconfig` - Git configuration with useful aliases and settings
- `.inputrc` - Readline configuration for better command line editing

### Installation System
- `targets/bootstrap.ts` - Installation script, TypeScript run directly by Bun
- `targets/apt.ts` - `./bs apt`; installs `packages/apt.txt` via apt-get (Linux only, opt-in, needs sudo)
- `targets/gh-stack.ts` - `./bs gh-stack`; installs or upgrades the official `github/gh-stack` GitHub CLI extension after mise installs `gh`. Runs non-interactively with mise shims on `PATH`, leaves conflicting `gh stack` extensions alone, and warns on failure without stopping the bootstrap.
- `targets/rex.ts` - `./bs rex`; Linux-only opt-in step (skipped by `./bs` unless `DOTFILES_ENABLE_REX=1`, `true`, or `yes` is set; always runs when invoked directly as `./bs rex`) that installs Rex via `curl -fsSL https://pkgs.superlogical.com/rex/install.sh | sh` when missing, runs `rex server install` when neither `rex.socket` nor `rex.service` is enabled and active in systemd's user manager, writes a `rex.service.d/10-tailscale.conf` systemd user drop-in that adds `--tailscale` to `ExecStart` and enables `rex.service` so built-in Tailscale starts automatically at boot (without restarting an already-running server), and runs `rex server tailscale on --autostart=false` when `rex server status --autostart=false --json` still reports Tailscale is `disabled`. Checks `rex version` from `os.tmpdir()` to avoid mistaking Perl's `(R)?ex` for Superlogical's Rex, and skips binary installation when already installed so later bootstrap runs do not invoke `sudo`. Keeps the controlling terminal attached so `sudo` can prompt when needed, aborts on Ctrl+C, and warns on other failures without stopping the bootstrap.
- `targets/pi.ts` - `./bs pi`; installs pi from https://pi.dev/install.sh when missing, then runs `pi update` and `pi update --extensions` so an existing install is not left stale. Both run `detached` (no controlling terminal), because the installer is interactive and node/npm come from the mise shims. Updating is best-effort: an offline machine, a package manager that owns pi, or a failing npm only warns, so the rest of the bootstrap still runs.
- `targets/skills.ts` - `./bs skills`; clones https://github.com/murrayju/skills into `~/.agents/skills`, the Agent Skills directory pi discovers, when it is missing, and otherwise fast-forwards it with `git pull --ff-only origin main`. Updating is best-effort: an offline machine, local commits, a diverged history, a branch other than `main`, or a directory that is not that clone only warns, so the rest of the bootstrap still runs. Git runs with `GIT_TERMINAL_PROMPT=0` and `ssh -o BatchMode=yes` (unless `GIT_SSH_COMMAND` or `core.sshCommand` is set), so a missing key cannot make the bootstrap wait on a prompt. Other tools install skills in the same directory (the repository's `.gitignore` hides them from the clone) and this step leaves them alone, so a directory those tools create before the first bootstrap is warned about, not replaced. The bootstrap does this after installing pi.
- `targets/pi-herdr-subagents.ts` - `./bs pi-herdr-subagents`; clones https://github.com/murrayju/pi-herdr-subagents into `~/.pi/agent/extensions/herdr-subagents`, or under `PI_CODING_AGENT_DIR` if set. It shares `targets/git-checkout.ts` with the skills target: clone or fast-forward `main`, warn on failure, and leave unrelated directories alone. Pi discovers the clone automatically, so do not add a second copy through Pi's package settings.
- `targets/concentrate.ts` - `./bs concentrate`; installs the Concentrate CLI (`cn`) from https://github.com/concentrateai-hq/cli when missing. Uses the same non-interactive `detached` install as pi, and only needs Node.js 22.13+ (from the mise shims).
- `targets/concentrate-prune.ts` - `./bs concentrate-prune`; copies `bin/pi-concentrate-prune` and its shared `bin/pi-model-catalog.mjs` module to `~/bin`, runs `cn refresh`, then prunes the Pi catalog to the newest model of each chosen line. It also moves the default model to the newest release of its line, updating `~/.pi/agent/settings.json`, cn's default Pi model in cn's config, and cn's restore record so the next `cn refresh` keeps it. The bootstrap does this after installing pi and `cn`.
- `targets/concentrate-key.ts` - `./bs concentrate-key`; asks for the Concentrate AI API key with `cn key` when cn has none saved. `cn key` hides the input, checks the key against the API, and writes cn's own `credentials.json` with mode 600, so the key never enters this repository or the bootstrap process. The step skips itself when a key is saved, when `CONCENTRATE_API_KEY` is set, or when stdin is not a terminal. The bootstrap does this after installing `cn` and before `pi-settings`.
- `targets/concentrate-configure.ts` - `./bs concentrate-configure`; runs `cn configure pi` to write pi's Concentrate provider into `~/.pi/agent/models.json` and to point pi's defaults at Concentrate. It skips when Pi already has an active cn setup, because `cn refresh` in the prune step updates that setup, and `cn configure pi` refuses a settings file that was edited after the last configure. It also skips when cn has no saved key, because cn needs a stored key for a permanent setup, and when `pi` or `cn` is missing. A skipped run is not a problem: run `cn configure pi` by hand if cn has a stale setup record. The step puts the directory of the pi launcher first on `PATH` for the command, since the bootstrap does not load the shell profile. The bootstrap does this after the key step and before `pi-settings`, because `cn configure pi` writes its own default model and `pi-settings` then applies the managed one.
- `pi/settings.json` - the tracked pi preferences: `defaultProvider`, `defaultModel`, `defaultThinkingLevel`, `enabledModels`, `showHardwareCursor`, and `packages`. Each `enabledModels` entry is a minimatch pattern on the model line (`gpt-*-@(astra|sol)`), not on a release version, so a new release of a line enters the scoped list on its own. These patterns rely on the pruned catalog: the pruner keeps only the newest release of each line, so a pattern matches the current release of its line and not the older ones. `defaultModel` is a `*`/`?` pattern on the model id (`deepseek-*-flash*`), not on a release version, and `pi-settings` resolves it to the newest matching Concentrate model. The pruner also moves the default forward when a newer release of its line appears. Only the concentrate catalog is pruned, so the patterns name `concentrate` alone; the built-in providers keep every release in pi's model store, where one pattern would match several old releases of the same line.
- `targets/pi-settings.ts` - `./bs pi-settings`; merges the keys in `pi/settings.json` into `~/.pi/agent/settings.json` and leaves every other key alone, so pi's `lastChangelogVersion` and `extensionChangelogVersions` survive. A managed key changed inside pi is overwritten on the next bootstrap. `packages` is a union, so removing an entry from `pi/settings.json` does not uninstall it; `enabledModels` replaces the list. It resolves the managed `defaultModel` pattern to the newest matching Concentrate model in `~/.pi/agent/models.json` before writing settings, and leaves the current default alone when there is no catalog yet. It also sets cn's default Pi model (`cn model pi <id>`) and records the value in cn's restore record, because `cn refresh` refuses a Pi settings file whose default model differs from what it wrote. It sets the cn model before it merges the settings, because `cn model pi` reconfigures Pi itself and cn rejects a settings file that already differs from its record. The bootstrap runs it after `concentrate-configure` and before the refresh/prune step.
- `pi/advisor.json` - the tracked pi-advisor-flow settings: the Advisor and fallback models, effort, tool visibility, response collapsing, and usage footer. The extension keeps the same keys in the global `~/.pi/agent/advisor.json` (it ignores project `advisor.json` files). `advisor` and `advisorFallbackModel` are `concentrate/*` patterns on the model id, so a new release of the line becomes the Advisor on the next bootstrap, like pi's `defaultModel`. `advisorFallbackModel` is the fallback only when `MYTHOS_API_KEY` is not set; when it is set, the fallback is `anthropic-mythos/claude-mythos-5-2`.
- `targets/pi-advisor.ts` - `./bs pi-advisor`; sets the fallback to `anthropic-mythos/claude-mythos-5-2` when `MYTHOS_API_KEY` is set and keeps the tracked Concentrate fallback otherwise, resolves the Concentrate patterns to the newest matching models in `~/.pi/agent/models.json` (or under `PI_CODING_AGENT_DIR` if set), then merges the keys in `pi/advisor.json` into that directory's `advisor.json` and leaves every other key alone. A managed key changed inside pi is overwritten on the next bootstrap. A missing catalog leaves the Concentrate keys unchanged; a pattern that matches no model fails the step, like a `defaultModel` pattern that matches no model. The bootstrap runs it after the Concentrate prune, because the prune rewrites the catalog. The fallback choice is made at bootstrap time from `MYTHOS_API_KEY`, so run the step again after adding or removing the key; without the key it also removes an `anthropic-mythos/*` fallback left by an earlier run.
- `targets/pi-extensions.ts` - `./bs pi-extensions`; runs `pi update --extensions`, pi's own reconcile pass, which installs every package that `pi/settings.json` declares and is missing from `~/.pi/agent/npm`, then updates the ones already there. It reconciles pi's whole package list, so a package installed by hand is updated too. It has to run after `pi-settings` merged the managed `packages` list, because pi only installs what its settings file declares, so the bootstrap runs it last, after the Concentrate steps and the Mythos model. A pinned source such as `npm:foo@1.2.3` is not part of that pass; pi installs it on its next start. Best-effort: a missing pi, an offline machine, or a failing npm only warns, and pi retries on its next start, so the rest of the bootstrap still runs.
- `pi/mcp.json` - the tracked pi MCP servers: `chrome-devtools`, `circleci`, `figma`, `datadog`, `linear`, `logfire`, `sentry`, `tigerlabs`, `pg-aiguide`, and `duckduckgo`. It also sets `$schema` to pi's MCP schema URL. The Tiger CLI server (`tiger`) is not tracked because it needs the Tiger CLI installed on the machine. The `figma` entry runs `jq` on `$HOME/.config/mcp/figma-oauth-client.json` for its client secret, and that file is not tracked, so Figma needs it on each machine. `chrome-devtools` and `circleci` need `npx` (Node.js from mise), `duckduckgo` needs `uvx` (uv from mise), and `circleci` needs `CIRCLECI_TOKEN` in the environment.
- `targets/pi-mcp.ts` - `./bs pi-mcp`; merges the `mcpServers` entries in `pi/mcp.json` into `~/.pi/agent/mcp.json` (or under `PI_CODING_AGENT_DIR` if set) and leaves every other key and every unmanaged server alone, so servers added with `pi mcp add` stay. A managed server replaces the entry with the same name as a whole, so a server changed inside pi is overwritten on the next bootstrap. Removing a server from `pi/mcp.json` does not remove it from the user file. The bootstrap runs it after the Mythos model step and before the pi extensions step.
- `targets/pi-mythos.ts` - `./bs pi-mythos`; writes the `anthropic-mythos` provider into `~/.pi/agent/models.json`, or under `PI_CODING_AGENT_DIR` if set. The provider adds only `claude-mythos-5-2`, uses the Anthropic API at `https://api.anthropic.com`, and reads its key from `$MYTHOS_API_KEY`. Pi applies `apiKey` to every model of a provider, so a separate provider ID keeps the key away from the built-in `anthropic` models. The model metadata matches `claude-fable-5-2`. Every other provider stays as it is. The bootstrap runs it after the Concentrate refresh, because that refresh rewrites the catalog.
- `targets/install-script.ts` - shared `runUnattended` helper: runs a shell command `detached` with the mise shims on `PATH`, so installers and tools never prompt and find node/npm from mise.
- `bun` - Pinned [bun-strap](https://github.com/murrayju/bun-strap) launcher; downloads Bun into `download/bun/<version>` on first use, so no global runtime is required. Bump the version inside it deliberately.
- `bs` - Bootstrap entrypoint: `./bun install` then `./bun ./targets/run.ts "$@"` (run from anywhere; it cds to the repo first)
- `package.json` / `bun.lock` - Build tooling dependencies (`build-strap`, `fs-extra`, `typescript`, `prettier`); `bun.lock` is committed
- `Brewfile` - System tools, libraries, and apps via Homebrew, with `if OS.mac?` / `if OS.linux?` blocks. On Linux it intentionally avoids anything that would shadow distro tools or system services.
- `packages/apt.txt` - Debian/Ubuntu packages (gnupg, openssh-client, bash-completion, bubblewrap, …)
- `targets/ssh-signing.ts` - `./bs ssh-signing`; sets up SSH commit signing. `dotfiles/.gitconfig` sets `gpg.format = ssh` and `user.signingkey = ~/.ssh/id_ed25519.pub`, so the tracked config is the same on every machine and each machine has its own key. The step creates `~/.ssh/id_ed25519` without a passphrase when it is missing (a key that exists is kept, with a warning when it has a passphrase), removes a GnuPG key ID from `user.signingkey` in `~/.gitconfig.local`, adds the public key to GitHub as a signing key named after the host, and writes `~/.ssh/allowed_signers` (named in `gpg.ssh.allowedSignersFile`) from the public GitHub signing keys plus this machine's key, with the GitHub login as the principal, so git can check signatures locally. The check reads the public `users/<login>/ssh_signing_keys` list, so it needs no extra scope; the upload needs `admin:ssh_signing_key`, and the step runs `gh auth refresh` for it only when stdin and stdout are a terminal. GitHub failures only warn. The bootstrap runs it after the gh-stack step, because `gh` comes from mise.
- `targets/ssh-authorized-keys.ts` - `./bs ssh-authorized-keys`; syncs the logged-in GitHub account's public SSH authentication keys (`users/<login>/keys`, public endpoint, no extra scope) into a marker-delimited block in `~/.ssh/authorized_keys`. Validates every returned key line against an algorithm/base64 allowlist, writes atomically with mode 600 (skipping symlinks), preserves unmanaged lines, moves option-free duplicates of GitHub keys into the managed block (backing up the previous file to `~/.dotfiles_backup`), and keeps option-restricted local lines untouched outside the block without adding unrestricted duplicates. Warns and leaves the file unchanged on malformed markers, unexpected key lines, an empty GitHub key list, or `gh` failures. Runs right after `ssh-signing` in the bootstrap.
- `dotfiles/.config/mise/config.toml` - Global developer tools via mise (Node, Go, Neovim, ripgrep, and more)
- `macos.sh` - Configures macOS system preferences and Finder settings

### PATH precedence
macOS prepends Homebrew to `$PATH`; Linux **appends** it (see the brew block in `.bash_profile`/`.zshrc`) so `gpg`, `ssh`, `python3`, `curl`, `sed`, `grep` and the dbus/glib tools keep resolving to the distro's copies. mise activates last. Changing this ordering is what caused the gpg-agent/commit-signing breakage on Linux — don't "fix" it back to `brew shellenv`-only.

### Package manager split
- Homebrew: fonts/apps and macOS-only GNU userland
- apt (`./bs apt`): anything with system integration on Linux
- mise: language runtimes and dev CLIs (never duplicate these in the Brewfile)
- bun (via `./bun`): the dotfiles' own build tooling only; never a prerequisite, since bun-strap downloads it

### Plugin Management
- **Neovim**: Uses lazy.nvim for modern plugin management with LSP support
- **Tmux**: Uses TPM (Tmux Plugin Manager)
- **Zsh**: Configured for Oh My Zsh with Powerlevel10k theme

### Modern Development Features
- **Neovim Configuration**: Complete Lua-based setup in `.config/nvim/`
- **LSP Support**: TypeScript, Go, Ruby, and more language servers
- **GitHub Copilot**: AI-powered code completion
- **Claude Code**: Integration with Claude Code for AI assistance
- **Modern Tools**: ripgrep, fd, eza, bat for enhanced command-line experience

### Customization Pattern
The dotfiles support local customization through:
- `~/.extra` - For commands/settings that shouldn't be in the public repository
- `~/.path` - For additional PATH modifications
- These files are sourced if they exist but not tracked in git