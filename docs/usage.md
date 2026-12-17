# CLI reference

## Managed accounts

Every provider supports the same commands:

```sh
qm <provider> add [label]        # enroll a new account via OAuth login
qm <provider> reauth <label>     # replace a credential with a fresh login
qm <provider> rename <old> <new>
qm <provider> remove <label>
qm accounts                      # labels and ownership status (never credentials)
qm sources                       # every physical credential source
```

Rename and remove only affect QuotaMeter's own store:

| Provider | Owned store |
| --- | --- |
| `codex` | `~/.codex-accounts.json` |
| `claude` | `~/.claude-accounts.json` |
| `antigravity` | `~/.antigravity-accounts.json` |

Each label must be a different account. `add` refuses a sign-in that matches an
account you already added, so switch accounts in your browser first.

Writes are atomic and use file mode `0600`. Any `activeLabel` metadata is ignored
and removed on the next write. QuotaMeter lists rows it did not enroll itself (for
example, accounts that another tool wrote into these files) as `imported`. They
stay read-only until you run `reauth` for them.

### Credential ownership

QuotaMeter refreshes only the credentials it enrolled itself, and it saves rotated
tokens only in its own stores. It never selects an active identity or writes
credentials into Codex CLI, Claude Code, OpenCode, pi, or other tool stores.

External stores and environment credentials are optional **read-only** quota
sources. QuotaMeter can query them while their access tokens are still valid, but
it never refreshes these external sessions. When one expires, enroll the account
with `qm <provider> add`. `qm sources` lists every physical source, including
duplicates. Quota views deduplicate accounts by identity and prefer managed labels.

<details>
<summary><strong>Single-account providers</strong></summary>

If you have exactly one account for a provider but some sessions lack matching
identity metadata, set `QUOTAMETER_SINGLE_ACCOUNT_PROVIDERS=claude,antigravity` in
`~/.quotameter.env`, listing only the providers where this is true. Quota views
then select one session per listed provider, preferring a managed session or a
valid access token over expired copies. `qm sources` still lists every source.
Remove a provider from this setting when you add a second account.

</details>

## Provider configuration

QuotaMeter can load optional environment settings from `~/.quotameter.env`.
Variables already set in the process environment take precedence. Keep this file
private.

| Provider | Setup |
| --- | --- |
| **Codex / Claude** | Use the built-in provider login flows. Headless login shows a URL, plus callback or code instructions for that provider. |
| **Antigravity** | Set `ANTIGRAVITY_CLIENT_ID` and `ANTIGRAVITY_CLIENT_SECRET` for the installed-app flow (no client secret ships in the package). The loopback redirect uses port `36742`. QuotaMeter reads OpenCode's `antigravity-accounts.json` from its default location, or from `ANTIGRAVITY_OPENCODE_ACCOUNTS_PATH`. |
| **proxx** | Optional read-only Codex quota source, configured with `PROXX_BASE_URL` and `PROXX_AUTH_TOKEN`. Its accounts are merged into Codex; if the remote fails, local results are kept. |

[The OAuth notes](oauth.md) describe the OAuth endpoints and client
assumptions. A successful login does not guarantee that every subscription can
access every provider service.

The CLI shows session and weekly quotas as the share already used, so
percentages and bars count up towards 100%. Claude accounts also show their Fable
weekly limit. Antigravity uses the general Gemini limits; model-specific buckets
such as "Claude and GPT models" are hidden.

## Settings and customization

Preferences are saved atomically in `~/.quotameter-settings.json` (mode `0600`)
and can be changed interactively inside `qm watch` (press `s` or `,`, or run
`qm watch --settings`) or from the CLI:

```sh
qm settings                      # view all settings and account visibility
qm settings set theme tokyo-night
qm settings set barStyle block
qm settings set cardTitle plan
qm settings reset
qm plan codex:personal "Pro 10x" # set (or clear) a custom subscription label
qm theme                         # preview all 6 truecolor themes
qm theme catppuccin              # switch theme immediately
qm hide claude:main              # hide an account (`qm hide claude` hides provider)
qm show claude:main              # unhide (`qm show all` restores everything)
qm --all                         # temporarily include hidden accounts
qm --theme nord --remaining      # one-off visual overrides
```

Available settings: `theme` (`night-owl`, `tokyo-night`, `catppuccin`, `rose-pine`,
`nord`, `mono`), `barStyle` (`line`, `block`, `pill`, `dots`), `percentMode` (`used`,
`remaining`), `resetStyle` (`relative`, `clock`, `both`), `cardDensity` (`auto`,
`cozy`, `compact`), `sortBy` (`provider`, `usage`, `reset`, `label`), `showSummary`
(`auto`, `always`, `never`), `defaultView` (`overview`, `detail`), `cliStyle`
(`cards`, `classic`, `compact`), `cardTitle` (`label`, `plan`), `emailDisplay` (`masked`, `full`, `hidden`),
`showPlan`, `showTopBar`, `showFooter`, and `interval`.

## Output and privacy

```sh
qm --json                    # redacted snapshot
qm quota work --compact
qm watch --interval 90
qm --show-email              # reveal emails locally
qm --no-color                # NO_COLOR is honored too
```

- Emails are **masked by default**. `--show-email` reveals only the email field in
  local terminal and JSON output.
- ANSI and control characters in remote display text are sanitized.
- Reset times use your computer's time zone. To override it, set
  `QUOTAMETER_TIME_ZONE` (for example `Europe/Berlin`) in `~/.quotameter.env`.
  Machine-readable timestamps are ISO 8601.

<details>
<summary><strong>Snapshot schema</strong></summary>

Completed snapshots use `schemaVersion: 1`, a `generatedAt` timestamp, and an
ordered `providers` array. Accounts contain a label, an optional email and plan,
a `status` (`ok`, `error`, or `loading`), windows, and optional extras. Each window
has `id`, `label`, `percentRemaining`, `resetsAt`, and an optional `detail`. The
terminal shows the used share, 100 minus `percentRemaining`.

Codex banked resets keep the existing `banked-resets` count and `banked-expires`
earliest known ISO expiry in `extras`. Additive `banked-expiry-1`,
`banked-expiry-2`, etc. extras carry every known eligible expiry, sorted earliest
first. Equal dates represent separate resets. Credit IDs, statuses and raw records
are not exposed. This remains schema version 1; older snapshots with only the
count/earliest pair still display correctly.

Snapshots never contain raw provider responses, tokens, or source paths. Only
`qm sources --json` includes source paths, on purpose.

</details>

## Windows Desktop Hub & Dock

On Windows, you can run a frameless native WPF desktop gadget pinned behind your
windows on your portrait monitor:

```sh
npm run dock
# or double-click widget/start-dock.vbs
```

Two layouts are built in (switch via right-click → **Layout**):
- **Portrait AI Hub (default):** Full-width strip with side-by-side quota cards,
  best-headroom / next-reset summary pills, quick AI & terminal launchers, and
  1-click prompt clipboard chips (with **Wrap Clipboard** mode or `Shift+Click`
  to wrap whatever is already on your clipboard). Launchers and prompts live in
  `~/.quotameter-hub.json` (click **Edit** in the header to customize).
- **Compact Dock:** Slim corner card stack with vector size scaling (`100%–190%`).

Polls `quotameter.js --json --all` silently every 60 seconds, follows Windows
Light/Dark mode automatically (`Follow Windows` / `Dark` / `Light`), and honors
`~/.quotameter-settings.json`. Drag to reposition (saved per layout in
`~/.quotameter-dock.json`); right-click for window layer, opacity, interval,
position lock, and **Start with Windows**.

