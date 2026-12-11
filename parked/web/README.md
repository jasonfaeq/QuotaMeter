# Parked web version

The dashboard, HTTP server, PWA assets, and their tests are kept here for later. They are excluded from the CLI package and its default test run.

From the repository root:

```sh
node parked/web/quotameter-server.js
cd parked/web
bun test
```

This folder uses the shared provider and snapshot modules in the root lib directory.

The dashboard runs at **http://127.0.0.1:4789** by default. Configure it with
`QUOTAMETER_HOST`, `QUOTAMETER_PORT`, and `QUOTAMETER_ALLOWED_HOSTS`.

It uses the same in-process quota loader as the CLI, with public (masked) data, a
short cache, and a single shared request when several arrive at once. The host
allowlist, security headers, and static-file path restrictions are always on.
`/api/health` and `/api/quota` return schema version 1.

The dashboard is one strip of meters: a card per account and a meter per quota
window, each showing what is left and when it resets. It is built for a short, full-width window, such as the bottom
of a portrait monitor, and adapts to other sizes. Once it is installed from Chrome
or Edge, the title bar's "Hide title bar" button lets the dashboard's own header
take its place. Scans run every five minutes while the window is visible; press
`R` to refresh sooner.

Click the **banked** badge on a Codex account to see its banked resets: each known
eligible expiry has a local date/time and countdown, with the earliest known expiry
highlighted.
Missing dates appear as an explicit count of resets with unavailable expiries.
Countdowns update while the page is open. A date that passes after the scan is
removed from the eligible list and flagged for refresh; the count is identified
as the provider's count at the last scan.

Eligibility excludes explicit expired/redeemed (or other non-available) statuses
and any expiry at or before the scan time, even if its status says available.
Legacy credits without a status are accepted unless their expiry has passed;
missing or invalid expiry values remain unknown. The provider's available count
is authoritative. If it exceeds the eligible detail list, the difference has
unknown dates. If it is smaller, the contradictory detail dates are withheld
because QuotaMeter cannot identify which credits are available. Summary-only
responses never create estimated expiry dates. Monitoring does not redeem resets
or change credential refresh/ownership behavior.

