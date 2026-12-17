/**
 * Full-screen watch shell and one-shot overview renderer: top bar with
 * provider tabs, account sidebar, selected-account detail pane, overview grid
 * of every account, status bar, interactive settings modal, and help modal.
 * Pure: input is a display snapshot plus view state; output is bounded lines
 * of exact cell width. Depends on ./canvas.js, ./layout.js, ./render.js,
 * ./width.js, ../settings.js.
 */

import { Canvas } from "./canvas.js";
import { buildCards, normalizeSnapshot } from "./layout.js";
import {
	DEFAULT_TIME_ZONE,
	SPINNER_FRAMES,
	formatExtraValue,
	formatPercent,
	formatReset,
	percentTone,
	redactEmail,
	usedPercent,
} from "./render.js";
import {
	DEFAULT_SETTINGS,
	SETTING_DEFS,
	THEMES,
	cardDisplayTitle,
	effectivePlan,
	getBarStyle,
	getTheme,
	isCardHidden,
} from "../settings.js";
import { cellWidth } from "./width.js";

/** Default Night Owl truecolor theme (kept exported for backwards compatibility). */
export const THEME = THEMES["night-owl"];

/** Provider tabs, in key order 1–4. */
export const TABS = Object.freeze([
	{ id: null, name: "All" },
	{ id: "codex", name: "Codex" },
	{ id: "claude", name: "Claude" },
	{ id: "antigravity", name: "Antigravity" },
]);
/** The overview tab, after the provider tabs (key 5). */
export const OVERVIEW_TAB = Object.freeze({ id: "overview", name: "Overview" });
/** Tab ids in top-bar order, for Tab / Shift-Tab cycling. */
export const TAB_ORDER = Object.freeze([...TABS.map(tab => tab.id), OVERVIEW_TAB.id]);
/** Below this width only the account list is shown, full width. */
export const SIDEBAR_MIN_COLS = 72;

const HELP = [
	["↑ ↓  j k", "select account / navigate"],
	["← →  h l", "switch tab · move in overview"],
	["1 – 4", "filter by provider"],
	["5  o", "overview of every account"],
	["Tab", "next tab"],
	["Enter", "open overview card"],
	["s  ,", "open settings (hide accounts, theme…)"],
	["t", "cycle color theme"],
	["x", "hide selected account"],
	["H", "peek / hide hidden accounts"],
	["u", "show or hide upcoming resets"],
	["r", "refresh now"],
	["e", "cycle email display"],
	["+ −", "refresh interval ±15s"],
	["?", "toggle help"],
	["q", "quit"],
];

/** Active render state (set synchronously inside renderShell / renderStaticOverview). */
let renderZone = DEFAULT_TIME_ZONE;
let activeTheme = THEME;
const clockCache = new Map();

/** Status-bar clock formatter for the current render's time zone. */
function clock() {
	let formatter = clockCache.get(renderZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat("en-US", {
			timeZone: renderZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit",
			second: "2-digit", timeZoneName: "short",
		});
		clockCache.set(renderZone, formatter);
	}
	return formatter;
}

/**
 * Resolve effective settings for a view, blending explicit overrides (`showEmail`).
 * @param {object} [view]
 */
function resolveSettings(view = {}) {
	const base = { ...DEFAULT_SETTINGS, ...(view?.settings ?? {}) };
	if (view?.showEmail === true) base.emailDisplay = "full";
	return base;
}

/**
 * @param {string | undefined} providerId
 * @returns {string}
 */
function accent(providerId) {
	return activeTheme.accents?.[providerId] ?? activeTheme.info;
}

/**
 * @param {"good" | "warn" | "bad" | "none"} tone
 * @returns {string}
 */
function toneColor(tone) {
	return tone === "none" ? activeTheme.faint : tone === "good" ? activeTheme.fg : activeTheme[tone];
}

/**
 * @param {number} now
 * @returns {string}
 */
function spinner(now) {
	return SPINNER_FRAMES[Math.floor(now / 100) % SPINNER_FRAMES.length];
}

/**
 * Compact duration: "45s", "3m", "2m 58s".
 * @param {number} seconds
 * @returns {string}
 */
export function duration(seconds) {
	const s = Math.max(0, Math.round(seconds));
	if (s < 60) return `${s}s`;
	return s % 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s / 60}m`;
}

/**
 * "rate limited · retry 4m 12s" for an account showing held data.
 * @param {import("./layout.js").LayoutAccount} account
 * @param {number} now
 * @returns {string}
 */
export function heldNote(account, now) {
	const wait = Math.ceil((account.heldUntil - now) / 1000);
	return wait > 0 ? `rate limited · retry ${duration(wait)}` : "rate limited · retrying";
}

/**
 * Percentage shown for a window according to settings.percentMode.
 * @param {number | null | undefined} remaining
 * @param {object} [settings]
 * @returns {number | null}
 */
function displayPercent(remaining, settings) {
	if (remaining == null || !Number.isFinite(remaining)) return null;
	if (settings?.percentMode === "remaining") return Math.min(100, Math.max(0, remaining));
	return usedPercent(remaining);
}

/**
 * Format an account email according to settings.emailDisplay.
 * @param {string | null | undefined} email
 * @param {object} [settings]
 * @returns {string}
 */
function formatEmail(email, settings) {
	if (!email) return "";
	if (settings?.emailDisplay === "hidden") return "";
	return settings?.emailDisplay === "full" ? email : redactEmail(email);
}

/**
 * Format a window reset string according to settings.resetStyle.
 * @param {string | null | undefined} resetsAt
 * @param {Date} date
 * @param {object} [settings]
 * @returns {string}
 */
function formatWindowReset(resetsAt, date, settings) {
	const style = settings?.resetStyle ?? "relative";
	if (style === "clock") return formatReset(resetsAt, date, "clock", renderZone);
	if (style === "both") {
		const rel = formatReset(resetsAt, date, "relative", renderZone);
		const clk = formatReset(resetsAt, date, "clock", renderZone);
		return rel && clk ? `${rel} · ${clk}` : rel || clk;
	}
	return formatReset(resetsAt, date, "relative", renderZone);
}

/**
 * Lowest remaining percent across an account's windows (null when unknown).
 * @param {import("./layout.js").Card} card
 * @returns {number | null}
 */
function lowestPercent(card) {
	const values = (card.account?.windows ?? [])
		.map(window => window.percentRemaining)
		.filter(value => value != null);
	return values.length ? Math.min(...values) : null;
}

/**
 * Soonest reset epoch ms across an account's windows (Infinity when none).
 * @param {import("./layout.js").Card} card
 * @returns {number}
 */
function soonestResetMs(card) {
	const times = (card.account?.windows ?? [])
		.map(window => Date.parse(window.resetsAt ?? ""))
		.filter(Number.isFinite);
	return times.length ? Math.min(...times) : Number.POSITIVE_INFINITY;
}

/**
 * Sort cards according to settings.sortBy.
 * @param {import("./layout.js").Card[]} cards
 * @param {string} [sortBy="provider"]
 */
function sortCards(cards, sortBy = "provider") {
	if (!sortBy || sortBy === "provider") return cards;
	const copy = [...cards];
	if (sortBy === "usage") {
		copy.sort((a, b) => {
			const la = lowestPercent(a);
			const lb = lowestPercent(b);
			const va = la == null ? 999 : la;
			const vb = lb == null ? 999 : lb;
			if (va !== vb) return va - vb;
			return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
		});
	} else if (sortBy === "reset") {
		copy.sort((a, b) => {
			const ra = soonestResetMs(a);
			const rb = soonestResetMs(b);
			if (ra !== rb) return ra - rb;
			return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
		});
	} else if (sortBy === "label") {
		copy.sort((a, b) => {
			const la = (a.account?.label ?? a.providerName).toLowerCase();
			const lb = (b.account?.label ?? b.providerName).toLowerCase();
			if (la !== lb) return la < lb ? -1 : 1;
			return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
		});
	}
	return copy;
}

/**
 * Every discovered card before visibility filtering (used by Settings modal).
 * @param {unknown} snapshot
 * @returns {import("./layout.js").Card[]}
 */
export function allCards(snapshot) {
	return buildCards(normalizeSnapshot(snapshot));
}

/**
 * Count how many account cards are currently hidden by settings.
 * @param {unknown} snapshot
 * @param {object | null | undefined} settings
 * @returns {number}
 */
export function hiddenAccountCount(snapshot, settings) {
	if (!settings) return 0;
	return allCards(snapshot).filter(card => card.kind === "account" && isCardHidden(settings, card)).length;
}

/**
 * Cards visible under the provider filter and visibility settings, in display order.
 * @param {unknown} snapshot - display snapshot
 * @param {string | null} providerFilter
 * @param {{ settings?: object, showHidden?: boolean }} [options]
 * @returns {import("./layout.js").Card[]}
 */
export function visibleCards(snapshot, providerFilter, options = {}) {
	const settings = options?.settings;
	const showHidden = Boolean(options?.showHidden);
	const cards = buildCards(normalizeSnapshot(snapshot))
		.filter(card => !providerFilter || card.providerId === providerFilter)
		.filter(card => showHidden || !isCardHidden(settings, card));
	return sortCards(cards, settings?.sortBy);
}

/**
 * Cards for the active tab: the overview always shows every visible account.
 * @param {unknown} snapshot - display snapshot
 * @param {{ overview?: boolean, providerFilter: string | null, settings?: object, showHidden?: boolean }} view
 * @returns {import("./layout.js").Card[]}
 */
export function tabCards(snapshot, view) {
	return visibleCards(snapshot, view.overview ? null : view.providerFilter, {
		settings: view.settings,
		showHidden: view.showHidden,
	});
}

/**
 * Resolve the selected card, falling back to the same provider, then the first card.
 * @param {import("./layout.js").Card[]} cards
 * @param {string | null} key
 * @returns {number} index, or -1 when there are no cards
 */
export function selectedIndex(cards, key) {
	if (!cards.length) return -1;
	const index = cards.findIndex(card => card.key === key);
	if (index !== -1) return index;
	const provider = typeof key === "string" ? key.slice(0, key.indexOf(":")) : null;
	return Math.max(0, cards.findIndex(card => card.providerId === provider));
}

/**
 * Progress bar using the configured glyph set, half-cell precise.
 */
function drawBar(canvas, x, y, width, remaining, color, fill = percentTone(remaining) === "bad" ? activeTheme.bad : activeTheme.fg, settings = DEFAULT_SETTINGS) {
	if (width <= 0) return;
	const value = displayPercent(remaining, settings) ?? 0;
	const glyph = getBarStyle(settings?.barStyle);
	const halves = Math.round((width * 2 * value) / 100);
	const full = Math.floor(halves / 2);
	const emptyCh = color ? glyph.empty : glyph.plainEmpty;
	for (let i = 0; i < width; i++) {
		if (i < full) canvas.put(x + i, y, glyph.full, 1, { fg: fill });
		else if (i === full && halves % 2) canvas.put(x + i, y, glyph.half, 1, { fg: fill });
		else canvas.put(x + i, y, emptyCh, 1, { fg: activeTheme.track });
	}
}

/**
 * Right-align `text` so it ends at column `right` (exclusive).
 * @returns {number} start column
 */
function textRight(canvas, right, y, text, style) {
	const x = right - cellWidth(text);
	canvas.text(x, y, text, style);
	return x;
}

/**
 * "▂▄▆█ quotameter": a filling quota gauge beside a two-weight name.
 * @returns {number} column after the wordmark
 */
function drawWordmark(canvas, x, y = 0, bg = activeTheme.chrome) {
	const bars = [
		["▂", activeTheme.faint],
		["▄", activeTheme.muted],
		["▆", activeTheme.warn],
		["█", activeTheme.brand],
	];
	for (const [ch, fg] of bars) x = canvas.text(x, y, ch, { fg, bg });
	x = canvas.text(x + 1, y, "quota", { fg: activeTheme.fg, bg, bold: true });
	return canvas.text(x, y, "meter", { fg: activeTheme.brand, bg, bold: true });
}

function drawTopBar(canvas, view, now) {
	const { cols } = canvas;
	canvas.fill(0, 0, cols, 1, { bg: activeTheme.chrome });
	let x = drawWordmark(canvas, 1);
	x = canvas.text(x + 1, 0, "│", { fg: activeTheme.border, bg: activeTheme.chrome }) + 1;
	const status = view.loading
		? { text: `${spinner(now)} refreshing `, fg: activeTheme.info }
		: view.error ? { text: "▲ stale ", fg: activeTheme.warn }
			: view.showHidden ? { text: "◉ showing hidden ", fg: activeTheme.warn } : null;
	const statusWidth = status ? cellWidth(status.text) + 1 : 0;
	const activeId = view.overview ? OVERVIEW_TAB.id : view.providerFilter;
	const all = [...TABS, OVERVIEW_TAB];
	const tabs = all.map(tab => ({ ...tab, text: ` ${tab.name} ` }));
	const tabsWidth = tabs.reduce((sum, tab) => sum + cellWidth(tab.text) + 1, 2);
	const active = all.find(tab => tab.id === activeId) ?? TABS[0];
	const shown = x + tabsWidth + statusWidth <= cols ? tabs : [{ ...active, text: ` ${active.name} ` }];
	for (const tab of shown) {
		const isActive = tab.id === activeId;
		if (tab === tabs.at(-1) && shown.length > 1) x = canvas.text(x, 0, "│", { fg: activeTheme.border, bg: activeTheme.chrome }) + 1;
		x = canvas.text(x, 0, tab.text, isActive
			? { fg: activeTheme.fg, bg: activeTheme.selection, bold: true }
			: { fg: activeTheme.muted, bg: activeTheme.chrome });
		x += 1;
	}
	if (status && x + statusWidth <= cols) textRight(canvas, cols, 0, status.text, { fg: status.fg, bg: activeTheme.chrome });
}

function drawStatusBar(canvas, view, cards, now, hiddenCount = 0) {
	const { cols } = canvas;
	const y = canvas.rows - 1;
	canvas.fill(0, y, cols, 1, { bg: activeTheme.chrome });
	const pill = view.staticMode
		? { text: " ● SNAPSHOT ", fg: activeTheme.good }
		: view.loading ? { text: ` ${spinner(now)} SYNC `, fg: activeTheme.info }
			: view.error ? { text: " ▲ STALE ", fg: activeTheme.warn }
				: { text: " ● LIVE ", fg: activeTheme.good };
	const rightHints = view.staticMode
		? " qm watch · qm settings "
		: " s settings  ? help ";
	const compactHints = view.staticMode ? " qm watch " : " ? help ";
	const useFullHints = cols >= 96;
	const hintText = useFullHints ? rightHints : compactHints;
	const helpX = cols - cellWidth(hintText);
	let x = canvas.text(0, y, pill.text, { fg: pill.fg, bg: activeTheme.chrome, bold: true });
	const accounts = cards.filter(card => card.kind === "account");
	const low = accounts.filter(card => quotaState(card) === "low").length;
	const out = accounts.filter(card => quotaState(card) === "out").length;
	const errors = cards.filter(card => card.status === "error").length;
	const segments = [];
	if (view.error) segments.push({ text: view.error, fg: activeTheme.warn });
	else if (view.lastUpdatedAt) segments.push({ text: `updated ${clock().format(new Date(view.lastUpdatedAt))}`, fg: activeTheme.fg });
	if (!view.staticMode && !view.loading && view.nextRefreshAt !== null) {
		segments.push({ text: `next ${duration(Math.max(0, Math.ceil((view.nextRefreshAt - now) / 1000)))}`, fg: activeTheme.muted });
	}
	segments.push({ text: `${accounts.length} account${accounts.length === 1 ? "" : "s"}`, fg: activeTheme.muted });
	if (hiddenCount > 0) segments.push({ text: `${hiddenCount} hidden`, fg: activeTheme.faint });
	if (out) segments.push({ text: `${out} out`, fg: activeTheme.bad });
	if (low) segments.push({ text: `${low} low`, fg: activeTheme.warn });
	if (errors) segments.push({ text: `${errors} error${errors === 1 ? "" : "s"}`, fg: activeTheme.bad });
	if (!view.staticMode) segments.push({ text: `every ${duration(view.interval)}`, fg: activeTheme.faint });
	for (const segment of segments) {
		const text = `${x > cellWidth(pill.text) ? " │ " : "  "}${segment.text}`;
		if (x + cellWidth(text) > helpX - 1) break;
		const sep = x > cellWidth(pill.text) ? " │ " : "  ";
		x = canvas.text(x, y, sep, { fg: activeTheme.border, bg: activeTheme.chrome });
		x = canvas.text(x, y, segment.text, { fg: segment.fg, bg: activeTheme.chrome });
	}
	if (helpX > x) {
		if (view.staticMode) {
			canvas.text(helpX, y, hintText, { fg: activeTheme.faint, bg: activeTheme.chrome });
		} else if (useFullHints) {
			let hx = canvas.text(helpX, y, " s", { fg: activeTheme.fg, bg: activeTheme.chrome, bold: true });
			hx = canvas.text(hx, y, " settings  ", { fg: activeTheme.muted, bg: activeTheme.chrome });
			hx = canvas.text(hx, y, "?", { fg: activeTheme.fg, bg: activeTheme.chrome, bold: true });
			canvas.text(hx, y, " help ", { fg: activeTheme.muted, bg: activeTheme.chrome });
		} else {
			canvas.text(canvas.text(helpX, y, " ?", { fg: activeTheme.fg, bg: activeTheme.chrome, bold: true }), y, " help ", { fg: activeTheme.muted, bg: activeTheme.chrome });
		}
	}
}

/**
 * Sidebar rows (group headers, accounts, spacers) for scrolling.
 * @param {import("./layout.js").Card[]} cards
 */
function sidebarRows(cards) {
	const rows = [];
	let provider = null;
	cards.forEach((card, index) => {
		if (card.providerId !== provider) {
			if (provider !== null) rows.push({ kind: "pad", card: cards[index - 1] }, { kind: "gap" });
			rows.push({ kind: "group", card });
			provider = card.providerId;
		}
		rows.push({ kind: "item", card, index });
	});
	if (cards.length) rows.push({ kind: "pad", card: cards[cards.length - 1] });
	return rows;
}

/**
 * Remaining percentages summarizing an account in the list (drawn per percentMode).
 * @param {import("./layout.js").Card} card
 * @returns {Array<{ label: string, percent: number | null }>}
 */
export function summaryPercents(card) {
	const windows = card.account?.windows ?? [];
	if (card.providerId === "claude") {
		const total = windows.find(window => window.id === "weekly");
		const scoped = windows
			.filter(window => window.id.endsWith("-weekly") && window.percentRemaining != null)
			.slice(0, 2)
			.map(window => ({ label: window.label.replace(/\s*weekly$/i, "").toLowerCase(), percent: window.percentRemaining }));
		if (total || scoped.length) {
			return [...(total ? [{ label: "", percent: total.percentRemaining }] : []), ...scoped];
		}
	}
	return [{ label: "", percent: lowestPercent(card) }];
}

function drawSidebar(canvas, view, cards, selected, width, now, { mode = "sidebar", top = 1, bottom = canvas.rows - 1 } = {}) {
	const full = mode !== "sidebar";
	const settings = view.resolvedSettings;
	canvas.fill(0, top, width, bottom - top, { bg: full ? activeTheme.bg : activeTheme.panel });
	if (!full) for (let y = top; y < bottom; y++) canvas.put(width, y, "│", 1, { fg: activeTheme.border, bg: activeTheme.panel });
	canvas.text(2, top + 1, "ACCOUNTS", { fg: activeTheme.muted, bold: true });
	textRight(canvas, width - 3, top + 1, String(cards.filter(card => card.kind === "account").length), { fg: activeTheme.faint });
	const listTop = top + 3;
	const blockWidth = Math.max(0, width - 2);
	const hints = mode === "sidebar" && bottom - listTop >= 8;
	const listBottom = hints ? bottom - 2 : bottom;
	const rows = sidebarRows(cards);
	const visible = Math.max(0, listBottom - listTop);
	const selectedRow = rows.findIndex(row => row.kind === "item" && row.index === selected);
	const offset = Math.max(0, Math.min(rows.length - visible, selectedRow - Math.floor(visible / 2)));
	rows.slice(offset, offset + visible).forEach((row, i) => {
		const y = listTop + i;
		const card = row.card;
		if (row.kind === "gap") return;
		const isSelected = row.kind === "item" && mode !== "overview" && row.index === selected;
		const bg = isSelected ? activeTheme.selection : activeTheme.chrome;
		canvas.fill(1, y, blockWidth, 1, { bg });
		canvas.put(1, y, "▎", 1, { fg: accent(card.providerId), bg });
		if (row.kind === "pad") return;
		if (row.kind === "group") {
			canvas.text(3, y, card.providerName.toUpperCase(), { fg: activeTheme.fg, bg, bold: true }, blockWidth - 4);
			return;
		}
		const status = card.status;
		const lowest = lowestPercent(card);
		const tone = percentTone(lowest);
		const glyph = status === "loading" ? { ch: spinner(now), fg: activeTheme.info }
			: status === "error" ? { ch: "✕", fg: activeTheme.bad }
				: card.kind === "provider" ? { ch: "○", fg: activeTheme.faint }
					: { ch: "●", fg: tone === "good" ? activeTheme.faint : toneColor(tone) };
		canvas.put(3, y, glyph.ch, 1, { fg: glyph.fg, bg });
		const hiddenTag = isCardHidden(settings, card) ? " [hidden]" : "";
		const title = cardDisplayTitle(settings, card);
		const label = (title || (status === "loading" ? "loading…"
			: card.status === "error" ? "unavailable" : "no accounts")) + hiddenTag;
		let right = blockWidth - 1;
		if (card.kind === "account" && status === "ok") {
			const [head, ...scoped] = summaryPercents(card);
			right = textRight(canvas, right, y, formatPercent(displayPercent(head.percent, settings)).padStart(4), { fg: toneColor(percentTone(head.percent)), bg, bold: isSelected }) - 2;
			for (const entry of scoped) {
				right = textRight(canvas, right, y, formatPercent(displayPercent(entry.percent, settings)), { fg: toneColor(percentTone(entry.percent)), bg });
				right = textRight(canvas, right - 1, y, entry.label, { fg: activeTheme.faint, bg }) - 2;
			}
		}
		canvas.text(5, y, label, { fg: isSelected ? activeTheme.fg : activeTheme.muted, bg, bold: isSelected }, Math.max(0, right - 5 - 1));
	});
	if (hints) {
		canvas.text(2, bottom - 1, "↑↓", { fg: activeTheme.info, bold: true });
		canvas.text(5, bottom - 1, "select", { fg: activeTheme.faint });
		canvas.text(13, bottom - 1, "s", { fg: activeTheme.info, bold: true }, width - 14);
		canvas.text(15, bottom - 1, "settings", { fg: activeTheme.faint }, width - 16);
	}
}

function windowRows(count, height) {
	for (const rows of [4, 3, 2]) if (count * rows <= height) return rows;
	return 1;
}

const UP_NEXT_MIN_ROWS = 6;

function upcomingResets(cards, now) {
	const items = [];
	for (const card of cards) {
		if (card.account?.status !== "ok") continue;
		for (const window of card.account.windows) {
			const at = Date.parse(window.resetsAt ?? "");
			if (Number.isFinite(at) && at > now) items.push({ card, window, at });
		}
	}
	return items.sort((a, b) => a.at - b.at);
}

function drawUpNext(canvas, cards, selectedCard, cx, cw, top, bottom, now, settings) {
	canvas.text(cx, top, "UP NEXT", { fg: activeTheme.faint, bold: true });
	const items = upcomingResets(cards, now);
	const date = new Date(now);
	const whoWidth = Math.min(28, Math.max(0, ...items.map(item =>
		cellWidth(`${item.card.providerName} ${cardDisplayTitle(settings, item.card)}`))));
	items.slice(0, Math.max(0, bottom - top - 2)).forEach((item, i) => {
		const y = top + 2 + i;
		const mine = item.card === selectedCard;
		const tone = percentTone(item.window.percentRemaining);
		canvas.text(cx, y, mine ? "▸" : " ", { fg: accent(item.card.providerId), bold: true });
		canvas.text(cx + 2, y, formatReset(item.window.resetsAt, date, "relative", renderZone).padStart(6), { fg: activeTheme.info, bold: true });
		let x = cx + 11;
		const end = x + whoWidth;
		x = canvas.text(x, y, item.card.providerName, { fg: accent(item.card.providerId) }, end - x);
		canvas.text(x + 1, y, cardDisplayTitle(settings, item.card), { fg: mine ? activeTheme.fg : activeTheme.muted, bold: mine }, end - x - 1);
		const pctX = cx + cw - 4;
		canvas.text(end + 3, y, item.window.label, { fg: activeTheme.fg }, pctX - end - 5);
		canvas.text(pctX, y, formatPercent(displayPercent(item.window.percentRemaining, settings)).padStart(4), { fg: toneColor(tone) });
	});
}

/**
 * CLI command that resolves an empty or auth-failed card, if one applies.
 * @param {import("./layout.js").Card} card
 * @returns {{ lead: string, command: string } | null}
 */
export function actionHint(card) {
	if (card.status === "empty") return { lead: "Add one with", command: `qm ${card.providerId} add` };
	const error = card.account?.error ?? "";
	if (card.kind === "account" && card.status === "error" && /auth|401|403|expired|enroll|token|login/i.test(error)) {
		return { lead: "Sign in again with", command: `qm ${card.providerId} reauth ${card.account.label}` };
	}
	return null;
}

function heading(canvas, x, y, text) {
	canvas.text(x, y, text, { fg: activeTheme.faint, bold: true });
}

function drawDetail(canvas, view, cards, selected, x0, now, top = 1, bottom = canvas.rows - 1) {
	const settings = view.resolvedSettings;
	const width = canvas.cols - x0;
	canvas.fill(x0, top, width, bottom - top, { bg: activeTheme.bg });
	const pad = width >= 40 ? 3 : 1;
	const cx = x0 + pad;
	const cw = width - pad * 2;
	if (cw <= 0) return;
	const card = cards[selected];
	if (!card) {
		const message = view.loading ? `${spinner(now)} scanning accounts…` : "No visible accounts (press s for settings)";
		canvas.text(x0 + Math.max(0, Math.floor((width - cellWidth(message)) / 2)), top + Math.floor((bottom - top) / 2), message, { fg: activeTheme.muted });
		return;
	}
	const account = card.account;
	const date = new Date(now);
	let y = top + 1;
	const title = cardDisplayTitle(settings, card);
	let x = canvas.text(cx, y, card.providerName, { fg: accent(card.providerId), bold: true }, cw);
	if (title) x = canvas.text(x + 2, y, title, { fg: activeTheme.fg, bold: true }, cx + cw - x - 2);
	const position = view.sidebar || view.stacked ? "" : `‹ ${selected + 1}/${cards.length} ›`;
	const email = formatEmail(account?.email, settings);
	const right = [email, position].filter(Boolean).join("  ");
	if (right && x + cellWidth(right) + 2 <= cx + cw) textRight(canvas, cx + cw, y, right, { fg: activeTheme.muted });
	const rawPlan = effectivePlan(settings, card);
	const plan = settings.showPlan && rawPlan && !title.toLowerCase().replace(/\s+/g, "")
		.includes(rawPlan.toLowerCase().replace(/\s+/g, "")) ? rawPlan : "";
	const held = account?.heldUntil != null ? heldNote(account, now) : "";
	if (plan || held) {
		const px = plan ? canvas.text(cx, y + 1, plan.toUpperCase(), { fg: activeTheme.faint, bold: true }, cw) : cx;
		if (held && px + 2 + cellWidth(held) <= cx + cw) textRight(canvas, cx + cw, y + 1, held, { fg: activeTheme.warn });
		y += 1;
	}
	y += 2;
	for (let i = 0; i < cw; i++) canvas.put(cx + i, y, "─", 1, { fg: activeTheme.selection });
	y += 2;

	if (card.kind === "provider" || account.status !== "ok" || account.windows.length === 0) {
		const error = card.status === "error";
		const text = card.kind === "provider" ? card.message?.replace(/^error:\s*/, "") ?? ""
			: account.status === "loading" ? `${spinner(now)} loading quota…`
				: account.status === "error" ? account.error ?? "unknown error" : "no quota windows";
		if (error) {
			canvas.fill(cx, y, cw, 3, { bg: activeTheme.badBg });
			for (let row = 0; row < 3; row++) canvas.put(cx, y + row, "▌", 1, { fg: activeTheme.bad, bg: activeTheme.badBg });
			canvas.text(cx + 3, y + 1, `✕  ${text}`, { fg: activeTheme.bad, bold: true }, cw - 4);
		} else {
			canvas.text(cx, y, text, { fg: activeTheme.muted }, cw);
		}
		const hint = actionHint(card);
		if (hint) {
			const hy = y + (error ? 4 : 2);
			const hx = canvas.text(cx, hy, hint.lead, { fg: activeTheme.muted }, cw);
			canvas.text(hx + 1, hy, ` ${hint.command} `, { fg: activeTheme.fg, bg: activeTheme.chrome, bold: true }, cx + cw - hx - 1);
		}
		return;
	}

	const extras = account.extras;
	const detailsRows = extras.length ? extras.length + 4 : 0;
	heading(canvas, cx, y, settings.percentMode === "remaining" ? "REMAINING" : "LIMITS");
	y += 2;
	const available = bottom - y;
	const perWindow = windowRows(account.windows.length, available - detailsRows);
	for (const window of account.windows) {
		if (y >= bottom) break;
		const tone = percentTone(window.percentRemaining);
		const low = tone === "warn" || tone === "bad";
		const pct = formatPercent(displayPercent(window.percentRemaining, settings));
		const rel = formatReset(window.resetsAt, date, "relative", renderZone);
		const resetClock = formatReset(window.resetsAt, date, "clock", renderZone);
		const labelStyle = { fg: tone === "bad" ? activeTheme.bad : activeTheme.fg };
		const pctStyle = { fg: low ? activeTheme[tone] : activeTheme.fg, bold: low };
		if (perWindow === 1) {
			const labelWidth = Math.min(16, Math.max(...account.windows.map(w => cellWidth(w.label))));
			const tail = rel ? `  ${rel.padStart(6)}` : "";
			canvas.text(cx, y, window.label, labelStyle, labelWidth);
			const pctX = cx + cw - cellWidth(tail) - 4;
			canvas.text(pctX, y, pct.padStart(4), pctStyle);
			if (tail) canvas.text(pctX + 4, y, tail, { fg: activeTheme.muted });
			drawBar(canvas, cx + labelWidth + 2, y, pctX - 2 - (cx + labelWidth + 2), window.percentRemaining, view.color, undefined, settings);
			y += 1;
			continue;
		}
		canvas.text(cx, y, window.label, labelStyle, cw - 8);
		const pctX = textRight(canvas, cx + cw, y, pct, pctStyle);
		if (perWindow === 2 && rel) {
			const resetText = `Resets in ${rel}`;
			if (cx + cellWidth(window.label) + 4 + cellWidth(resetText) < pctX) textRight(canvas, pctX - 3, y, resetText, { fg: activeTheme.faint });
		}
		drawBar(canvas, cx, y + 1, cw, window.percentRemaining, view.color, undefined, settings);
		if (perWindow >= 3) {
			const rx = canvas.text(cx, y + 2, rel ? `Resets in ${rel}` : "No reset scheduled", { fg: activeTheme.muted }, cw);
			if (resetClock) canvas.text(rx, y + 2, `  ·  ${resetClock}`, { fg: activeTheme.faint }, cx + cw - rx);
			if (window.detail) textRight(canvas, cx + cw, y + 2, window.detail, { fg: activeTheme.faint });
		}
		y += perWindow;
	}
	if (detailsRows && bottom - y >= detailsRows) {
		y += perWindow === 4 ? 1 : 2;
		heading(canvas, cx, y, "DETAILS");
		y += 2;
		for (const extra of extras) {
			canvas.text(cx, y, extra.label || "—", { fg: activeTheme.muted }, Math.floor(cw / 2));
			textRight(canvas, cx + cw, y, formatExtraValue(extra.value, date), { fg: activeTheme.fg });
			y += 1;
		}
	}
	if (view.showUpNext && bottom - y >= UP_NEXT_MIN_ROWS) drawUpNext(canvas, cards, card, cx, cw, y + 1, bottom, now, settings);
}

/** Narrowest overview card; wider terminals fit more columns. */
export const GRID_MIN_CARD = 32;
/** Widest overview card; a few cards on a wide screen are centred. */
const GRID_MAX_CARD = 64;
const GRID_GAP_X = 2;
const GRID_GAP_Y = 1;

function gridFill(card, percent) {
	const tone = percentTone(percent);
	return tone === "warn" || tone === "bad" ? activeTheme[tone] : accent(card.providerId);
}

/**
 * Whether a remaining percentage displays as 100% used (the window is used up).
 * @param {number | null | undefined} percent
 * @returns {boolean}
 */
export function isExhausted(percent) {
	const used = usedPercent(percent);
	return used != null && Math.round(used) >= 100;
}

/**
 * Quota state of a loaded account: "out" when any window is used up, "low"
 * when one is in the bad tone, otherwise "healthy". Null when not loaded.
 * @param {import("./layout.js").Card} card
 * @returns {"out" | "low" | "healthy" | null}
 */
export function quotaState(card) {
	if (card.kind !== "account" || card.status !== "ok") return null;
	const windows = card.account.windows;
	if (windows.some(window => isExhausted(window.percentRemaining))) return "out";
	if (windows.some(window => percentTone(window.percentRemaining) === "bad")) return "low";
	return "healthy";
}

function backAt(card) {
	const times = card.account.windows
		.filter(window => isExhausted(window.percentRemaining))
		.map(window => Date.parse(window.resetsAt ?? ""))
		.filter(Number.isFinite);
	return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

/**
 * Fleet-wide groups for the overview's summary tiles.
 * @param {import("./layout.js").Card[]} cards
 * @param {number} now
 */
export function fleetStats(cards, now) {
	const accounts = cards.filter(card => card.kind === "account");
	const by = state => accounts.filter(card => quotaState(card) === state);
	return {
		accounts: accounts.length,
		healthy: by("healthy"),
		low: by("low"),
		out: by("out"),
		errors: cards.filter(card => card.status === "error").length,
		next: upcomingResets(cards, now)[0] ?? null,
	};
}

function accountNames(cards) {
	return cards.map(card => `${card.providerName} ${card.account.label}`.trim()).join(", ");
}

function drawSummary(canvas, cards, x, y, width, now) {
	const stats = fleetStats(cards, now);
	const date = new Date(now);
	const outNote = stats.out.length === 1 && backAt(stats.out[0])
		? `↻ ${formatReset(backAt(stats.out[0]), date, "relative", renderZone)} · ${accountNames(stats.out)}`
		: accountNames(stats.out);
	const tiles = [
		{ label: "ACCOUNTS", value: String(stats.accounts), fg: activeTheme.fg, rail: activeTheme.info },
		{ label: "HEALTHY", value: String(stats.healthy.length), fg: stats.healthy.length ? activeTheme.good : activeTheme.faint, rail: activeTheme.good },
		{ label: "RUNNING LOW", value: String(stats.low.length), fg: stats.low.length ? activeTheme.warn : activeTheme.faint, rail: activeTheme.warn,
			note: accountNames(stats.low) },
		{ label: "OUT OF QUOTA", value: String(stats.out.length), fg: stats.out.length ? activeTheme.bad : activeTheme.faint, rail: activeTheme.bad,
			note: outNote },
		{ label: "ERRORS", value: String(stats.errors), fg: stats.errors ? activeTheme.bad : activeTheme.faint, rail: activeTheme.bad },
	];
	if (stats.next) {
		const { card, window } = stats.next;
		tiles.push({
			label: "NEXT RESET", value: formatReset(window.resetsAt, date, "relative", renderZone),
			fg: activeTheme.info, rail: accent(card.providerId),
			note: `${card.providerName} ${card.account.label} · ${window.label}`,
		});
	}
	let count = tiles.length;
	while (count > 1 && Math.floor((width - (count - 1) * GRID_GAP_X) / count) < 14) count--;
	const tileWidth = Math.floor((width - (count - 1) * GRID_GAP_X) / count);
	tiles.slice(0, count).forEach((tile, i) => {
		const tx = x + i * (tileWidth + GRID_GAP_X);
		canvas.fill(tx, y, tileWidth, 2, { bg: activeTheme.panel });
		canvas.put(tx, y, "▎", 1, { fg: tile.rail, bg: activeTheme.panel });
		canvas.put(tx, y + 1, "▎", 1, { fg: tile.rail, bg: activeTheme.panel });
		canvas.text(tx + 2, y, tile.label, { fg: activeTheme.faint, bold: true }, tileWidth - 3);
		const vx = canvas.text(tx + 2, y + 1, tile.value, { fg: tile.fg, bold: true }, tileWidth - 3);
		const end = tx + tileWidth - 1;
		if (tile.note && vx + 3 < end) canvas.text(vx + 2, y + 1, tile.note, { fg: activeTheme.muted }, end - vx - 2);
	});
	return 2;
}

function hasWindows(card) {
	return card.kind === "account" && card.status === "ok" && card.account.windows.length > 0;
}

function gridContentRows(card, density) {
	if (hasWindows(card)) return card.account.windows.length * density;
	return actionHint(card) ? 2 : 1;
}

function drawGridCard(canvas, view, card, box, { selected, density, spacious, clipTop, clipBottom, now }) {
	const { x, y, w, h } = box;
	if (w < 8) return;
	const settings = view.resolvedSettings;
	const line = (ly, draw) => { if (ly >= clipTop && ly < clipBottom) draw(ly); };
	const tint = accent(card.providerId);
	const bg = selected ? activeTheme.chrome : activeTheme.panel;
	const frame = { fg: selected ? tint : activeTheme.border, bg, bold: selected };
	const right = x + w - 2;
	for (let row = 0; row < h; row++) line(y + row, ly => canvas.fill(x, ly, w, 1, { bg }));
	line(y, ly => {
		canvas.text(x, ly, `╭${"─".repeat(w - 2)}╮`, frame);
		let tx = canvas.text(x + 2, ly, " ● ", { fg: tint, bg });
		tx = canvas.text(tx, ly, card.providerName, { fg: tint, bg, bold: true }, right - tx - 1);
		const title = cardDisplayTitle(settings, card);
		if (title && tx + 3 < right) {
			tx = canvas.text(tx, ly, " ", { bg });
			tx = canvas.text(tx, ly, title, { fg: activeTheme.fg, bg, bold: true }, right - tx - 1);
		}
		tx = canvas.text(tx, ly, " ", { bg });
		const isHidden = isCardHidden(settings, card);
		const out = quotaState(card) === "out";
		const rawPlan = effectivePlan(settings, card);
		const showPlanBadge = settings.showPlan && rawPlan && !title.toLowerCase().replace(/\s+/g, "")
			.includes(rawPlan.toLowerCase().replace(/\s+/g, ""));
		const badge = isHidden ? " HIDDEN "
			: out ? " ✕ OUT "
				: showPlanBadge ? ` ${rawPlan.toUpperCase()} ` : "";
		if (badge && tx + 1 + cellWidth(badge) <= right) {
			const badgeStyle = isHidden ? { fg: activeTheme.ink, bg: activeTheme.warn, bold: true }
				: out ? { fg: activeTheme.ink, bg: activeTheme.bad, bold: true }
					: { fg: activeTheme.faint, bg, bold: true };
			textRight(canvas, right, ly, badge, badgeStyle);
		}
	});
	line(y + h - 1, ly => {
		canvas.text(x, ly, `╰${"─".repeat(w - 2)}╯`, frame);
		const held = card.account?.heldUntil != null ? ` ${heldNote(card.account, now)} ` : "";
		let left = x + 2;
		if (held) left = canvas.text(left, ly, held, { fg: activeTheme.warn, bg }, w - 4);
		const emailText = formatEmail(card.account?.email, settings);
		const email = emailText ? ` ${emailText} ` : "";
		if (email && left + cellWidth(email) + 2 <= right) textRight(canvas, right, ly, email, { fg: activeTheme.faint, bg });
	});
	for (let row = 1; row < h - 1; row++) {
		line(y + row, ly => {
			canvas.put(x, ly, "│", 1, frame);
			canvas.put(x + w - 1, ly, "│", 1, frame);
		});
	}
	const cx = x + 2;
	const cw = w - 4;
	let cy = y + 1 + (spacious ? 1 : 0);
	const account = card.account;
	if (!hasWindows(card)) {
		const text = card.kind === "provider" ? card.message?.replace(/^error:\s*/, "") || "No accounts"
			: card.status === "loading" ? `${spinner(now)} loading quota…`
				: card.status === "error" ? `✕ ${account.error ?? "unknown error"}` : "no quota windows";
		const error = card.status === "error";
		line(cy, ly => canvas.text(cx, ly, text, { fg: error ? activeTheme.bad : activeTheme.muted, bg, bold: error }, cw));
		const hint = actionHint(card);
		if (hint) line(cy + 1, ly => canvas.text(cx, ly, `→ ${hint.command}`, { fg: activeTheme.info, bg }, cw));
		return;
	}
	const date = new Date(now);
	const labelWidth = Math.min(14, Math.max(...account.windows.map(window => cellWidth(window.label))));
	for (const window of account.windows) {
		const tone = percentTone(window.percentRemaining);
		const low = tone === "warn" || tone === "bad";
		const pct = formatPercent(displayPercent(window.percentRemaining, settings)).padStart(4);
		const pctStyle = { fg: low ? activeTheme[tone] : tone === "none" ? activeTheme.faint : activeTheme.fg, bg, bold: true };
		const rel = formatWindowReset(window.resetsAt, date, settings);
		const fill = gridFill(card, window.percentRemaining);
		if (density === 2) {
			line(cy, ly => {
				canvas.text(cx, ly, window.label, { fg: activeTheme.fg, bg }, cw - 6);
				const px = textRight(canvas, cx + cw, ly, pct, pctStyle);
				const reset = rel ? `↻ ${rel}` : "";
				if (reset && cx + cellWidth(window.label) + 2 + cellWidth(reset) < px - 1) {
					textRight(canvas, px - 2, ly, reset, { fg: activeTheme.faint, bg });
				}
			});
			line(cy + 1, ly => drawBar(canvas, cx, ly, cw, window.percentRemaining, view.color, fill, settings));
			cy += 2;
			continue;
		}
		line(cy, ly => {
			const tail = rel && cw >= 34 ? ` ${rel.padStart(7)}` : "";
			canvas.text(cx, ly, window.label, { fg: activeTheme.fg, bg }, labelWidth);
			const px = cx + cw - cellWidth(tail) - 4;
			canvas.text(px, ly, pct, pctStyle);
			if (tail) canvas.text(px + 4, ly, tail, { fg: activeTheme.faint, bg });
			drawBar(canvas, cx + labelWidth + 1, ly, px - 1 - (cx + labelWidth + 1), window.percentRemaining, view.color, fill, settings);
		});
		cy += 1;
	}
}

/**
 * Compute overview grid geometry for a given width, height, and cards.
 */
function computeOverviewLayout(cards, width, available, densityPref = "auto") {
	const columns = Math.max(1, Math.min(cards.length || 1, Math.floor((width + GRID_GAP_X) / (GRID_MIN_CARD + GRID_GAP_X))));
	const cardWidth = Math.min(GRID_MAX_CARD, Math.floor((width - GRID_GAP_X * (columns - 1)) / columns));
	const gridWidth = cardWidth * columns + GRID_GAP_X * (columns - 1);
	const layoutFor = (density, spacious) => {
		const rows = [];
		for (let start = 0; start < cards.length; start += columns) {
			const content = Math.max(...cards.slice(start, start + columns).map(card => gridContentRows(card, density)));
			const at = rows.length ? rows.at(-1).at + rows.at(-1).height + GRID_GAP_Y : 0;
			rows.push({ at, height: 2 + (spacious ? 2 : 0) + content });
		}
		return { rows, density, spacious, total: rows.length ? rows.at(-1).at + rows.at(-1).height : 0 };
	};
	const candidates = densityPref === "compact"
		? [[1, false]]
		: densityPref === "cozy"
			? [[2, true], [2, false]]
			: [[2, true], [2, false], [1, true], [1, false]];
	const options = candidates.map(([density, spacious]) => layoutFor(density, spacious));
	const chosen = options.find(option => option.total <= available) ?? options.at(-1);
	return { columns, cardWidth, gridWidth, chosen };
}

function drawOverview(canvas, view, cards, selected, now, top = 1, bottom = canvas.rows - 1) {
	const settings = view.resolvedSettings;
	canvas.fill(0, top, canvas.cols, bottom - top, { bg: activeTheme.bg });
	const pad = canvas.cols >= 60 ? 2 : canvas.cols >= 20 ? 1 : 0;
	const width = canvas.cols - pad * 2;
	if (width <= 0 || bottom <= top) return 1;
	let y = top + (bottom - top >= 10 ? 1 : 0);
	if (!cards.length) {
		const message = view.loading ? `${spinner(now)} scanning accounts…` : "No visible accounts — press s for settings";
		canvas.text(pad + Math.max(0, Math.floor((width - cellWidth(message)) / 2)), top + Math.floor((bottom - top) / 2), message, { fg: activeTheme.muted });
		return 1;
	}
	const wantSummary = settings.showSummary === "always"
		? bottom - y >= 6 && width >= 40
		: settings.showSummary === "never"
			? false
			: bottom - y >= 14 && width >= 40;
	if (wantSummary) y += drawSummary(canvas, cards, pad, y, width, now) + 1;
	const available = bottom - y;
	const { columns, cardWidth, gridWidth, chosen } = computeOverviewLayout(cards, width, available, settings.cardDensity);
	const gx = pad + Math.max(0, Math.floor((width - gridWidth) / 2));
	const scrolls = chosen.total > available;
	const markers = scrolls && available >= 6;
	const gridTop = markers ? y + 1 : y;
	const gridBottom = markers ? bottom - 1 : bottom;
	const room = gridBottom - gridTop;
	let offset = 0;
	if (scrolls && selected >= 0) {
		const row = chosen.rows[Math.floor(selected / columns)];
		offset = Math.max(0, Math.min(row.at, row.at + row.height - room));
	}
	let above = 0;
	let below = 0;
	cards.forEach((card, index) => {
		const row = chosen.rows[Math.floor(index / columns)];
		if (row.at < offset) above++;
		if (row.at + row.height > offset + room) below++;
		const cy = gridTop + row.at - offset;
		if (cy >= gridBottom || cy + row.height <= gridTop) return;
		drawGridCard(canvas, view, card, { x: gx + (index % columns) * (cardWidth + GRID_GAP_X), y: cy, w: cardWidth, h: row.height }, {
			selected: !view.staticMode && index === selected, density: chosen.density, spacious: chosen.spacious,
			clipTop: gridTop, clipBottom: gridBottom, now,
		});
	});
	const marker = (my, text) => canvas.text(pad + Math.max(0, Math.floor((width - cellWidth(text)) / 2)), my, text, { fg: activeTheme.muted }, width);
	if (markers && above) marker(y, `▲ ${above} more`);
	if (markers && below) marker(bottom - 1, `▼ ${below} more`);
	return columns;
}

/**
 * Build the flat item list for the Accounts tab in the Settings modal:
 * provider toggles followed by individual account toggles.
 * @param {unknown} snapshot
 * @param {object} settings
 */
export function settingsAccountItems(snapshot, settings) {
	const cards = allCards(snapshot);
	const providers = [];
	const seenProviders = new Set();
	for (const card of cards) {
		if (!seenProviders.has(card.providerId)) {
			seenProviders.add(card.providerId);
			const count = cards.filter(c => c.providerId === card.providerId && c.kind === "account").length;
			providers.push({
				kind: "provider",
				providerId: card.providerId,
				providerName: card.providerName,
				count,
				hidden: (settings.hiddenProviders ?? []).includes(card.providerId.toLowerCase()),
			});
		}
	}
	const accounts = cards
		.filter(card => card.kind === "account")
		.map(card => ({
			kind: "account",
			key: card.key,
			providerId: card.providerId,
			providerName: card.providerName,
			label: card.account.label,
			status: card.status,
			hidden: isCardHidden(settings, card),
			providerHidden: (settings.hiddenProviders ?? []).includes(card.providerId.toLowerCase()),
		}));
	return [
		...accounts,
		...providers,
		{ kind: "action", id: "showAll", label: "Show all accounts & providers" },
	];
}

/**
 * Build the flat item list for the Preferences tab in the Settings modal.
 */
export function settingsPrefItems() {
	return [
		...SETTING_DEFS.map(def => ({ kind: "setting", def })),
		{ kind: "action", id: "reset", label: "Reset all settings to defaults" },
	];
}

function drawSettingsModal(canvas, view) {
	const settings = view.resolvedSettings;
	const tab = view.settingsTab === "prefs" ? "prefs" : "accounts";
	const items = tab === "accounts" ? settingsAccountItems(view.snapshot, settings) : settingsPrefItems();
	const cursor = Math.max(0, Math.min(items.length - 1, view.settingsCursor ?? 0));
	const w = Math.min(canvas.cols - 4, 74);
	const h = Math.min(canvas.rows - 2, Math.max(12, Math.min(24, items.length + 7)));
	if (w < 30 || h < 8) return;
	const x = Math.floor((canvas.cols - w) / 2);
	const y = Math.max(1, Math.floor((canvas.rows - h) / 2));
	const bg = activeTheme.chrome;
	const border = { fg: activeTheme.info, bg };
	canvas.fill(x, y, w, h, { bg });
	canvas.text(x, y, `╭${"─".repeat(w - 2)}╮`, border);
	canvas.text(x, y + h - 1, `╰${"─".repeat(w - 2)}╯`, border);
	for (let row = y + 1; row < y + h - 1; row++) {
		canvas.put(x, row, "│", 1, border);
		canvas.put(x + w - 1, row, "│", 1, border);
	}
	canvas.text(x + 2, y, " ⚙ Settings ", { fg: activeTheme.fg, bg, bold: true });
	textRight(canvas, x + w - 2, y, " Esc close ", { fg: activeTheme.faint, bg });

	// Section tab strip inside modal.
	const hiddenCount = hiddenAccountCount(view.snapshot, settings);
	const accLabel = hiddenCount > 0 ? ` Accounts (${hiddenCount} hidden) ` : " Accounts ";
	const prefLabel = " Preferences ";
	const tabY = y + 2;
	let tx = x + 3;
	tx = canvas.text(tx, tabY, accLabel, tab === "accounts"
		? { fg: activeTheme.ink, bg: activeTheme.brand, bold: true }
		: { fg: activeTheme.muted, bg: activeTheme.panel });
	tx += 1;
	canvas.text(tx, tabY, prefLabel, tab === "prefs"
		? { fg: activeTheme.ink, bg: activeTheme.brand, bold: true }
		: { fg: activeTheme.muted, bg: activeTheme.panel });
	textRight(canvas, x + w - 3, tabY, "Tab switch", { fg: activeTheme.faint, bg });
	for (let col = x + 2; col < x + w - 2; col++) canvas.put(col, tabY + 1, "─", 1, { fg: activeTheme.border, bg });

	const listTop = tabY + 2;
	const listBottom = y + h - 3;
	const visibleRows = Math.max(1, listBottom - listTop);
	const offset = Math.max(0, Math.min(items.length - visibleRows, cursor - Math.floor(visibleRows / 2)));
	const innerW = w - 6;

	items.slice(offset, offset + visibleRows).forEach((item, idx) => {
		const realIndex = offset + idx;
		const rowY = listTop + idx;
		const focused = realIndex === cursor;
		const rowBg = focused ? activeTheme.selection : bg;
		canvas.fill(x + 2, rowY, w - 4, 1, { bg: rowBg });
		const pointer = focused ? "▸" : " ";
		canvas.text(x + 3, rowY, pointer, { fg: activeTheme.brand, bg: rowBg, bold: true });

		if (tab === "accounts") {
			if (item.kind === "action") {
				canvas.text(x + 5, rowY, item.label, { fg: focused ? activeTheme.info : activeTheme.muted, bg: rowBg, bold: focused }, innerW - 2);
				return;
			}
			const checked = !item.hidden;
			const boxText = checked ? "[✓]" : "[ ]";
			const boxColor = checked ? activeTheme.good : activeTheme.faint;
			let rx = canvas.text(x + 5, rowY, boxText, { fg: boxColor, bg: rowBg, bold: checked });
			rx += 1;
			if (item.kind === "account") {
				const dot = item.status === "error" ? { ch: "✕", fg: activeTheme.bad } : { ch: "●", fg: accent(item.providerId) };
				rx = canvas.text(rx, rowY, dot.ch, { fg: dot.fg, bg: rowBg }) + 1;
				rx = canvas.text(rx, rowY, item.providerName, { fg: accent(item.providerId), bg: rowBg, bold: true }, 14) + 1;
				canvas.text(rx, rowY, item.label, { fg: checked ? activeTheme.fg : activeTheme.faint, bg: rowBg, bold: focused }, Math.max(4, x + w - 16 - rx));
				const tag = item.providerHidden ? "provider hidden" : checked ? "visible" : "hidden";
				textRight(canvas, x + w - 3, rowY, tag, { fg: checked ? activeTheme.good : activeTheme.warn, bg: rowBg });
			} else {
				rx = canvas.text(rx, rowY, "Provider:", { fg: activeTheme.faint, bg: rowBg }) + 1;
				canvas.text(rx, rowY, item.providerName, { fg: accent(item.providerId), bg: rowBg, bold: true }, 16);
				const tag = checked ? `${item.count} acct${item.count === 1 ? "" : "s"}` : "hidden";
				textRight(canvas, x + w - 3, rowY, tag, { fg: checked ? activeTheme.muted : activeTheme.warn, bg: rowBg });
			}
			return;
		}

		// Preferences tab
		if (item.kind === "action") {
			canvas.text(x + 5, rowY, item.label, { fg: focused ? activeTheme.bad : activeTheme.muted, bg: rowBg, bold: focused }, innerW - 2);
			return;
		}
		const { def } = item;
		const val = settings[def.key];
		canvas.text(x + 5, rowY, def.label, { fg: focused ? activeTheme.fg : activeTheme.muted, bg: rowBg, bold: focused }, 22);
		const formatted = def.format(val);
		const valueText = focused ? `‹ ${formatted} ›` : formatted;
		const valColor = def.type === "boolean"
			? (val ? activeTheme.good : activeTheme.faint)
			: focused ? activeTheme.brand : activeTheme.info;
		let vx = textRight(canvas, x + w - 3, rowY, valueText, { fg: valColor, bg: rowBg, bold: focused });
		if (def.key === "theme" && vx > x + 32) {
			const th = getTheme(val);
			const swatches = [th.accents.codex, th.accents.claude, th.accents.antigravity, th.brand];
			let sx = vx - swatches.length * 2 - 1;
			for (const color of swatches) {
				canvas.text(sx, rowY, "●", { fg: color, bg: rowBg });
				sx += 2;
			}
		}
	});

	// Description + footer bar inside modal.
	const activeItem = items[cursor];
	const desc = activeItem?.kind === "setting" ? activeItem.def.description
		: activeItem?.kind === "account" ? "Space / Enter to hide or show this account"
			: activeItem?.kind === "provider" ? "Space / Enter to hide or show this entire provider"
				: "Press Enter to apply";
	for (let col = x + 2; col < x + w - 2; col++) canvas.put(col, y + h - 3, "─", 1, { fg: activeTheme.border, bg });
	canvas.text(x + 3, y + h - 2, desc, { fg: activeTheme.faint, bg }, w - 28);
	textRight(canvas, x + w - 3, y + h - 2, "↑↓ move · Space/←→ change", { fg: activeTheme.muted, bg });
}

function drawHelp(canvas) {
	const keyWidth = Math.max(...HELP.map(([key]) => cellWidth(key)));
	const inner = Math.max(...HELP.map(([, what]) => cellWidth(what))) + keyWidth + 4;
	const w = Math.min(canvas.cols - 2, inner + 6);
	const h = Math.min(canvas.rows - 2, HELP.length + 4);
	if (w < 16 || h < 5) return;
	const x = Math.floor((canvas.cols - w) / 2);
	const y = Math.max(1, Math.floor((canvas.rows - h) / 2));
	const border = { fg: activeTheme.info, bg: activeTheme.chrome };
	canvas.fill(x, y, w, h, { bg: activeTheme.chrome });
	canvas.text(x, y, `╭${"─".repeat(w - 2)}╮`, border);
	canvas.text(x, y + h - 1, `╰${"─".repeat(w - 2)}╯`, border);
	for (let row = y + 1; row < y + h - 1; row++) {
		canvas.put(x, row, "│", 1, border);
		canvas.put(x + w - 1, row, "│", 1, border);
	}
	canvas.text(x + 2, y, " Keys ", { fg: activeTheme.fg, bg: activeTheme.chrome, bold: true });
	HELP.slice(0, h - 4).forEach(([key, what], i) => {
		canvas.text(x + 3, y + 2 + i, key, { fg: activeTheme.info, bold: true });
		canvas.text(x + 3 + keyWidth + 3, y + 2 + i, what, { fg: activeTheme.fg }, w - keyWidth - 9);
	});
}

const STACKED_DETAIL_MIN_ROWS = 10;

function stacked(view, cards, rows) {
	const accounts = cards.filter(card => card.kind === "account").length;
	return (view.providerFilter !== null || accounts === 1) && rows - 2 - 4 >= STACKED_DETAIL_MIN_ROWS;
}

/**
 * Render the whole watch screen.
 * @param {object} view
 * @param {{ cols: number, rows: number }} size
 * @param {{ now: number, color: boolean, timeZone?: string }} opts
 * @returns {{ lines: string[], cards: import("./layout.js").Card[], selected: number, columns: number }}
 */
export function renderShell(view, { cols, rows }, { now, color, timeZone = DEFAULT_TIME_ZONE }) {
	renderZone = timeZone;
	const settings = resolveSettings(view);
	activeTheme = getTheme(settings.theme);
	const canvas = new Canvas(cols, rows, color ? { fg: activeTheme.fg, bg: activeTheme.bg } : {});
	const ctxView = { ...view, settings, resolvedSettings: settings };
	const cards = tabCards(view.snapshot, ctxView);
	const hiddenCount = hiddenAccountCount(view.snapshot, settings);
	const selected = selectedIndex(cards, view.selected);
	if (rows <= 0 || cols <= 0) return { lines: [], cards, selected, columns: 1 };
	const showTop = settings.showTopBar !== false;
	const showBottom = settings.showFooter !== false && rows >= 2;
	const bodyTop = showTop ? 1 : 0;
	const bodyBottom = showBottom ? rows - 1 : rows;
	const sidebar = cols >= SIDEBAR_MIN_COLS && rows >= 6;
	const ctx = { ...ctxView, sidebar, color };
	let columns = 1;
	if (bodyBottom > bodyTop) {
		if (view.overview) {
			columns = drawOverview(canvas, ctx, cards, selected, now, bodyTop, bodyBottom);
		} else if (sidebar) {
			const width = Math.max(28, Math.min(40, Math.round(cols * 0.3)));
			drawSidebar(canvas, ctx, cards, selected, width, now, { top: bodyTop, bottom: bodyBottom });
			drawDetail(canvas, ctx, cards, selected, width + 1, now, bodyTop, bodyBottom);
		} else if (stacked(ctx, cards, rows)) {
			const listBottom = Math.min(bodyTop + 3 + sidebarRows(cards).length, bodyBottom - STACKED_DETAIL_MIN_ROWS);
			drawSidebar(canvas, ctx, cards, selected, cols, now, { mode: "stacked", top: bodyTop, bottom: listBottom });
			drawDetail(canvas, { ...ctx, stacked: true }, cards, selected, 0, now, listBottom, bodyBottom);
		} else {
			drawSidebar(canvas, ctx, cards, selected, cols, now, { mode: "overview", top: bodyTop, bottom: bodyBottom });
		}
	}
	if (showTop) drawTopBar(canvas, ctx, now);
	if (showBottom) drawStatusBar(canvas, ctx, cards, now, hiddenCount);
	if (rows >= 3 && view.showSettings) drawSettingsModal(canvas, ctx);
	else if (rows >= 3 && view.showHelp) drawHelp(canvas);
	return { lines: canvas.toLines(color), cards, selected, columns };
}

/**
 * Render a tight, auto-height one-shot overview dashboard matching the watch
 * Overview aesthetic (wordmark bar, horizontal rounded truecolor cards, status
 * footer) with zero wasted vertical whitespace.
 * @param {unknown} snapshot - display snapshot
 * @param {{ cols?: number, now?: number, color?: boolean, timeZone?: string,
 *   showEmail?: boolean, showHidden?: boolean, settings?: object, providerFilter?: string | null }} [opts]
 * @returns {string[]}
 */
export function renderStaticOverview(snapshot, opts = {}) {
	const cols = Math.max(24, Math.floor(opts.cols ?? 100));
	const now = opts.now ?? Date.now();
	const color = Boolean(opts.color);
	const timeZone = opts.timeZone ?? DEFAULT_TIME_ZONE;
	renderZone = timeZone;
	const settings = resolveSettings({ settings: opts.settings, showEmail: opts.showEmail });
	activeTheme = getTheme(settings.theme);

	const cards = visibleCards(snapshot, opts.providerFilter ?? null, {
		settings,
		showHidden: opts.showHidden,
	});
	const hiddenCount = hiddenAccountCount(snapshot, settings);
	const pad = cols >= 60 ? 2 : cols >= 20 ? 1 : 0;
	const width = Math.max(1, cols - pad * 2);
	const showTop = settings.showTopBar !== false;
	const showBottom = settings.showFooter !== false;
	const wantSummary = settings.showSummary === "always" && cards.length > 0 && width >= 40;
	const densityPref = settings.cardDensity === "compact" ? "compact" : "cozy";
	const { chosen } = computeOverviewLayout(cards, width, 999, densityPref);
	const cardAreaHeight = cards.length ? chosen.total : 3;
	const summaryHeight = wantSummary ? 3 : 0;
	// Top bar (1) + 1 breathing row + summary + cards + 1 breathing row + footer (1).
	const bodyHeight = 1 + summaryHeight + cardAreaHeight + 1;
	const rows = (showTop ? 1 : 0) + bodyHeight + (showBottom ? 1 : 0);

	const canvas = new Canvas(cols, rows, color ? { fg: activeTheme.fg, bg: activeTheme.bg } : {});
	const bodyTop = showTop ? 1 : 0;
	const bodyBottom = showBottom ? rows - 1 : rows;
	const view = {
		snapshot,
		providerFilter: opts.providerFilter ?? null,
		overview: true,
		staticMode: true,
		loading: false,
		error: null,
		lastUpdatedAt: snapshot?.generatedAt ?? new Date(now).toISOString(),
		nextRefreshAt: null,
		interval: settings.interval,
		showEmail: settings.emailDisplay === "full",
		showHidden: Boolean(opts.showHidden),
		settings,
		resolvedSettings: settings,
		color,
	};

	if (showTop) drawTopBar(canvas, view, now);
	canvas.fill(0, bodyTop, cols, bodyBottom - bodyTop, { bg: activeTheme.bg });
	let y = bodyTop + 1;
	if (!cards.length) {
		const msg = hiddenCount > 0
			? `All ${hiddenCount} account${hiddenCount === 1 ? "" : "s"} hidden — run qm --all or qm settings`
			: "No accounts configured — run qm <provider> add";
		canvas.text(pad + Math.max(0, Math.floor((width - cellWidth(msg)) / 2)), y + 1, msg, { fg: activeTheme.muted });
	} else {
		if (wantSummary) y += drawSummary(canvas, cards, pad, y, width, now) + 1;
		const { columns, cardWidth, gridWidth } = computeOverviewLayout(cards, width, bodyBottom - y, densityPref);
		const gx = pad + Math.max(0, Math.floor((width - gridWidth) / 2));
		cards.forEach((card, index) => {
			const row = chosen.rows[Math.floor(index / columns)];
			drawGridCard(canvas, view, card, {
				x: gx + (index % columns) * (cardWidth + GRID_GAP_X),
				y: y + row.at,
				w: cardWidth,
				h: row.height,
			}, {
				selected: false,
				density: chosen.density,
				spacious: chosen.spacious,
				clipTop: bodyTop,
				clipBottom: bodyBottom,
				now,
			});
		});
	}
	if (showBottom) drawStatusBar(canvas, view, cards, now, hiddenCount);
	return canvas.toLines(color);
}
