/**
 * Persistent user settings and truecolor themes for QuotaMeter.
 * Stored atomically at `~/.quotameter-settings.json` (mode 0600).
 * Depends on: lib/fs.js
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "./fs.js";

export const SETTINGS_FILENAME = ".quotameter-settings.json";

/**
 * Curated truecolor palettes. Every theme provides the exact token surface
 * used by the TUI shell and styled CLI views.
 */
export const THEMES = Object.freeze({
	"night-owl": Object.freeze({
		id: "night-owl",
		name: "Night Owl",
		bg: "#011627",
		panel: "#01111d",
		chrome: "#0b253a",
		selection: "#1d3b53",
		border: "#1d3b53",
		track: "#143550",
		fg: "#d6deeb",
		muted: "#89a4bb",
		faint: "#5f7e97",
		ink: "#011627",
		good: "#c5e478",
		warn: "#ecc48d",
		bad: "#ef5350",
		badBg: "#2d1b1b",
		info: "#82aaff",
		brand: "#ecc48d",
		accents: Object.freeze({ codex: "#82aaff", claude: "#f78c6c", antigravity: "#7fdbca" }),
	}),
	"tokyo-night": Object.freeze({
		id: "tokyo-night",
		name: "Tokyo Night",
		bg: "#1a1b26",
		panel: "#16161e",
		chrome: "#24283b",
		selection: "#33467c",
		border: "#2f3549",
		track: "#292e42",
		fg: "#c0caf5",
		muted: "#9aa5ce",
		faint: "#565f89",
		ink: "#1a1b26",
		good: "#9ece6a",
		warn: "#e0af68",
		bad: "#f7768e",
		badBg: "#311b27",
		info: "#7aa2f7",
		brand: "#bb9af7",
		accents: Object.freeze({ codex: "#7aa2f7", claude: "#ff9e64", antigravity: "#73daca" }),
	}),
	catppuccin: Object.freeze({
		id: "catppuccin",
		name: "Catppuccin Mocha",
		bg: "#1e1e2e",
		panel: "#181825",
		chrome: "#26263a",
		selection: "#3b3e5b",
		border: "#313244",
		track: "#2a2b3d",
		fg: "#cdd6f4",
		muted: "#a6adc8",
		faint: "#6c7086",
		ink: "#181825",
		good: "#a6e3a1",
		warn: "#f9e2af",
		bad: "#f38ba8",
		badBg: "#331e2c",
		info: "#89b4fa",
		brand: "#cba6f7",
		accents: Object.freeze({ codex: "#89b4fa", claude: "#fab387", antigravity: "#94e2d5" }),
	}),
	"rose-pine": Object.freeze({
		id: "rose-pine",
		name: "Rosé Pine",
		bg: "#191724",
		panel: "#14121d",
		chrome: "#26233a",
		selection: "#403d52",
		border: "#34304a",
		track: "#2a273f",
		fg: "#e0def4",
		muted: "#908caa",
		faint: "#6e6a86",
		ink: "#191724",
		good: "#9ccfd8",
		warn: "#f6c177",
		bad: "#eb6f92",
		badBg: "#331d2b",
		info: "#c4a7e7",
		brand: "#ebbcba",
		accents: Object.freeze({ codex: "#c4a7e7", claude: "#ebbcba", antigravity: "#9ccfd8" }),
	}),
	nord: Object.freeze({
		id: "nord",
		name: "Nord",
		bg: "#242933",
		panel: "#1e222a",
		chrome: "#2e3440",
		selection: "#434c5e",
		border: "#3b4252",
		track: "#343b49",
		fg: "#eceff4",
		muted: "#b8c2d1",
		faint: "#7b88a1",
		ink: "#242933",
		good: "#a3be8c",
		warn: "#ebcb8b",
		bad: "#bf616a",
		badBg: "#362428",
		info: "#88c0d0",
		brand: "#88c0d0",
		accents: Object.freeze({ codex: "#81a1c1", claude: "#d08770", antigravity: "#8fbcbb" }),
	}),
	mono: Object.freeze({
		id: "mono",
		name: "Obsidian Mono",
		bg: "#0d1117",
		panel: "#090c10",
		chrome: "#161b22",
		selection: "#2a313c",
		border: "#262c36",
		track: "#1f242c",
		fg: "#e6edf3",
		muted: "#9198a1",
		faint: "#656d76",
		ink: "#0d1117",
		good: "#d0d7de",
		warn: "#d29922",
		bad: "#f85149",
		badBg: "#2d1619",
		info: "#c9d1d9",
		brand: "#ffffff",
		accents: Object.freeze({ codex: "#c9d1d9", claude: "#b1bac4", antigravity: "#e6edf3" }),
	}),
});

export const THEME_IDS = Object.freeze(Object.keys(THEMES));

/** Single-cell Unicode progress bar glyph sets (width 1 everywhere). */
export const BAR_STYLES = Object.freeze({
	line: Object.freeze({ id: "line", name: "Line", full: "━", half: "╸", empty: "━", plainEmpty: "─", preview: "━━━╸──" }),
	block: Object.freeze({ id: "block", name: "Block", full: "█", half: "▌", empty: "░", plainEmpty: "░", preview: "███▌░░" }),
	pill: Object.freeze({ id: "pill", name: "Pill", full: "▰", half: "▰", empty: "▱", plainEmpty: "▱", preview: "▰▰▰▱▱▱" }),
	dots: Object.freeze({ id: "dots", name: "Dots", full: "●", half: "◐", empty: "○", plainEmpty: "○", preview: "●●●◐○○" }),
});

export const BAR_STYLE_IDS = Object.freeze(Object.keys(BAR_STYLES));

export const INTERVAL_PRESETS = Object.freeze([15, 30, 60, 120, 300]);

/** Default preferences. */
export const DEFAULT_SETTINGS = Object.freeze({
	theme: "night-owl",
	defaultView: "overview",
	cliStyle: "cards",
	barStyle: "line",
	percentMode: "used",
	cardDensity: "auto",
	resetStyle: "relative",
	sortBy: "provider",
	showSummary: "auto",
	cardTitle: "label",
	emailDisplay: "masked",
	showPlan: true,
	showTopBar: true,
	showFooter: true,
	interval: 30,
	hiddenAccounts: Object.freeze([]),
	hiddenProviders: Object.freeze([]),
	planOverrides: Object.freeze({}),
});

/**
 * Interactive settings descriptors shared between the TUI settings modal
 * and the `qm settings` CLI command.
 */
export const SETTING_DEFS = Object.freeze([
	{
		key: "theme",
		label: "Theme",
		section: "Appearance",
		type: "enum",
		options: THEME_IDS,
		format: value => THEMES[value]?.name ?? value,
		description: "Truecolor palette for TUI and CLI",
	},
	{
		key: "barStyle",
		label: "Bar style",
		section: "Appearance",
		type: "enum",
		options: BAR_STYLE_IDS,
		format: value => `${BAR_STYLES[value]?.name ?? value}  ${BAR_STYLES[value]?.preview ?? ""}`,
		description: "Progress meter glyph style",
	},
	{
		key: "percentMode",
		label: "Percentages",
		section: "Appearance",
		type: "enum",
		options: ["used", "remaining"],
		format: value => value === "remaining" ? "Remaining (100→0%)" : "Used (0→100%)",
		description: "Show quota used or quota remaining",
	},
	{
		key: "resetStyle",
		label: "Reset timers",
		section: "Appearance",
		type: "enum",
		options: ["relative", "clock", "both"],
		format: value => value === "clock" ? "Clock (Fri 14:30)" : value === "both" ? "Both (3h · Fri 14:30)" : "Countdown (3h 22m)",
		description: "Format for quota reset times",
	},
	{
		key: "cardDensity",
		label: "Card density",
		section: "Layout",
		type: "enum",
		options: ["auto", "cozy", "compact"],
		format: value => value === "cozy" ? "Cozy" : value === "compact" ? "Compact" : "Auto",
		description: "Vertical spacing inside overview cards",
	},
	{
		key: "sortBy",
		label: "Sort cards",
		section: "Layout",
		type: "enum",
		options: ["provider", "usage", "reset", "label"],
		format: value => ({ provider: "Provider", usage: "Highest usage", reset: "Soonest reset", label: "Label A–Z" }[value] ?? value),
		description: "Order of account cards",
	},
	{
		key: "showSummary",
		label: "Summary tiles",
		section: "Layout",
		type: "enum",
		options: ["auto", "always", "never"],
		format: value => value === "always" ? "Always" : value === "never" ? "Never" : "Auto (tall windows)",
		description: "KPI summary strip above overview cards",
	},
	{
		key: "defaultView",
		label: "Watch start view",
		section: "Layout",
		type: "enum",
		options: ["overview", "detail"],
		format: value => value === "detail" ? "Sidebar + Detail" : "Overview grid",
		description: "Initial tab when launching qm watch",
	},
	{
		key: "cliStyle",
		label: "CLI one-shot style",
		section: "Layout",
		type: "enum",
		options: ["cards", "classic", "compact"],
		format: value => ({ cards: "Overview cards", classic: "Classic stacked", compact: "Compact lines" }[value] ?? value),
		description: "Default layout for one-shot qm output",
	},
	{
		key: "cardTitle",
		label: "Card title",
		section: "Layout",
		type: "enum",
		options: ["label", "plan"],
		format: value => value === "plan" ? "Subscription" : "Account label",
		description: "Show account label or subscription next to provider",
	},
	{
		key: "emailDisplay",
		label: "Email display",
		section: "Privacy & Chrome",
		type: "enum",
		options: ["masked", "full", "hidden"],
		format: value => ({ masked: "Masked (j***@...)", full: "Full address", hidden: "Hidden" }[value] ?? value),
		description: "How account emails appear on cards",
	},
	{
		key: "showPlan",
		label: "Plan badges",
		section: "Privacy & Chrome",
		type: "boolean",
		format: value => value ? "On" : "Off",
		description: "Show plan tier badges (PLUS, PRO, MAX)",
	},
	{
		key: "showTopBar",
		label: "Top bar",
		section: "Privacy & Chrome",
		type: "boolean",
		format: value => value ? "On" : "Off",
		description: "Show wordmark and tab header bar",
	},
	{
		key: "showFooter",
		label: "Status bar",
		section: "Privacy & Chrome",
		type: "boolean",
		format: value => value ? "On" : "Off",
		description: "Show bottom status and shortcuts bar",
	},
	{
		key: "interval",
		label: "Refresh interval",
		section: "Behavior",
		type: "enum",
		options: INTERVAL_PRESETS,
		format: value => value < 60 ? `${value}s` : `${Math.round(value / 60)}m`,
		description: "Auto-refresh cadence in watch mode",
	},
]);

/**
 * Resolve the settings file path.
 * @param {{ home?: string }} [options]
 * @returns {string}
 */
export function getSettingsPath(options = {}) {
	return join(options.home ?? homedir(), SETTINGS_FILENAME);
}

/**
 * Resolve a theme object by id, falling back to Night Owl.
 * @param {string | null | undefined} id
 */
export function getTheme(id) {
	return THEMES[id] ?? THEMES["night-owl"];
}

/**
 * Resolve a bar glyph set by id, falling back to Line.
 * @param {string | null | undefined} id
 */
export function getBarStyle(id) {
	return BAR_STYLES[id] ?? BAR_STYLES.line;
}

/**
 * Normalize an account key (`provider:label`) to lowercase trimmed form.
 * @param {unknown} key
 * @returns {string | null}
 */
export function normalizeAccountKey(key) {
	if (typeof key !== "string") return null;
	const clean = key.trim().toLowerCase();
	const colon = clean.indexOf(":");
	if (colon <= 0 || colon === clean.length - 1) return null;
	const provider = clean.slice(0, colon).trim();
	const label = clean.slice(colon + 1).trim();
	return provider && label ? `${provider}:${label}` : null;
}

/**
 * Normalize an arbitrary persisted object into a valid Settings object.
 * @param {unknown} raw
 */
export function normalizeSettings(raw) {
	const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	const pick = (key, allowed) => (allowed.includes(input[key]) ? input[key] : DEFAULT_SETTINGS[key]);
	const bool = key => (typeof input[key] === "boolean" ? input[key] : DEFAULT_SETTINGS[key]);
	const intervalRaw = Number(input.interval);
	const interval = Number.isFinite(intervalRaw) && intervalRaw >= 15
		? Math.min(3600, Math.round(intervalRaw))
		: DEFAULT_SETTINGS.interval;
	const hiddenAccounts = [...new Set(
		(Array.isArray(input.hiddenAccounts) ? input.hiddenAccounts : [])
			.map(normalizeAccountKey)
			.filter(Boolean),
	)].sort();
	const hiddenProviders = [...new Set(
		(Array.isArray(input.hiddenProviders) ? input.hiddenProviders : [])
			.map(v => (typeof v === "string" ? v.trim().toLowerCase() : ""))
			.filter(Boolean),
	)].sort();
	const planOverrides = {};
	if (input.planOverrides && typeof input.planOverrides === "object" && !Array.isArray(input.planOverrides)) {
		for (const rawKey of Object.keys(input.planOverrides).sort()) {
			const key = normalizeAccountKey(rawKey);
			const rawVal = input.planOverrides[rawKey];
			if (!key || typeof rawVal !== "string") continue;
			const clean = rawVal.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 40);
			if (clean) planOverrides[key] = clean;
		}
	}
	return {
		theme: pick("theme", THEME_IDS),
		defaultView: pick("defaultView", ["overview", "detail"]),
		cliStyle: pick("cliStyle", ["cards", "classic", "compact"]),
		barStyle: pick("barStyle", BAR_STYLE_IDS),
		percentMode: pick("percentMode", ["used", "remaining"]),
		cardDensity: pick("cardDensity", ["auto", "cozy", "compact"]),
		resetStyle: pick("resetStyle", ["relative", "clock", "both"]),
		sortBy: pick("sortBy", ["provider", "usage", "reset", "label"]),
		showSummary: pick("showSummary", ["auto", "always", "never"]),
		cardTitle: pick("cardTitle", ["label", "plan"]),
		emailDisplay: pick("emailDisplay", ["masked", "full", "hidden"]),
		showPlan: bool("showPlan"),
		showTopBar: bool("showTopBar"),
		showFooter: bool("showFooter"),
		interval,
		hiddenAccounts,
		hiddenProviders,
		planOverrides,
	};
}

/**
 * Read user settings from disk, falling back cleanly to defaults when absent or invalid.
 * @param {{ home?: string }} [options]
 */
export function loadSettings(options = {}) {
	const path = getSettingsPath(options);
	if (!existsSync(path)) return normalizeSettings({});
	try {
		return normalizeSettings(JSON.parse(readFileSync(path, "utf8")));
	} catch {
		return normalizeSettings({});
	}
}

/**
 * Persist normalized settings atomically to `~/.quotameter-settings.json`.
 * @param {object} settings
 * @param {{ home?: string }} [options]
 */
export function saveSettings(settings, options = {}) {
	const normalized = normalizeSettings(settings);
	writeFileAtomic(getSettingsPath(options), `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600 });
	return normalized;
}

/**
 * Merge a partial update into persisted settings and save.
 * @param {object} patch
 * @param {{ home?: string }} [options]
 */
export function updateSettings(patch, options = {}) {
	const current = loadSettings(options);
	return saveSettings({ ...current, ...patch }, options);
}

/**
 * Reset all settings back to defaults and save.
 * @param {{ home?: string }} [options]
 */
export function resetSettings(options = {}) {
	return saveSettings(DEFAULT_SETTINGS, options);
}

/**
 * Cycle a setting to its next/previous value (immutable; returns new settings).
 * @param {object} settings
 * @param {string} key
 * @param {number} [delta=1]
 */
export function cycleSetting(settings, key, delta = 1) {
	const def = SETTING_DEFS.find(item => item.key === key);
	if (!def) return normalizeSettings(settings);
	const current = normalizeSettings(settings);
	if (def.type === "boolean") {
		return { ...current, [key]: !current[key] };
	}
	const list = def.options;
	const index = list.indexOf(current[key]);
	const nextIndex = index === -1
		? 0
		: (index + delta + list.length) % list.length;
	return { ...current, [key]: list[nextIndex] };
}

/**
 * Parse a CLI string value for a setting key.
 * @param {string} key
 * @param {string} rawValue
 * @returns {{ ok: true, value: unknown } | { ok: false, error: string }}
 */
export function parseSettingValue(key, rawValue) {
	const def = SETTING_DEFS.find(item => item.key === key);
	if (!def) {
		const valid = SETTING_DEFS.map(item => item.key).join(", ");
		return { ok: false, error: `Unknown setting '${key}'. Valid keys: ${valid}` };
	}
	const text = String(rawValue ?? "").trim().toLowerCase();
	if (def.type === "boolean") {
		if (["true", "on", "yes", "1"].includes(text)) return { ok: true, value: true };
		if (["false", "off", "no", "0"].includes(text)) return { ok: true, value: false };
		return { ok: false, error: `'${key}' expects on/off (or true/false).` };
	}
	if (key === "interval") {
		const n = Number(text.replace(/s$/i, ""));
		if (!Number.isFinite(n) || n < 15 || n > 3600) {
			return { ok: false, error: "'interval' must be between 15 and 3600 seconds." };
		}
		return { ok: true, value: Math.round(n) };
	}
	if (!def.options.includes(text)) {
		return { ok: false, error: `'${key}' must be one of: ${def.options.join(", ")}` };
	}
	return { ok: true, value: text };
}

/**
 * Check whether an account card (or provider placeholder) is hidden by settings.
 * @param {object | null | undefined} settings
 * @param {{ kind?: string, providerId: string, account?: { label?: string } | null }} card
 * @returns {boolean}
 */
export function isCardHidden(settings, card) {
	if (!settings || !card) return false;
	const pid = String(card.providerId ?? "").toLowerCase();
	if (Array.isArray(settings.hiddenProviders) && settings.hiddenProviders.includes(pid)) return true;
	if (card.kind === "account" && card.account?.label) {
		const key = `${pid}:${String(card.account.label).trim().toLowerCase()}`;
		if (Array.isArray(settings.hiddenAccounts) && settings.hiddenAccounts.includes(key)) return true;
	}
	return false;
}

/**
 * Toggle an account's hidden state (returns new normalized settings).
 * @param {object} settings
 * @param {string} key - "provider:label"
 * @param {boolean} [forceHidden]
 */
export function setAccountHidden(settings, key, forceHidden) {
	const current = normalizeSettings(settings);
	const normalized = normalizeAccountKey(key);
	if (!normalized) return current;
	const set = new Set(current.hiddenAccounts);
	const shouldHide = forceHidden === undefined ? !set.has(normalized) : Boolean(forceHidden);
	if (shouldHide) set.add(normalized);
	else set.delete(normalized);
	return { ...current, hiddenAccounts: [...set].sort() };
}

/**
 * Toggle a provider's hidden state (returns new normalized settings).
 * @param {object} settings
 * @param {string} providerId
 * @param {boolean} [forceHidden]
 */
export function setProviderHidden(settings, providerId, forceHidden) {
	const current = normalizeSettings(settings);
	const pid = String(providerId ?? "").trim().toLowerCase();
	if (!pid) return current;
	const set = new Set(current.hiddenProviders);
	const shouldHide = forceHidden === undefined ? !set.has(pid) : Boolean(forceHidden);
	if (shouldHide) set.add(pid);
	else set.delete(pid);
	return { ...current, hiddenProviders: [...set].sort() };
}

/**
 * Set or clear a per-account subscription/plan override (immutable; returns new settings).
 * @param {object} settings
 * @param {string} key - "provider:label"
 * @param {string | null | undefined} plan - Plan name, or null/empty to clear
 */
export function setAccountPlan(settings, key, plan) {
	const current = normalizeSettings(settings);
	const normalized = normalizeAccountKey(key);
	if (!normalized) return current;
	const next = { ...current.planOverrides };
	const clean = typeof plan === "string" ? plan.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 40) : "";
	if (clean) next[normalized] = clean;
	else delete next[normalized];
	return normalizeSettings({ ...current, planOverrides: next });
}

/**
 * Resolve the effective subscription/plan label for a card (override wins over API plan).
 * @param {object | null | undefined} settings
 * @param {{ providerId?: string, account?: { label?: string, plan?: string | null } | null }} card
 * @returns {string | null}
 */
export function effectivePlan(settings, card) {
	const pid = String(card?.providerId ?? "").trim().toLowerCase();
	const label = String(card?.account?.label ?? "").trim().toLowerCase();
	const override = pid && label ? settings?.planOverrides?.[`${pid}:${label}`] : null;
	if (override) return override;
	return card?.account?.plan || null;
}

/**
 * Resolve the display title shown beside the provider name on a card.
 * When `cardTitle === "plan"`, prefers the subscription/plan name over the raw account label.
 * @param {object | null | undefined} settings
 * @param {{ providerId?: string, account?: { label?: string, plan?: string | null } | null }} card
 * @returns {string}
 */
export function cardDisplayTitle(settings, card) {
	const label = card?.account?.label ?? "";
	if (settings?.cardTitle === "plan") {
		return effectivePlan(settings, card) || label;
	}
	return label;
}
