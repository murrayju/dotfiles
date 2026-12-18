# Justin’s dotfiles

![Screenshot of my shell prompt](https://i.imgur.com/EkEtphC.png)

## Installation

**Warning:** If you want to give these dotfiles a try, you should first fork this repository, review the code, and remove things you don’t want or need. Don’t blindly use my settings unless you know what that entails. Use at your own risk!

### Using Git and the modern bootstrap system

You can clone the repository wherever you want (I like to keep it in `~/.dotfiles`). The modern bootstrapper is TypeScript run by [Bun](https://bun.sh); `./bs` fetches a pinned Bun with [bun-strap](https://github.com/murrayju/bun-strap), so nothing has to be installed globally. It then installs dependencies, creates symlinks, and backs up existing files.

#### macOS/Linux

```bash
git clone https://github.com/murrayju/dotfiles.git ~/.dotfiles && cd ~/.dotfiles && ./bs
```

To update, just run the bootstrap script again

```bash
cd ~/.dotfiles && ./bs
```

The new bootstrap system will:

- Download a pinned Bun into `download/bun/` using bun-strap (no global Node.js, Bun, or package manager needed)
- Create symlinks from the repository to your home directory
- Back up any existing files that differ from the repository versions
- Install Oh My Zsh, Powerlevel10k theme, and Tmux Plugin Manager
- Install [Homebrew](https://brew.sh/) and the formulae in `Brewfile` (macOS and Linux)
- Install [mise](https://mise.jdx.dev/) and the tools in `dotfiles/.config/mise/config.toml`
- Install or upgrade the [gh-stack](https://github.com/github/gh-stack) GitHub CLI extension (`./bs gh-stack`)
- Create this machine's SSH signing key and add it to GitHub (`./bs ssh-signing`, see [Commit signing](#commit-signing))
- Sync your GitHub SSH authentication keys into `~/.ssh/authorized_keys` (`./bs ssh-authorized-keys`, see [SSH authorized keys](#ssh-authorized-keys))
- Optionally install Rex on Linux, set up its systemd server, and enable built-in Tailscale when `DOTFILES_ENABLE_REX=1` is set (or run `./bs rex` directly)
- Install [pi](https://pi.dev/) if it is not already installed, then update pi and its packages
- Clone [murrayju/skills](https://github.com/murrayju/skills) into `~/.agents/skills` and fast-forward it to latest `main`
- Clone [pi-herdr-subagents](https://github.com/murrayju/pi-herdr-subagents) into Pi's global extensions and fast-forward it to latest `main`
- Install the [Concentrate CLI](https://github.com/concentrateai-hq/cli) (`cn`) if it is not already installed
- Ask for the Concentrate AI API key when `cn` has none saved (answer `n` to skip)
- Apply the tracked [pi](https://pi.dev/) preferences (default model, thinking level, enabled models, hardware cursor, and packages)
- Install the pi packages `pi/settings.json` declares, such as [pi-advisor-flow](https://www.npmjs.com/package/pi-advisor-flow) (`./bs pi-extensions`)
- Install the Pi catalog pruner and refresh the Concentrate model list
- Add the `claude-mythos-5-2` model through its own Anthropic provider, with the key from `$MYTHOS_API_KEY`
- Apply the tracked pi MCP servers (`chrome-devtools`, `circleci`, `figma`, `datadog`, `linear`, `logfire`, `sentry`, `tigerlabs`, `pg-aiguide`, and `duckduckgo`)
- Set up the modern Neovim configuration

On Linux the bootstrap does **not** install distro packages. Do that once, separately (it needs sudo):

```bash
cd ~/.dotfiles && ./bs apt
```

The pi installer is normally interactive; the bootstrap runs it without a controlling terminal, which makes it take its default action and install noninteractively. Re-run it on its own with `./bs pi`, which also runs `pi update` and `pi update --extensions`, so an existing install is brought up to date on every bootstrap. The shell config puts `~/.pi/agent/bin` on `$PATH`, so a freshly installed pi is usable after `reload`.

The Concentrate CLI is installed the same way (noninteractively) with `./bs concentrate`. It needs Node.js 22.13+, which mise provides, and puts its `cn` launcher in `~/.local/bin`, which the shell config already puts on `$PATH`.

The API key is the one thing the dotfiles cannot carry, so the bootstrap asks for it. `./bs concentrate-key` runs `cn key` when cn has no saved key: cn prompts with hidden input, checks the key against the API, and writes it to its own config directory with mode 600. The repository and the bootstrap process never hold the key. Answer `n` at the question to skip, or set `CONCENTRATE_API_KEY` in `~/.extra` and cn uses that key instead. When stdin is not a terminal the step skips itself, so a non-interactive bootstrap never waits for an answer.

Each bootstrap also installs `bin/pi-concentrate-prune` and `bin/pi-model-catalog.mjs` to `~/bin` and runs `cn refresh`. Refresh writes the full catalog, and the pruner keeps the newest model of each chosen line. It also moves the default model to the newest release of its line, updating pi's settings, cn's default Pi model, and cn's restore record so the next refresh keeps it. Run that step on its own with `./bs concentrate-prune`.

### pi preferences

`pi/settings.json` holds the pi preferences the bootstrap manages: `defaultProvider`, `defaultModel`, `defaultThinkingLevel`, `enabledModels`, `showHardwareCursor`, and `packages` (which includes [pi-advisor-flow](https://www.npmjs.com/package/pi-advisor-flow)). Each `enabledModels` entry is a pattern on the model line, such as `concentrate/gpt-*-@(astra|sol)`, not on a release version, so a newly released version of a line enters the scoped list without an edit. The patterns name `concentrate` only, because the pruner keeps one release of each line there; the built-in providers keep every release in pi's model store, where one pattern would also match the older ones. `defaultModel` is a `*`/`?` pattern on the model id, such as `deepseek-*-flash*`, and the bootstrap resolves it to the newest matching Concentrate model. The pruner then moves the default forward when a newer release of its line appears.

That file is merged into `~/.pi/agent/settings.json` rather than symlinked, because pi also keeps its own state there: `lastChangelogVersion`, `extensionChangelogVersions`, the theme, and anything you change inside pi. Only the listed keys are written, so the other keys survive. A listed key changed inside pi is put back on the next bootstrap. `enabledModels` replaces the current list, and `packages` is a union so other installed packages stay; removing an entry from `pi/settings.json` does not uninstall the package. Run the step on its own with `./bs pi-settings`.

`cn` owns the same two default-model keys and refuses to refresh a tool whose settings differ from what it wrote. So the step also sets cn's default Pi model (`cn model pi <id>`) and records the value in cn's restore record, which keeps `cn refresh` working after a bootstrap.

Once the settings are in place, the bootstrap runs `pi update --extensions`, which is pi's own reconcile pass. It installs a declared package that is missing from `~/.pi/agent/npm` and updates the ones that are already there, so adding a source to `packages` is enough to have it installed on the next bootstrap. It reconciles pi's whole package list, so a package installed by hand is updated too. It runs at the end of the bootstrap, after the Concentrate steps that write pi's settings and model catalog, because pi only installs what its settings file declares at the time it looks. A pinned source such as `npm:foo@1.2.3` is not part of that pass; pi installs it on its next start. Run the step on its own with `./bs pi-extensions`, then start pi (or run `/reload` inside it) to load a newly installed extension.

### pi MCP servers

`pi/mcp.json` holds the pi MCP servers the bootstrap manages. That file is merged into `~/.pi/agent/mcp.json` rather than symlinked, because each machine also keeps local servers there. Only the tracked servers are written, and a tracked server replaces the entry with the same name as a whole; servers added with `pi mcp add` stay as they are. Removing a server from `pi/mcp.json` does not remove it from `~/.pi/agent/mcp.json`. Run the step on its own with `./bs pi-mcp`.

Some entries need files or tools that the dotfiles do not carry. The `figma` entry reads its client secret with `jq` from `$HOME/.config/mcp/figma-oauth-client.json`. The `circleci` entry reads `CIRCLECI_TOKEN` from the environment. `npx` and `uvx` come from Node.js and uv in mise.

### Pi subagents in Herdr

[pi-herdr-subagents](https://github.com/murrayju/pi-herdr-subagents) runs Pi workers in named Herdr tabs and shows their output and usage in the parent session. Bootstrap clones it into `~/.pi/agent/extensions/herdr-subagents` (or under `$PI_CODING_AGENT_DIR`) and only pulls fast-forward updates on `main`. Use `./bs pi-herdr-subagents` to run just this step, then start Pi inside Herdr or run `/reload`.

If you installed the prototype with symlinks, move that directory outside Pi's `extensions` directory before running this target. Bootstrap leaves unrelated directories alone. Do not also install the repo with `pi install`, or Pi can load two copies of the extension. See the [extension README](https://github.com/murrayju/pi-herdr-subagents#readme) for usage.

### Git-free install

To install these dotfiles without Git:

```bash
cd; curl -#L https://github.com/murrayju/dotfiles/tarball/main | tar -xzv --strip-components 1 --exclude={README.md,macos.sh,LICENSE-MIT.txt} && ./bs
```

To update later on, just run that command again.

### Specify the `$PATH`

If `~/.path` exists, it will be sourced along with the other files, before any feature testing (such as [detecting which version of `ls` is being used](https://github.com/murrayju/dotfiles/blob/aff769fd75225d8f2e481185a71d5e05b76002dc/.aliases#L21-L26)) takes place.

Here’s an example `~/.path` file that adds `/usr/local/bin` to the `$PATH`:

```bash
export PATH="/usr/local/bin:$PATH"
```

### Add custom commands without creating a new fork

If `~/.extra` exists, it will be sourced along with the other files. You can use this to add a few custom commands without the need to fork this entire repository, or to add commands you don’t want to commit to a public repository.

My `~/.extra` looks something like this:

```bash
# Git credentials
# Not in the repository, to prevent people from accidentally committing under my name
GIT_AUTHOR_NAME="Justin Murray"
GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
git config --file ~/.gitconfig.local user.name "$GIT_AUTHOR_NAME"
GIT_AUTHOR_EMAIL="murrayju@addpcs.com"
GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
git config --file ~/.gitconfig.local user.email "$GIT_AUTHOR_EMAIL"
```

You could also use `~/.extra` to override settings, functions and aliases from my dotfiles repository. It’s probably better to [fork this repository](https://github.com/murrayju/dotfiles/fork) instead, though.

### Machine-specific git settings

`~/.gitconfig` is a symlink into this repository, so `git config --global` changes the tracked file. Put machine-specific git settings (for example, a work email) in `~/.gitconfig.local` instead. `~/.gitconfig` includes it last, so its values override:

```bash
git config --file ~/.gitconfig.local user.email "me@work.example"
```

### Sensible macOS defaults

When setting up a new Mac, you may want to set some sensible macOS defaults:

```bash
./macos.sh
```

### Packages: Homebrew, apt, and mise

The bootstrap uses three package managers:

- **Homebrew** (`Brewfile`): system tools, libraries, fonts, and apps. The file is a Ruby DSL with `if OS.mac?` / `if OS.linux?` blocks, so `brew bundle --file Brewfile` is valid on either platform. macOS gets the GNU userland and casks; Linux gets only what Homebrew is genuinely best at (fonts), because anything with system integration has to come from the distro.
- **apt** (`packages/apt.txt`, `./bs apt`): Debian/Ubuntu packages (gnupg, openssh-client, bash-completion, bubblewrap, …). Linux-only and opt-in, because it needs sudo.
- **mise** (`dotfiles/.config/mise/config.toml`): language runtimes and developer CLIs (Node, Go, Neovim, ripgrep, starship, and more). Projects can pin their own versions with a `mise.toml` or `.tool-versions` file.
- **gh-stack** (`targets/gh-stack.ts`, `./bs gh-stack`): installs or upgrades the official `github/gh-stack` extension for `gh` after mise installs `gh`. Skips with a warning if `gh` is missing, offline, or another extension owns `gh stack`.
- **Rex** (`targets/rex.ts`, `./bs rex`): Linux-only and opt-in (skipped during `./bs` unless `DOTFILES_ENABLE_REX=1` is set, or run directly with `./bs rex`). Installs Rex with `curl -fsSL https://pkgs.superlogical.com/rex/install.sh | sh` when missing (adding the system package repository so normal system updates keep it current), runs `rex server install` when its systemd user unit is not already enabled and active, configures a `rex.service.d/10-tailscale.conf` systemd user drop-in and enables `rex.service` so built-in Tailscale starts automatically at boot (without restarting a running server), and runs `rex server tailscale on` if the running server still has Tailscale disabled. Skips binary installation when Rex is already installed so later bootstrap runs do not ask for `sudo`.
- **pi** (`targets/pi.ts`, `./bs pi`): installed with <https://pi.dev/install.sh> when it is missing, then updated with `pi update` and `pi update --extensions`. Not a package manager, but it is the one tool that installs itself outside of them, so the step updates it in place. An update that fails only warns, because the rest of the bootstrap still has work to do.
- **Concentrate CLI** (`targets/concentrate.ts`, `./bs concentrate`): installed with its [install script](https://github.com/concentrateai-hq/cli) when `cn` is missing. Like pi, it installs itself outside the package managers and only needs Node.js 22.13+ (from mise).
- **Concentrate API key** (`targets/concentrate-key.ts`, `./bs concentrate-key`): asks for the key with `cn key` when cn has none saved, so the secret stays in cn's own config directory. Skipped when a key is saved, when `CONCENTRATE_API_KEY` is set, or when stdin is not a terminal.
- **Pi catalog pruner** (`bin/pi-concentrate-prune`, `bin/pi-model-catalog.mjs`, `targets/concentrate-prune.ts`, `./bs concentrate-prune`): copied to `~/bin` on every bootstrap, then `cn refresh` runs and the pruner keeps the newest model of each chosen line and moves the default model to the newest release of its line.
- **pi preferences** (`pi/settings.json`, `targets/pi-settings.ts`, `./bs pi-settings`): merged into `~/.pi/agent/settings.json` on every bootstrap. Only the managed keys are written, so pi's changelog stamps and any setting changed inside pi stay as they are. The managed `defaultModel` pattern is resolved to the newest matching Concentrate model.
- **pi extensions** (`targets/pi-extensions.ts`, `./bs pi-extensions`): runs `pi update --extensions` after the preferences are merged, so a package listed in `pi/settings.json` is installed during the bootstrap instead of on the next pi start. It reconciles pi's whole package list, hand-installed packages included. Pinned sources are left to pi itself. A missing pi, an offline machine, or a failing npm only warns, and pi retries on its next start.
- **Anthropic Mythos model** (`targets/pi-mythos.ts`, `./bs pi-mythos`): adds `claude-mythos-5-2` to `~/.pi/agent/models.json` as its own `anthropic-mythos` provider. The provider uses the Anthropic API and the `$MYTHOS_API_KEY` key. A separate provider keeps the key away from the built-in `anthropic` models. Set the key in the environment, for example in the untracked `~/.extra`. The step runs after the Concentrate refresh because that refresh rewrites the catalog.
- **pi MCP servers** (`pi/mcp.json`, `targets/pi-mcp.ts`, `./bs pi-mcp`): merged into `~/.pi/agent/mcp.json` on every bootstrap. Only the tracked servers are written, so local servers and anything changed for a local server stay as they are. The tracked set leaves out the Tiger CLI server, which needs the Tiger CLI on the machine.
- **agent skills** (`targets/skills.ts`, `./bs skills`): clones <https://github.com/murrayju/skills> into `~/.agents/skills`, the directory pi discovers skills in, and fast-forwards it to latest `main` on every bootstrap. Updating is best-effort: an offline machine, local commits, a diverged history, or a branch other than `main` only warns, so the rest of the bootstrap still runs. Skills that other tools install in that directory are left alone, so a directory those tools create before the first bootstrap is not replaced; the step warns about it instead.

Separately from those, the bootstrap's own tooling (`build-strap`, `fs-extra`, `typescript`, `prettier`) is installed by **bun** into `node_modules` from `package.json` and `bun.lock`. Bun itself is not a prerequisite: `./bun` is a [bun-strap](https://github.com/murrayju/bun-strap) copy that downloads the pinned version into `download/bun/`. The shell config adds a `bun` function that prefers a project-local `./bun` and otherwise falls back to the globally installed one.

Path order matters. On macOS, Homebrew is prepended to `$PATH` so its modern GNU tools win. On Linux it is **appended**, because Homebrew's `bin` directory also contains duplicates of `gpg`, `ssh`, `python3`, `curl`, `sed`, `grep`, `dbus-*` and friends — and those must keep resolving to the distro's copies so they talk to the system's agents and services (most notably Ubuntu's systemd-managed `gpg-agent`, which breaks commit signing when a different `gpg` version talks to it). Tools you do want from Homebrew on Linux should be symlinked into `~/.local/bin`, which is ahead of everything. mise activates last, so mise tools beat both.

For the same reason, the bootstrap appends the Linux Homebrew prefixes to its own process `$PATH` before it runs the installer (`putLinuxBrewOnProcessPath` in `targets/bootstrap.ts`). The installer only prints its "`/home/linuxbrew/.linuxbrew/bin` is not in your PATH" warning — and points at the `Next steps` snippet — when the prefix is missing from `$PATH` at install time, and following that snippet on Linux is exactly what breaks the ordering above. Seeding it also means `build-strap` finds `brew` by itself afterwards instead of appending `eval "$(brew shellenv)"` to the (symlinked) `.zshrc`.

### Commit signing

git signs every commit and tag with an SSH key (`gpg.format = ssh` in `dotfiles/.gitconfig`). Each machine has its own key at `~/.ssh/id_ed25519`, so the tracked config is the same everywhere and a lost machine costs only its own key.

The bootstrap step (`./bs ssh-signing`) does the setup on each machine:

- It creates `~/.ssh/id_ed25519` without a passphrase when the key is missing. git then signs without a prompt, also in commands that pi runs. A key that already exists is kept, and the step warns when it has a passphrase.
- It removes a GnuPG key ID from `user.signingkey` in `~/.gitconfig.local`, because that file loads last and would hide the SSH key.
- It adds the public key to GitHub as a **signing** key, named after the host, so GitHub shows the commits as Verified. The check reads the public list of signing keys, so it needs no extra scope. The upload needs the `admin:ssh_signing_key` scope: in a terminal the step runs `gh auth refresh` once to get it, and otherwise it tells you the command. When gh is not logged in or the machine is offline, the step only warns. Run `./bs ssh-signing` again later.
- It writes `~/.ssh/allowed_signers` from your public GitHub signing keys plus this machine's key, so `git log --show-signature` and `git verify-commit` can check signatures locally (`gpg.ssh.allowedSignersFile`). git shows the signer as your GitHub login. The file changes only when the bootstrap runs, so run `./bs ssh-signing` after you add a key on another machine.

A key without a passphrase is only as safe as the file: anyone who can read `~/.ssh/id_ed25519` can sign as you. To remove a machine, delete its key under GitHub **Settings → SSH and GPG keys**. Keep your old GPG key there too, so commits signed before the change stay Verified. The bootstrap still installs `gnupg`, so git can check those older signatures locally.

### SSH authorized keys

The bootstrap step (`./bs ssh-authorized-keys`) pulls the public SSH **authentication** keys of the logged-in `gh` account (`users/<login>/keys`) into a managed block inside `~/.ssh/authorized_keys`:

- Lines outside the `# BEGIN dotfiles github-authorized-keys` / `# END dotfiles github-authorized-keys` markers stay untouched, so local, cloud, or device keys are preserved.
- Pre-existing plain (option-free) lines that match a GitHub key are moved into the managed block (with a backup saved in `~/.dotfiles_backup/`), so deleting that key on GitHub removes it here on the next run. Lines with OpenSSH key options (such as `command="..."` or `from="..."`) stay outside and are not duplicated inside the managed block.
- Every key returned by GitHub is validated before writing, and `~/.ssh/authorized_keys` is replaced atomically with mode `600` (symlinks are left alone). If `gh` is offline or unauthenticated, or if GitHub returns zero keys, the step warns and leaves the file unchanged (to revoke all GitHub keys, remove the managed block by hand).

Note the trust model and scope:

- Every machine that runs the bootstrap will accept any authentication key on your GitHub account as of the last bootstrap run. A compromised GitHub account can therefore add login keys on the next run.
- Like `allowed_signers`, the file only updates when the bootstrap or `./bs ssh-authorized-keys` runs, so re-run it after adding or revoking a key on GitHub.
- `./bs ssh-signing` uploads this machine's key as a **signing** key only. It does not appear in other machines' `authorized_keys` unless you also add it to GitHub as an **authentication** key.

### Migrating an existing Linux install

Because the Linux branch of the `Brewfile` no longer installs anything that duplicates distro tools, previously installed formulae stay behind as dead weight (they no longer shadow anything, since Homebrew is appended to `$PATH`):

```bash
# Check for dependents first; only remove what nothing else needs.
brew uses --installed gnupg openssh screen php grep findutils coreutils gnu-sed
brew uninstall gnupg openssh screen php grep findutils coreutils gnu-sed
```

Finally, make sure `brew shellenv` is **not** left in `~/.extra`, `~/.profile`, or `~/.bashrc`. On Linux that re-prepends Homebrew and undoes the ordering above — which is exactly what makes `gpg` and `ssh` talk to the wrong agents.

### Platform-specific shell configuration

Shell config is layered. Each shared file is followed by a per-OS companion that `$OSTYPE`-detects at source time:

| Shared | macOS | Linux |
| --- | --- | --- |
| `.exports` | `.exports_darwin` | `.exports_linux` |
| `.aliases` | `.aliases_darwin` | `.aliases_linux` |
| `.functions` | `.functions_darwin` | `.functions_linux` |

So an alias that only works on macOS (Finder, `defaults`, `pbcopy`, Spotlight) belongs in `.aliases_darwin`, and one that only works on Linux (bwrap, `ip`, `loginctl`) belongs in `.aliases_linux` / `.functions_linux`. `.extra` is sourced last and always wins. New OS-specific files are picked up automatically by the bootstrap symlinks; no bootstrap change is needed.

## Feedback

Suggestions/improvements
[welcome](https://github.com/murrayju/dotfiles/issues)!

## Original Author

| [![twitter/mathias](http://gravatar.com/avatar/24e08a9ea84deb17ae121074d0f17125?s=70)](http://twitter.com/mathias "Follow @mathias on Twitter") |
| ----------------------------------------------------------------------------------------------------------------------------------------------- |
| [Mathias Bynens](https://mathiasbynens.be/)                                                                                                     |

## Thanks to…

- @ptb and [his _macOS Setup_ repository](https://github.com/ptb/mac-setup)
- [Ben Alman](http://benalman.com/) and his [dotfiles repository](https://github.com/cowboy/dotfiles)
- [Cătălin Mariș](https://github.com/alrra) and his [dotfiles repository](https://github.com/alrra/dotfiles)
- [Gianni Chiappetta](https://butt.zone/) for sharing his [amazing collection of dotfiles](https://github.com/gf3/dotfiles)
- [Jan Moesen](http://jan.moesen.nu/) and his [ancient `.bash_profile`](https://gist.github.com/1156154) + [shiny _tilde_ repository](https://github.com/janmoesen/tilde)
- [Lauri ‘Lri’ Ranta](http://lri.me/) for sharing [loads of hidden preferences](http://osxnotes.net/defaults.html)
- [Matijs Brinkhuis](https://matijs.brinkhu.is/) and his [dotfiles repository](https://github.com/matijs/dotfiles)
- [Nicolas Gallagher](http://nicolasgallagher.com/) and his [dotfiles repository](https://github.com/necolas/dotfiles)
- [Sindre Sorhus](https://sindresorhus.com/)
- [Tom Ryder](https://sanctum.geek.nz/) and his [dotfiles repository](https://sanctum.geek.nz/cgit/dotfiles.git/about)
- [Kevin Suttle](http://kevinsuttle.com/) and his [dotfiles repository](https://github.com/kevinSuttle/dotfiles) and [macOS-Defaults project](https://github.com/kevinSuttle/macOS-Defaults), which aims to provide better documentation for [`~/.macos`](https://mths.be/macos)
- [Haralan Dobrev](https://hkdobrev.com/)
- Anyone who [contributed a patch](https://github.com/mathiasbynens/dotfiles/contributors) or [made a helpful suggestion](https://github.com/mathiasbynens/dotfiles/issues)
