# QuotaMeter

**Your AI quotas, in one terminal.**

Track session and weekly limits across multiple **Codex**, **Claude**, and
**Antigravity** accounts, with live meters and reset countdowns.

![QuotaMeter terminal overview](docs/screenshots/terminal-overview.png)

## Get running

Requires **Node.js 18+** and Git. Install from this repository:

```sh
git clone https://github.com/jasonfaeq/QuotaMeter.git
cd QuotaMeter
npm install -g .
```

Sign in to the providers you use, then open the live view:

```sh
qm codex add personal
qm claude add main
qm watch
```

Add more accounts with different labels, such as `qm codex add work`.
Switch accounts on the provider's sign-in page before adding another login.

For Antigravity, set `ANTIGRAVITY_CLIENT_ID` and `ANTIGRAVITY_CLIENT_SECRET`
in `~/.quotameter.env`, then run `qm antigravity add gemini`.
See [OAuth setup](docs/oauth.md) for details.

## Everyday use

```sh
qm                         # overview card dashboard once
qm watch                   # live view; refreshes every 30 seconds
qm watch --settings        # open live view straight into Settings
qm codex personal          # one account
qm hide claude:main        # hide an account (or `qm hide claude`)
qm show claude:main        # unhide an account (or `qm show all`)
qm settings                # view/change saved preferences
qm theme                   # preview or switch truecolor themes
qm --compact               # plain, compact output
qm --json                  # machine-readable output
qm accounts                # list saved accounts
qm claude reauth main      # sign in again
qm claude remove main      # remove a saved login locally
```

In watch mode: **`s` / `,`** settings (hide accounts, themes, layout) · **`t`** cycle theme ·
**`x`** hide selected account · **`H`** peek hidden · **`o`** overview · **Tab** switch view ·
**↑ ↓** select · **`u`** upcoming resets · **`r`** refresh · **`?`** help · **`q`** quit.

![QuotaMeter account details and upcoming resets](docs/screenshots/terminal-detail.png)

*Screenshots use example accounts and quota values.*

## Logins and safety

- **Provider sign-in:** OAuth opens the provider's login page; QuotaMeter does
  not ask for your password.
- **Local credentials:** tokens are saved in unencrypted account files in your
  home folder. Keep these files private; never commit or share them.
- **Separate logins:** QuotaMeter refreshes only accounts it enrolled. Other
  tools' credential stores stay read-only, and their active account is not changed.
- **Masked emails:** addresses are hidden by default; `--show-email` reveals them
  locally. Quota output excludes tokens and credential paths.

Unofficial project; provider login and quota availability may change.
[More commands and settings](docs/usage.md) · [OAuth details](docs/oauth.md)

MIT · [JasonFaeq](https://github.com/jasonfaeq)
