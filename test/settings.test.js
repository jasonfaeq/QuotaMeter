import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_SETTINGS,
	THEMES,
	THEME_IDS,
	cycleSetting,
	isCardHidden,
	loadSettings,
	normalizeSettings,
	parseSettingValue,
	resetSettings,
	saveSettings,
	setAccountHidden,
	setAccountPlan,
	setProviderHidden,
} from "../lib/settings.js";
import { createAppState, completeScan, handleSettingsAction, renderFrame } from "../lib/tui/app.js";
import { renderShell, renderStaticOverview, visibleCards } from "../lib/tui/shell.js";
import { parseArgs, runCli } from "../lib/cli.js";
import { cellWidth, stripAnsi } from "../lib/tui/width.js";

const SNAPSHOT = {
	schemaVersion: 1,
	generatedAt: "2026-12-11T08:30:00Z",
	providers: [
		{
			id: "codex",
			name: "Codex",
			accounts: [{
				label: "personal",
				email: "alice@example.org",
				plan: "Plus",
				status: "ok",
				windows: [
					{ id: "session", label: "Session", percentRemaining: 100, resetsAt: "2026-12-11T13:30:00Z" },
					{ id: "weekly", label: "Weekly", percentRemaining: 27, resetsAt: "2026-12-11T08:40:00Z" },
				],
			}],
		},
		{
			id: "claude",
			name: "Claude",
			accounts: [{
				label: "main",
				email: "alice@example.org",
				plan: null,
				status: "error",
				error: "Rate limited; retry in 2900 seconds",
				windows: [],
			}],
		},
		{
			id: "antigravity",
			name: "Antigravity",
			accounts: [
				{
					label: "alt",
					email: "bob@example.org",
					plan: null,
					status: "ok",
					windows: [
						{ id: "gemini-5h", label: "Session", percentRemaining: 96, resetsAt: "2026-12-11T12:00:00Z" },
						{ id: "gemini-weekly", label: "Weekly", percentRemaining: 93, resetsAt: "2026-12-16T15:00:00Z" },
					],
				},
				{
					label: "gemini",
					email: "alice@example.org",
					plan: null,
					status: "ok",
					windows: [
						{ id: "gemini-5h", label: "Session", percentRemaining: 100, resetsAt: "2026-12-11T13:30:00Z" },
						{ id: "gemini-weekly", label: "Weekly", percentRemaining: 1, resetsAt: "2026-12-13T12:30:00Z" },
					],
				},
			],
		},
	],
};

const NOW = Date.parse("2026-12-11T08:30:05Z");

describe("settings persistence and normalization", () => {
	test("saves, loads, and resets atomically in an isolated home", () => {
		const home = mkdtempSync(join(tmpdir(), "qm-settings-"));
		try {
			expect(loadSettings({ home })).toEqual(normalizeSettings(DEFAULT_SETTINGS));
			const updated = saveSettings({
				theme: "tokyo-night",
				barStyle: "block",
				percentMode: "remaining",
				hiddenAccounts: ["Claude:Main", "claude:main"],
				hiddenProviders: ["CLAUDE"],
				interval: 60,
			}, { home });
			expect(updated.theme).toBe("tokyo-night");
			expect(updated.hiddenAccounts).toEqual(["claude:main"]);
			expect(updated.hiddenProviders).toEqual(["claude"]);
			expect(loadSettings({ home })).toEqual(updated);
			expect(resetSettings({ home })).toEqual(normalizeSettings(DEFAULT_SETTINGS));
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("cycles settings and parses CLI setting values", () => {
		const next = cycleSetting(DEFAULT_SETTINGS, "theme", 1);
		expect(next.theme).toBe(THEME_IDS[1]);
		expect(cycleSetting(DEFAULT_SETTINGS, "showPlan").showPlan).toBe(false);
		expect(parseSettingValue("theme", "catppuccin")).toEqual({ ok: true, value: "catppuccin" });
		expect(parseSettingValue("showPlan", "off")).toEqual({ ok: true, value: false });
		expect(parseSettingValue("interval", "45s")).toEqual({ ok: true, value: 45 });
		expect(parseSettingValue("interval", "5").ok).toBe(false);
		expect(parseSettingValue("nope", "x").ok).toBe(false);
	});

	test("toggles hidden accounts and providers", () => {
		let s = normalizeSettings(DEFAULT_SETTINGS);
		s = setAccountHidden(s, "claude:main", true);
		expect(isCardHidden(s, { kind: "account", providerId: "claude", account: { label: "main" } })).toBe(true);
		expect(isCardHidden(s, { kind: "account", providerId: "codex", account: { label: "personal" } })).toBe(false);
		s = setAccountHidden(s, "claude:main");
		expect(s.hiddenAccounts).toEqual([]);
		s = setProviderHidden(s, "claude", true);
		expect(isCardHidden(s, { kind: "account", providerId: "claude", account: { label: "anything" } })).toBe(true);
	});
});

describe("TUI settings modal, themes, and one-shot overview", () => {
	test("hiding accounts filters visibleCards and shows hidden count in footer", () => {
		const settings = setAccountHidden(DEFAULT_SETTINGS, "claude:main", true);
		const cards = visibleCards(SNAPSHOT, null, { settings });
		expect(cards.map(c => c.key)).toEqual(["codex:personal", "antigravity:alt", "antigravity:gemini"]);
		const lines = renderStaticOverview(SNAPSHOT, { cols: 140, now: NOW, color: false, settings });
		const text = lines.join("\n");
		expect(text).not.toContain("Claude main");
		expect(text).toContain("3 accounts");
		expect(text).toContain("1 hidden");
		expect(text).toContain("SNAPSHOT");
		for (const line of lines) expect(cellWidth(line)).toBe(140);
	});

	test("renderStaticOverview supports color parity, themes, remaining mode, and bar styles", () => {
		for (const theme of THEME_IDS) {
			const settings = normalizeSettings({ ...DEFAULT_SETTINGS, theme, barStyle: "block", percentMode: "remaining" });
			const plain = renderStaticOverview(SNAPSHOT, { cols: 120, now: NOW, color: false, settings });
			const colored = renderStaticOverview(SNAPSHOT, { cols: 120, now: NOW, color: true, settings });
			expect(colored.map(stripAnsi)).toEqual(plain);
			expect(plain.join("\n")).toContain("27%");
			expect(THEMES[theme].name.length).toBeGreaterThan(0);
		}
	});

	test("interactive settings modal toggles accounts and cycles preferences with persistence", () => {
		const saved = [];
		const state = createAppState({ providers: SNAPSHOT.providers, settings: DEFAULT_SETTINGS, openSettings: true });
		completeScan(state, SNAPSHOT, NOW);
		expect(state.overview).toBe(true);
		expect(state.showSettings).toBe(true);

		const modalFrame = renderFrame(state, { cols: 120, rows: 30 }, { now: NOW, color: false });
		expect(modalFrame.join("\n")).toContain("Settings");
		expect(modalFrame.join("\n")).toContain("Accounts");
		expect(modalFrame.join("\n")).toContain("Preferences");

		// Move down to claude:main (index 1) and toggle it hidden.
		handleSettingsAction(state, "down", { onSave: s => saved.push(s), now: NOW });
		handleSettingsAction(state, "toggle", { onSave: s => saved.push(s), now: NOW });
		expect(state.settings.hiddenAccounts).toEqual(["claude:main"]);
		expect(saved.at(-1).hiddenAccounts).toEqual(["claude:main"]);

		// Switch to Preferences tab and cycle theme.
		handleSettingsAction(state, "nextTab", { onSave: s => saved.push(s), now: NOW });
		expect(state.settingsTab).toBe("prefs");
		handleSettingsAction(state, "right", { onSave: s => saved.push(s), now: NOW });
		expect(state.settings.theme).toBe("tokyo-night");

		// Escape closes modal.
		handleSettingsAction(state, "escape", { onSave: s => saved.push(s), now: NOW });
		expect(state.showSettings).toBe(false);
	});

	test("settings modal stays strictly bounded at tiny terminal sizes", () => {
		const view = {
			snapshot: SNAPSHOT, providerFilter: null, selected: null, showEmail: false, showHelp: false,
			showSettings: true, settingsTab: "prefs", settingsCursor: 0, loading: false, error: null,
			lastUpdatedAt: "2026-12-11T08:30:00Z", nextRefreshAt: NOW + 30_000, interval: 30, overview: true,
		};
		for (const cols of [1, 10, 24, 40, 80, 120]) {
			for (const rows of [1, 2, 5, 10, 24]) {
				const lines = renderShell(view, { cols, rows }, { now: NOW, color: false }).lines;
				expect(lines).toHaveLength(rows);
				for (const line of lines) expect(cellWidth(line)).toBe(cols);
			}
		}
	});
});

describe("CLI settings, hide/show, and theme commands", () => {
	test("parses new CLI commands and flags", () => {
		expect(parseArgs(["settings"])).toMatchObject({ command: "settings", args: [] });
		expect(parseArgs(["config", "set", "theme", "nord"])).toMatchObject({ command: "settings", args: ["set", "theme", "nord"] });
		expect(parseArgs(["hide", "claude:main"])).toMatchObject({ command: "hide", args: ["claude:main"] });
		expect(parseArgs(["show", "all"])).toMatchObject({ command: "show", args: ["all"] });
		expect(parseArgs(["theme", "catppuccin"])).toMatchObject({ command: "theme", args: ["catppuccin"] });
		expect(parseArgs(["--all", "--theme=nord", "--style=classic", "--remaining"]).options).toMatchObject({
			all: true, theme: "nord", style: "classic", remaining: true,
		});
	});

	test("executes hide, show, theme, and settings set against injected store", async () => {
		let current = normalizeSettings(DEFAULT_SETTINGS);
		const run = async argv => {
			let out = "";
			await runCli(argv, {
				output: { columns: 100, isTTY: false, write(v) { out += v; } },
				errorOutput: { write() {} },
				loadSettings: () => current,
				saveSettings: next => { current = normalizeSettings(next); return current; },
				providers: SNAPSHOT.providers.map(({ id, name }) => ({ id, name })),
				loadSnapshot: async () => SNAPSHOT,
			});
			return out;
		};

		await run(["hide", "claude:main"]);
		expect(current.hiddenAccounts).toEqual(["claude:main"]);
		const hiddenOut = await run([]);
		expect(hiddenOut).not.toContain("Claude main");
		const allOut = await run(["--all"]);
		expect(allOut).toContain("Claude main");

		await run(["show", "claude:main"]);
		expect(current.hiddenAccounts).toEqual([]);

		await run(["theme", "rose-pine"]);
		expect(current.theme).toBe("rose-pine");

		await run(["settings", "set", "barStyle", "pill"]);
		expect(current.barStyle).toBe("pill");

		await run(["settings", "set", "cardTitle", "plan"]);
		expect(current.cardTitle).toBe("plan");

		await run(["plan", "antigravity:alt", "Ultra", "20x"]);
		expect(current.planOverrides["antigravity:alt"]).toBe("Ultra 20x");

		const planTitleOut = await run([]);
		expect(planTitleOut).toContain("Antigravity Ultra 20x");
		expect(planTitleOut).not.toContain("Antigravity alt");
		expect(planTitleOut).toContain("Codex Plus");
		expect(planTitleOut).not.toContain("PLUS");

		await run(["plan", "antigravity:alt", "clear"]);
		expect(current.planOverrides["antigravity:alt"]).toBeUndefined();
	});

	test("setAccountPlan sets and clears normalized overrides", () => {
		const updated = setAccountPlan(DEFAULT_SETTINGS, "Codex:Personal", "Pro 10x");
		expect(updated.planOverrides).toEqual({ "codex:personal": "Pro 10x" });
		const cleared = setAccountPlan(updated, "codex:personal", null);
		expect(cleared.planOverrides).toEqual({});
	});
});
