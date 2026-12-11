# droidx

[![npm version](https://img.shields.io/npm/v/droidx.svg)](https://www.npmjs.com/package/droidx)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Got several **Factory Droid** API keys? `droidx` picks the one whose quota is closest to being wasted and launches `droid` with it.

`droidx` stores profile names in `~/.config/droidx/profiles.json` and keeps the actual API keys in your **system keychain** via [`keytar`](https://github.com/atom/node-keytar) (macOS Keychain, or libsecret on Linux). Keys never touch disk or environment variables outside the child `droid` process.

## Quick start

```bash
npm install -g droidx
droidx add personal   # paste a Factory API key (input is hidden)
droidx add work
droidx                # launches droid with the best profile
```

> **Requirements:** macOS or Linux · Node.js ≥ 20 · [Factory Droid CLI](https://docs.factory.ai) (`droid`) on your `PATH`
>
> **Linux:** needs libsecret and a running keyring (e.g. GNOME Keyring). On Debian/Ubuntu: `sudo apt install libsecret-1-0`.

## Usage

### Run Droid (auto-select best profile)

Just run `droidx` — it automatically picks the profile with the most remaining quota:

```bash
droidx
droidx -- droid exec "review this code"
droidx --dry-run   # show which profile would be picked
```

### Run Droid with a specific profile

```bash
droidx run personal
droidx run work -- droid exec "review this code"
```

### Change the default account for plain `droid`

Set up bash/zsh integration once:

```bash
eval "$(droidx shell-init)"
```

Add that line to `~/.zshrc` (zsh) or `~/.bashrc` (bash) for future terminals.
Then select an account:

```bash
droidx use faye
droid                 # uses faye
droidx use ken
droid                 # uses ken, even in a terminal already set up
droidx use             # show the selected default
droidx use --clear     # restore Droid's original authentication
```

Only the profile name is persisted. The shell function reads the current selection
on every launch, and the API key goes only into the child Droid process. Existing
sessions keep their account. `command droid` and apps launching the Droid binary
directly bypass this shell integration. Clearing the default preserves any
`FACTORY_API_KEY` you already exported yourself. Remove an existing `droid` alias
before evaluating the integration, if you have one.

### Add a profile

The API key is entered interactively and never echoed:

```bash
droidx add personal
droidx add work
```

### List profiles

```bash
droidx list        # or: droidx ls
```

### Check quota status

```bash
droidx status
```

### Tune auto-selection

Scoring settings are persisted in `~/.config/droidx/profiles.json`:

```bash
droidx config                         # show current settings
droidx config time-sensitivity 2      # make near-expiry quota more urgent
droidx config weekly-weight 0.8       # weekly/monthly balance
droidx config min-5h 20               # minimum usable 5h quota
```

`time-sensitivity` controls the exponential amplification of the
time-to-reset curve. It defaults to `1` for linear weighting. Higher values
add progressively more weight as the weekly or monthly reset time approaches,
instead of simply multiplying all time points equally.

### Remove a profile

```bash
droidx remove work  # or: droidx rm work
```

## Security

- API keys are stored in the **system keychain**, not on disk.
- Keys are injected only into the child `droid` process via the `FACTORY_API_KEY` environment variable.
- Only the `droid` command is allowed — arbitrary commands cannot be launched.
- Never pass API keys as command-line arguments.

## Development

```bash
git clone https://github.com/xiaosongmaki/droidx.git
cd droidx
npm install
npm run build
npm link          # makes `droidx` available globally
```

Issues and pull requests are welcome. Please run `npm run check` before opening a PR.

## Publishing

Publishing to npm is automated via GitHub Actions. To release a new version:

```bash
npm version patch  # or minor / major
git push --follow-tags
```

Then [create a GitHub Release](https://github.com/xiaosongmaki/droidx/releases/new) from the new tag — the workflow will build and publish to npm automatically.

## License

[MIT](LICENSE) © xiaosongmaki
