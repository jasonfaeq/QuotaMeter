/**
 * Watch shell and cell canvas: exact frame geometry at every size, colour
 * parity, email masking, selection, and the help overlay.
 */

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Canvas } from "../../lib/tui/canvas.js";
import {
	SIDEBAR_MIN_COLS, duration, fleetStats, quotaState, renderShell, selectedIndex, summaryPercents, visibleCards,
} from "../../lib/tui/shell.js";
import {
	createAppState, completeScan, cycleTab, moveSelection, navigate, renderFrame, selectTab,
} from "../../lib/tui/app.js";
import { cellWidth, stripAnsi } from "../../lib/tui/width.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASIC = JSON.parse(readFileSync(join(HERE, "fixtures", "snapshot-basic.json"), "utf8"));
const NOW = Date.parse("2026-09-17T19:00:00Z");

function view(overrides = {}) {
	return {
		snapshot: BASIC, providerFilter: null, selected: null, showEmail: false, showHelp: false,
		loading: false, error: null, lastUpdatedAt: "2026-09-17T19:00:00Z", nextRefreshAt: NOW + 42_000,
		interval: 60, ...overrides,
	};
}

describe("Canvas", () => {
	test("rows are exactly cols cells, with or without colour", () => {
		const canvas = new Canvas(10, 2, { bg: "#000000" });
		canvas.fill(0, 0, 10, 1, { bg: "#112233" });
		canvas.text(1, 0, "hello", { fg: "#ffffff", bold: true });
		canvas.text(0, 1, "日本語テキスト");
		const plain = canvas.toLines(false);
		expect(plain).toEqual([" hello    ", "日本語テ… "]);
		const colored = canvas.toLines(true);
		expect(colored.map(stripAnsi)).toEqual(plain);
		expect(colored[0]).toContain("\x1b[0;1;38;2;255;255;255;48;2;17;34;51m");
	});

	test("text inherits the painted background and clips with an ellipsis", () => {
		const canvas = new Canvas(8, 1);
		canvas.fill(0, 0, 8, 1, { bg: "#010203" });
		expect(canvas.text(2, 0, "abcdefgh", { fg: "#ffffff" })).toBe(8);
		expect(canvas.toLines(false)).toEqual(["  abcde…"]);
		expect(canvas.cells[0][3].style.bg).toBe("#010203");
	});

	test("overwriting half of a wide glyph blanks the other half", () => {
		const canvas = new Canvas(4, 1);
		canvas.text(0, 0, "日");
		canvas.text(1, 0, "x");
		expect(canvas.toLines(false)).toEqual([" x  "]);
		const filled = new Canvas(4, 1);
		filled.text(0, 0, "日本");
		filled.fill(1, 0, 2, 1, {});
		expect(filled.toLines(false)).toEqual(["    "]);
	});

	test("sanitizes control and escape sequences in text", () => {
		const canvas = new Canvas(12, 1);
		canvas.text(0, 0, "a\x1b[2Jb\x07c");
		expect(canvas.toLines(false)[0]).toBe("abc         ");
	});
});

describe("renderShell", () => {
	test("every frame is exactly rows × cols at many sizes, coloured or not", () => {
		for (const cols of [1, 10, 24, 40, 71, 72, 80, 120, 200]) {
			for (const rows of [1, 2, 3, 5, 8, 24, 50]) {
				for (const extra of [{}, { showHelp: true }, { showUpNext: true }, { loading: true }, { error: "Quota unavailable" },
					{ overview: true }, { overview: true, selected: "codex:personal" }, { overview: true, showHelp: true }]) {
					const plain = renderShell(view(extra), { cols, rows }, { now: NOW, color: false }).lines;
					const colored = renderShell(view(extra), { cols, rows }, { now: NOW, color: true }).lines;
					expect(plain).toHaveLength(rows);
					for (const line of plain) expect(cellWidth(line)).toBe(cols);
					// Bar tracks are "━" in colour and "─" in plain mode; nothing else differs.
					const bars = line => line.replace(/─/g, "━");
					expect(colored.map(stripAnsi).map(bars)).toEqual(plain.map(bars));
				}
			}
		}
	});

	test("wide terminals show sidebar and detail; narrow ones show only the list", () => {
		const wide = renderShell(view(), { cols: 120, rows: 30 }, { now: NOW, color: false }).lines.join("\n");
		expect(wide).toContain("ACCOUNTS");
		expect(wide).toContain("personal");
		expect(wide).toContain("日本語ラベル");
		const narrow = renderShell(view(), { cols: SIDEBAR_MIN_COLS - 1, rows: 30 }, { now: NOW, color: false }).lines.slice(1, -1).join("\n");
		expect(narrow).toContain("ACCOUNTS");
		expect(narrow).not.toContain("LIMITS");
		expect(narrow).not.toContain("│");
		expect(narrow).toMatch(/● work {10,}93%/);
	});

	test("each provider is a block with an accent bar and closing padding row", () => {
		const lines = renderShell(view(), { cols: 50, rows: 24 }, { now: NOW, color: false }).lines;
		const start = lines.findIndex(line => line.includes("CODEX"));
		expect(lines.slice(start, start + 5).map(line => line.slice(0, 3))).toEqual([" ▎ ", " ▎ ", " ▎ ", " ▎ ", "   "]);
		expect(lines[start + 3].trim()).toBe("▎");
	});

	test("narrow provider views stack the list above the selected account's detail", () => {
		const size = { cols: SIDEBAR_MIN_COLS - 1, rows: 30 };
		const lines = renderShell(view({ providerFilter: "claude" }), size, { now: NOW, color: false }).lines;
		const text = lines.join("\n");
		expect(text).toContain("LIMITS");
		expect(lines.findIndex(line => line.includes("● main"))).toBeLessThan(lines.findIndex(line => line.includes("LIMITS")));
		expect(text).not.toContain("‹");
		const short = renderShell(view({ providerFilter: "claude" }), { ...size, rows: 12 }, { now: NOW, color: false }).lines.join("\n");
		expect(short).not.toContain("LIMITS");
		const all = renderShell(view(), size, { now: NOW, color: false }).lines.join("\n");
		expect(all).not.toContain("LIMITS");
	});

	test("top bar starts with the gauge wordmark", () => {
		const [top] = renderShell(view(), { cols: 80, rows: 10 }, { now: NOW, color: false }).lines;
		expect(top.startsWith(" ▂▄▆█ quotameter │")).toBe(true);
	});

	test("emails are masked unless revealed", () => {
		const selected = "codex:work";
		const masked = renderShell(view({ selected }), { cols: 120, rows: 30 }, { now: NOW, color: false }).lines.join("\n");
		expect(masked).toContain("s***@example.org");
		expect(masked).not.toContain("shuv@example.org");
		const shown = renderShell(view({ selected, showEmail: true }), { cols: 120, rows: 30 }, { now: NOW, color: false }).lines.join("\n");
		expect(shown).toContain("shuv@example.org");
	});

	test("the detail pane shows the selected account's windows, countdowns, and extras", () => {
		const lines = renderShell(view({ selected: "claude:main 👩‍💻" }), { cols: 120, rows: 40 }, { now: NOW, color: false }).lines.join("\n");
		expect(lines).toContain("Session");
		expect(lines).toContain("36%");
		expect(lines).toContain("LIMITS");
		expect(lines).toContain("Resets in 3h 15m");
		expect(lines).toContain("MAX 20X");
		expect(lines).toContain("DETAILS");
		expect(lines).toMatch(/ org {10,}acme /);
		expect(lines).not.toContain("UP NEXT");
	});

	test("upcoming resets appear only when toggled on, soonest first", () => {
		const lines = renderShell(view({ selected: "codex:work", showUpNext: true }), { cols: 120, rows: 40 }, { now: NOW, color: false }).lines;
		const start = lines.findIndex(line => line.includes("UP NEXT"));
		expect(start).toBeGreaterThan(0);
		const rows = lines.slice(start + 2).filter(line => /\d+%/.test(line.slice(40)));
		expect(rows[0]).toContain("2h 30m");
		expect(rows[0]).toMatch(/ 12% *$/);
		expect(rows.find(line => line.includes("▸"))).toContain("work");
	});

	test("percents and bars count up with usage in the detail pane and the overview", () => {
		const snapshot = { schemaVersion: 1, providers: [{ id: "codex", name: "Codex", accounts: [{ label: "work", status: "ok", windows: [
			{ id: "session", label: "Session", percentRemaining: 100, resetsAt: null },
			{ id: "weekly", label: "Weekly", percentRemaining: 25, resetsAt: null },
		] }] }] };
		for (const overview of [false, true]) {
			const lines = renderShell(view({ snapshot, overview }), { cols: 120, rows: 30 }, { now: NOW, color: false }).lines;
			const barAfter = pattern => {
				const at = lines.findIndex(line => pattern.test(line));
				expect(at).toBeGreaterThan(-1);
				return lines[at + 1].match(/[━╸─]{10,}/)?.[0] ?? "";
			};
			// Untouched quota is an empty track; a quarter left fills three quarters.
			const session = barAfter(/Session .* 0%/);
			expect(session.length).toBeGreaterThan(10);
			expect(session).not.toContain("━");
			const weekly = barAfter(/Weekly .* 75%/);
			expect(weekly.indexOf("─") / weekly.length).toBeCloseTo(0.75, 1);
		}
	});

	test("error accounts show their message in the detail pane", () => {
		const lines = renderShell(view({ selected: "codex:personal" }), { cols: 120, rows: 30 }, { now: NOW, color: false }).lines.join("\n");
		expect(lines).toContain("✕  HTTP 401 unauthorized");
		expect(lines).toContain("Sign in again with  qm codex reauth personal");
	});

	test("empty providers suggest the enrollment command", () => {
		const snapshot = { schemaVersion: 1, providers: [{ id: "antigravity", name: "Antigravity", accounts: [] }] };
		const lines = renderShell(view({ snapshot }), { cols: 100, rows: 20 }, { now: NOW, color: false }).lines.join("\n");
		expect(lines).toContain("Add one with  qm antigravity add");
	});

	test("status bar summarizes accounts, low quota, and errors", () => {
		const lines = renderShell(view(), { cols: 160, rows: 30 }, { now: NOW, color: false }).lines;
		const status = lines.at(-1);
		expect(status).toContain("LIVE");
		expect(status).toContain("next 42s");
		expect(status).toContain("5 accounts");
		expect(status).toContain("2 low");
		expect(status).toContain("2 errors");
		expect(status).toContain("every 1m");
		expect(status).toContain("? help");
	});

	test("help renders as an overlay", () => {
		const lines = renderShell(view({ showHelp: true }), { cols: 100, rows: 30 }, { now: NOW, color: false }).lines.join("\n");
		expect(lines).toContain("Keys");
		expect(lines).toContain("filter by provider");
	});

	test("provider filter narrows the visible accounts and marks the active tab", () => {
		const cards = visibleCards(BASIC, "claude");
		expect(cards.map(card => card.key)).toEqual(["claude:main 👩‍💻"]);
		const lines = renderShell(view({ providerFilter: "claude" }), { cols: 100, rows: 30 }, { now: NOW, color: false }).lines.join("\n");
		expect(lines).not.toContain("personal");
	});
});

describe("summaries", () => {
	test("Claude shows total weekly plus model-specific weekly limits", () => {
		const card = { providerId: "claude", kind: "account", account: { windows: [
			{ id: "session", label: "Session", percentRemaining: 83 },
			{ id: "weekly", label: "Weekly", percentRemaining: 55 },
			{ id: "fable-weekly", label: "Fable weekly", percentRemaining: 29 },
		] } };
		expect(summaryPercents(card)).toEqual([{ label: "", percent: 55 }, { label: "fable", percent: 29 }]);
		const lines = renderShell(view({ snapshot: { schemaVersion: 1, providers: [{ id: "claude", name: "Claude",
			accounts: [{ label: "work", status: "ok", windows: card.account.windows }] }] } }),
		{ cols: 50, rows: 12 }, { now: NOW, color: false }).lines.join("\n");
		expect(lines).toMatch(/● work {5,}fable 71% {3}45%/);
	});

	test("other providers show their lowest window", () => {
		const card = { providerId: "codex", kind: "account", account: { windows: [
			{ id: "5h", label: "5h", percentRemaining: 80 }, { id: "weekly", label: "Weekly", percentRemaining: 23 },
		] } };
		expect(summaryPercents(card)).toEqual([{ label: "", percent: 23 }]);
	});

	test("durations read naturally", () => {
		expect(duration(42)).toBe("42s");
		expect(duration(180)).toBe("3m");
		expect(duration(178)).toBe("2m 58s");
	});
});

describe("selection", () => {
	test("selectedIndex falls back to the same provider, then the first card", () => {
		const cards = visibleCards(BASIC, null);
		expect(selectedIndex(cards, "claude:main 👩‍💻")).toBe(2);
		expect(selectedIndex(cards, "antigravity:gone")).toBe(3);
		expect(selectedIndex(cards, "nope")).toBe(0);
		expect(selectedIndex([], "x")).toBe(-1);
	});

	test("moveSelection clamps to the visible accounts", () => {
		const state = createAppState({ providers: BASIC.providers });
		completeScan(state, BASIC, NOW);
		renderFrame(state, { cols: 100, rows: 30 }, { now: NOW });
		expect(state.selected).toBe("codex:personal");
		moveSelection(state, 1);
		expect(state.selected).toBe("codex:work");
		moveSelection(state, 99);
		expect(state.selected).toBe("example:");
		moveSelection(state, -99);
		expect(state.selected).toBe("codex:personal");
	});
});

describe("overview tab", () => {
	test("shows every account with all of its windows, ignoring the provider filter", () => {
		const lines = renderShell(view({ overview: true, providerFilter: "claude" }), { cols: 160, rows: 50 }, { now: NOW, color: false }).lines;
		const text = lines.join("\n");
		expect(lines[0]).toContain(" Overview ");
		for (const label of ["work", "personal", "main 👩‍💻", "日本語ラベル"]) expect(text).toContain(label);
		for (const window of ["Session", "Sonnet", "5h", "Weekly"]) expect(text).toContain(window);
		expect(text).toContain("╭");
		expect(text).toContain("✕ HTTP 401 unauthorized");
		expect(text).toContain("→ qm codex reauth personal");
		expect(text).not.toContain("shuv@example.org");
		expect(text).toContain("s***@example.org");
	});

	test("summary tiles count healthy, low, and errored accounts", () => {
		const text = renderShell(view({ overview: true }), { cols: 160, rows: 50 }, { now: NOW, color: false }).lines.join("\n");
		expect(text).toContain("ACCOUNTS");
		expect(text).toContain("RUNNING LOW");
		expect(text).toContain("NEXT RESET");
		expect(text).toMatch(/NEXT RESET[^]*2h 30m +Antigravity/);
		expect(text).toMatch(/╭─ ● Codex work ─+ PLUS ─╮/);
	});

	test("used-up accounts count as out of quota, not running low", () => {
		const windows = (session, weekly) => [
			{ id: "session", label: "Session", percentRemaining: session, resetsAt: "2026-09-17T21:00:00Z" },
			{ id: "weekly", label: "Weekly", percentRemaining: weekly, resetsAt: "2026-09-18T15:15:00Z" },
		];
		const snapshot = { schemaVersion: 1, providers: [{ id: "claude", name: "Claude", accounts: [
			{ label: "main", status: "ok", windows: windows(100, 0) },
			{ label: "secondary", status: "ok", windows: windows(85, 72) },
			{ label: "spare", status: "ok", windows: windows(90, 12) },
		] }] };
		const cards = visibleCards(snapshot, null);
		expect(cards.map(quotaState)).toEqual(["out", "healthy", "low"]);
		const stats = fleetStats(cards, NOW);
		expect([stats.healthy.length, stats.low.length, stats.out.length]).toEqual([1, 1, 1]);
		const lines = renderShell(view({ snapshot, overview: true }), { cols: 200, rows: 40 }, { now: NOW, color: false }).lines;
		const text = lines.join("\n");
		expect(text).toMatch(/OUT OF QUOTA[^]*1 +↻ 20h 15m · Claude main/);
		expect(text).toMatch(/RUNNING LOW[^]*1 +Claude spare/);
		expect(text).toMatch(/● Claude main ─+ ✕ OUT ─╮/);
		expect(lines.at(-1)).toContain("1 out");
		expect(lines.at(-1)).toContain("1 low");
	});

	test("an account is out exactly when a window reads 100% used", () => {
		const text = remaining => renderShell(view({ overview: true, snapshot: { schemaVersion: 1, providers: [{ id: "codex", name: "Codex",
			accounts: [{ label: "work", status: "ok", windows: [{ id: "weekly", label: "Weekly", percentRemaining: remaining }] }] }] } }),
		{ cols: 100, rows: 30 }, { now: NOW, color: false }).lines.join("\n");
		expect(text(0.5)).toContain("100%");
		expect(text(0.5)).toContain("✕ OUT");
		expect(text(0.6)).toContain(" 99%");
		expect(text(0.6)).not.toContain("✕ OUT");
	});

	test("wide terminals lay cards out in columns; short ones scroll to the selection", () => {
		const wide = renderShell(view({ overview: true }), { cols: 160, rows: 50 }, { now: NOW, color: false });
		expect(wide.columns).toBeGreaterThan(1);
		const narrow = renderShell(view({ overview: true }), { cols: 40, rows: 50 }, { now: NOW, color: false });
		expect(narrow.columns).toBe(1);
		const first = renderShell(view({ overview: true, selected: "codex:personal" }), { cols: 40, rows: 14 }, { now: NOW, color: false }).lines.join("\n");
		expect(first).toContain("personal");
		expect(first).not.toContain("▲");
		expect(first).toMatch(/▼ \d+ more/);
		const last = renderShell(view({ overview: true, selected: "example:" }), { cols: 40, rows: 14 }, { now: NOW, color: false }).lines.join("\n");
		expect(last).toContain("Example");
		expect(last).toMatch(/▲ \d+ more/);
		expect(last).not.toContain("▼");
	});

	test("tab keys switch to and from the overview, keeping the selection", () => {
		const state = createAppState({ providers: BASIC.providers });
		completeScan(state, BASIC, NOW);
		selectTab(state, "claude");
		cycleTab(state, 1);
		expect(state.providerFilter).toBe("antigravity");
		cycleTab(state, 1);
		expect(state.overview).toBe(true);
		renderFrame(state, { cols: 160, rows: 50 }, { now: NOW });
		state.selected = "codex:work";
		navigate(state, "right", 1);
		expect(state.selected).not.toBe("codex:work");
		navigate(state, "left", 1);
		expect(state.selected).toBe("codex:work");
		navigate(state, "open", 1);
		expect(state.overview).toBe(false);
		expect(state.providerFilter).toBe(null);
		expect(state.selected).toBe("codex:work");
		cycleTab(state, -1);
		expect(state.overview).toBe(true);
	});
});
