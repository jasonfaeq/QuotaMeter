/**
 * Full-screen watch shell: top bar with provider tabs, account sidebar,
 * selected-account detail pane, overview grid of every account, status bar,
 * and help modal. Pure: input is a
 * display snapshot plus view state; output is exactly `rows` lines of exactly
 * `cols` cells. Depends on ./canvas.js, ./layout.js, ./render.js, ./width.js.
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
} from "./render.js";
import { cellWidth } from "./width.js";

/** Night Owl truecolor theme. */
export const THEME = Object.freeze({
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
});
const ACCENTS = Object.freeze({
	codex: "#82aaff",
	claude: "#f78c6c",
	antigravity: "#7fdbca",
});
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
	["↑ ↓  j k", "select account"],
	["← →  h l", "switch tab · move in overview"],
	["1 – 4", "filter by provider"],
	["5  o", "overview of every account"],
	["Tab", "next tab"],
	["Enter", "open overview card"],
	["u", "show or hide upcoming resets"],
	["r", "refresh now"],
	["e", "show or mask email"],
	["+ −", "refresh interval ±15s"],
	["?", "close help"],
	["q", "quit"],
];
/** Time zone for the render in progress; set by `renderShell`, which is synchronous. */
let renderZone = DEFAULT_TIME_ZONE;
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
 * @param {string | undefined} providerId
 * @returns {string}
 */
function accent(providerId) {
	return ACCENTS[providerId] ?? THEME.info;
}

/**
 * @param {"good" | "warn" | "bad" | "none"} tone
 * @returns {string}
 */
function toneColor(tone) {
	// Healthy quota stays neutral; only warn/bad draw the eye.
	return tone === "none" ? THEME.faint : tone === "good" ? THEME.fg : THEME[tone];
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
 * Cards visible under the provider filter, in display order.
 * @param {unknown} snapshot - display snapshot
 * @param {string | null} providerFilter
 * @returns {import("./layout.js").Card[]}
 */
export function visibleCards(snapshot, providerFilter) {
	return buildCards(normalizeSnapshot(snapshot))
		.filter(card => !providerFilter || card.providerId === providerFilter);
}

/**
 * Cards for the active tab: the overview always shows every account.
 * @param {unknown} snapshot - display snapshot
 * @param {{ overview?: boolean, providerFilter: string | null }} view
 * @returns {import("./layout.js").Card[]}
 */
export function tabCards(snapshot, view) {
	return visibleCards(snapshot, view.overview ? null : view.providerFilter);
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
	// A vanished account (or a loading placeholder) keeps the selection on its provider.
	const provider = typeof key === "string" ? key.slice(0, key.indexOf(":")) : null;
	return Math.max(0, cards.findIndex(card => card.providerId === provider));
}

/**
 * Thin bar: a heavy line in a neutral tone over a dim track, half-cell precise.
 * The bar turns red only when quota is nearly gone; the percent carries warnings. Plain mode keeps "━"/"─" glyphs.
 */
function drawBar(canvas, x, y, width, percent, color, fill = percentTone(percent) === "bad" ? THEME.bad : THEME.fg) {
	if (width <= 0) return;
	const value = percent == null ? 0 : Math.min(100, Math.max(0, percent));
	const halves = Math.round((width * 2 * value) / 100);
	const full = Math.floor(halves / 2);
	for (let i = 0; i < width; i++) {
		if (i < full) canvas.put(x + i, y, "━", 1, { fg: fill });
		else if (i === full && halves % 2) canvas.put(x + i, y, "╸", 1, { fg: fill });
		else canvas.put(x + i, y, color ? "━" : "─", 1, { fg: THEME.track });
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

/** Rising gauge bars, dim to brand, that stand in for a logo. */
const WORDMARK_BARS = Object.freeze([
	["▂", "#5f6a5e"], ["▄", "#8a8062"], ["▆", "#bba275"], ["█", THEME.brand],
]);

/**
 * "▂▄▆█ quotameter": a filling quota gauge beside a two-weight name.
 * @returns {number} column after the wordmark
 */
function drawWordmark(canvas, x) {
	for (const [ch, fg] of WORDMARK_BARS) x = canvas.text(x, 0, ch, { fg, bg: THEME.chrome });
	x = canvas.text(x + 1, 0, "quota", { fg: THEME.fg, bg: THEME.chrome, bold: true });
	return canvas.text(x, 0, "meter", { fg: THEME.brand, bg: THEME.chrome, bold: true });
}

function drawTopBar(canvas, view, now) {
	const { cols } = canvas;
	canvas.fill(0, 0, cols, 1, { bg: THEME.chrome });
	let x = drawWordmark(canvas, 1);
	x = canvas.text(x + 1, 0, "│", { fg: THEME.border, bg: THEME.chrome }) + 1;
	const status = view.loading
		? { text: `${spinner(now)} refreshing `, fg: THEME.info }
		: view.error ? { text: "▲ stale ", fg: THEME.warn } : null;
	const statusWidth = status ? cellWidth(status.text) + 1 : 0;
	const activeId = view.overview ? OVERVIEW_TAB.id : view.providerFilter;
	const all = [...TABS, OVERVIEW_TAB];
	const tabs = all.map(tab => ({ ...tab, text: ` ${tab.name} ` }));
	// +2 for the divider before the overview tab.
	const tabsWidth = tabs.reduce((sum, tab) => sum + cellWidth(tab.text) + 1, 2);
	const active = all.find(tab => tab.id === activeId) ?? TABS[0];
	const shown = x + tabsWidth + statusWidth <= cols ? tabs : [{ ...active, text: ` ${active.name} ` }];
	for (const tab of shown) {
		const isActive = tab.id === activeId;
		if (tab === tabs.at(-1) && shown.length > 1) x = canvas.text(x, 0, "│", { fg: THEME.border, bg: THEME.chrome }) + 1;
		x = canvas.text(x, 0, tab.text, isActive
			? { fg: THEME.fg, bg: THEME.selection, bold: true }
			: { fg: THEME.muted, bg: THEME.chrome });
		x += 1;
	}
	if (status && x + statusWidth <= cols) textRight(canvas, cols, 0, status.text, { fg: status.fg, bg: THEME.chrome });
}

function drawStatusBar(canvas, view, cards, now) {
	const { cols } = canvas;
	const y = canvas.rows - 1;
	canvas.fill(0, y, cols, 1, { bg: THEME.chrome });
	const pill = view.loading ? { text: ` ${spinner(now)} SYNC `, fg: THEME.info }
		: view.error ? { text: " ▲ STALE ", fg: THEME.warn }
			: { text: " ● LIVE ", fg: THEME.good };
	const help = " ? help ";
	const helpX = cols - cellWidth(help);
	let x = canvas.text(0, y, pill.text, { fg: pill.fg, bg: THEME.chrome, bold: true });
	const accounts = cards.filter(card => card.kind === "account");
	const low = accounts.filter(card => quotaState(card) === "low").length;
	const out = accounts.filter(card => quotaState(card) === "out").length;
	const errors = cards.filter(card => card.status === "error").length;
	const segments = [];
	if (view.error) segments.push({ text: view.error, fg: THEME.warn });
	else if (view.lastUpdatedAt) segments.push({ text: `updated ${clock().format(new Date(view.lastUpdatedAt))}`, fg: THEME.fg });
	if (!view.loading && view.nextRefreshAt !== null) {
		segments.push({ text: `next ${duration(Math.max(0, Math.ceil((view.nextRefreshAt - now) / 1000)))}`, fg: THEME.muted });
	}
	segments.push({ text: `${accounts.length} account${accounts.length === 1 ? "" : "s"}`, fg: THEME.muted });
	if (out) segments.push({ text: `${out} out`, fg: THEME.bad });
	if (low) segments.push({ text: `${low} low`, fg: THEME.warn });
	if (errors) segments.push({ text: `${errors} error${errors === 1 ? "" : "s"}`, fg: THEME.bad });
	segments.push({ text: `every ${duration(view.interval)}`, fg: THEME.faint });
	for (const segment of segments) {
		const text = `${x > cellWidth(pill.text) ? " │ " : "  "}${segment.text}`;
		if (x + cellWidth(text) > helpX - 1) break;
		const sep = x > cellWidth(pill.text) ? " │ " : "  ";
		x = canvas.text(x, y, sep, { fg: THEME.border, bg: THEME.chrome });
		x = canvas.text(x, y, segment.text, { fg: segment.fg, bg: THEME.chrome });
	}
	if (helpX > x) canvas.text(canvas.text(helpX, y, " ?", { fg: THEME.fg, bg: THEME.chrome, bold: true }), y, " help ", { fg: THEME.muted, bg: THEME.chrome });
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
 * Percentages summarizing an account in the list. Claude shows total weekly
 * plus model-specific weekly limits (e.g. Fable); others show the lowest window.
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

/**
 * Account list. Beside the detail pane it is a selectable sidebar; on narrow
 * terminals it is a full-width read-only `overview`, or a `stacked` selectable
 * list ending at `bottom` with the detail pane beneath it.
 * @param {{ mode?: "sidebar" | "overview" | "stacked", bottom?: number }} [options]
 */
function drawSidebar(canvas, view, cards, selected, width, now, { mode = "sidebar", bottom = canvas.rows - 1 } = {}) {
	const top = 1;
	const full = mode !== "sidebar";
	canvas.fill(0, top, width, bottom - top, { bg: full ? THEME.bg : THEME.panel });
	if (!full) for (let y = top; y < bottom; y++) canvas.put(width, y, "│", 1, { fg: THEME.border, bg: THEME.panel });
	canvas.text(2, top + 1, "ACCOUNTS", { fg: THEME.muted, bold: true });
	textRight(canvas, width - 3, top + 1, String(cards.filter(card => card.kind === "account").length), { fg: THEME.faint });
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
		// Each provider is a raised block with an accent bar.
		const isSelected = row.kind === "item" && mode !== "overview" && row.index === selected;
		const bg = isSelected ? THEME.selection : THEME.chrome;
		canvas.fill(1, y, blockWidth, 1, { bg });
		canvas.put(1, y, "▎", 1, { fg: accent(card.providerId), bg });
		if (row.kind === "pad") return;
		if (row.kind === "group") {
			canvas.text(3, y, card.providerName.toUpperCase(), { fg: THEME.fg, bg, bold: true }, blockWidth - 4);
			return;
		}
		const status = card.status;
		const lowest = lowestPercent(card);
		const tone = percentTone(lowest);
		const glyph = status === "loading" ? { ch: spinner(now), fg: THEME.info }
			: status === "error" ? { ch: "✕", fg: THEME.bad }
				: card.kind === "provider" ? { ch: "○", fg: THEME.faint }
					: { ch: "●", fg: tone === "good" ? THEME.faint : toneColor(tone) };
		canvas.put(3, y, glyph.ch, 1, { fg: glyph.fg, bg });
		const label = card.account?.label || (status === "loading" ? "loading…"
			: card.status === "error" ? "unavailable" : "no accounts");
		let right = blockWidth - 1;
		if (card.kind === "account" && status === "ok") {
			// The headline percent keeps the right-aligned column; labelled
			// scoped limits (e.g. "fable 12%") sit to its left.
			const [head, ...scoped] = summaryPercents(card);
			right = textRight(canvas, right, y, formatPercent(head.percent).padStart(4), { fg: toneColor(percentTone(head.percent)), bg, bold: isSelected }) - 2;
			for (const entry of scoped) {
				right = textRight(canvas, right, y, formatPercent(entry.percent), { fg: toneColor(percentTone(entry.percent)), bg });
				right = textRight(canvas, right - 1, y, entry.label, { fg: THEME.faint, bg }) - 2;
			}
		}
		canvas.text(5, y, label, { fg: isSelected ? THEME.fg : THEME.muted, bg, bold: isSelected }, Math.max(0, right - 5 - 1));
	});
	if (hints) {
		canvas.text(2, bottom - 1, "↑↓", { fg: THEME.info, bold: true });
		canvas.text(5, bottom - 1, "select", { fg: THEME.faint });
		canvas.text(13, bottom - 1, "u", { fg: THEME.info, bold: true }, width - 14);
		canvas.text(15, bottom - 1, view.showUpNext ? "hide resets" : "resets", { fg: THEME.faint }, width - 16);
	}
}

/**
 * Pick lines per window so every window fits the pane: 4 (spacious), 3, 2, or 1.
 * @param {number} count
 * @param {number} height
 * @returns {1 | 2 | 3 | 4}
 */
function windowRows(count, height) {
	for (const rows of [4, 3, 2]) if (count * rows <= height) return rows;
	return 1;
}

/** Rows needed before the optional "Up next" section is drawn. */
const UP_NEXT_MIN_ROWS = 6;

/**
 * Upcoming resets across the visible accounts, soonest first.
 * @param {import("./layout.js").Card[]} cards
 * @param {number} now
 */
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

function drawUpNext(canvas, cards, selectedCard, cx, cw, top, bottom, now) {
	canvas.text(cx, top, "UP NEXT", { fg: THEME.faint, bold: true });
	const items = upcomingResets(cards, now);
	const date = new Date(now);
	const whoWidth = Math.min(28, Math.max(0, ...items.map(item =>
		cellWidth(`${item.card.providerName} ${item.card.account.label}`))));
	items.slice(0, Math.max(0, bottom - top - 2)).forEach((item, i) => {
		const y = top + 2 + i;
		const mine = item.card === selectedCard;
		const tone = percentTone(item.window.percentRemaining);
		canvas.text(cx, y, mine ? "▸" : " ", { fg: accent(item.card.providerId), bold: true });
		canvas.text(cx + 2, y, formatReset(item.window.resetsAt, date, "relative", renderZone).padStart(6), { fg: THEME.info, bold: true });
		let x = cx + 11;
		const end = x + whoWidth;
		x = canvas.text(x, y, item.card.providerName, { fg: accent(item.card.providerId) }, end - x);
		canvas.text(x + 1, y, item.card.account.label, { fg: mine ? THEME.fg : THEME.muted, bold: mine }, end - x - 1);
		const pctX = cx + cw - 4;
		canvas.text(end + 3, y, item.window.label, { fg: THEME.fg }, pctX - end - 5);
		canvas.text(pctX, y, formatPercent(item.window.percentRemaining).padStart(4), { fg: toneColor(tone) });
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

/**
 * Small-caps section heading.
 */
function heading(canvas, x, y, text) {
	canvas.text(x, y, text, { fg: THEME.faint, bold: true });
}

function drawDetail(canvas, view, cards, selected, x0, now, top = 1) {
	const bottom = canvas.rows - 1;
	const width = canvas.cols - x0;
	canvas.fill(x0, top, width, bottom - top, { bg: THEME.bg });
	const pad = width >= 40 ? 3 : 1;
	const cx = x0 + pad;
	const cw = width - pad * 2;
	if (cw <= 0) return;
	const card = cards[selected];
	if (!card) {
		const message = view.loading ? `${spinner(now)} scanning accounts…` : "No accounts";
		canvas.text(x0 + Math.max(0, Math.floor((width - cellWidth(message)) / 2)), top + Math.floor((bottom - top) / 2), message, { fg: THEME.muted });
		return;
	}
	const account = card.account;
	const date = new Date(now);
	let y = top + 1;
	// Header: provider and account; plan in small caps beneath; email right.
	let x = canvas.text(cx, y, card.providerName, { fg: accent(card.providerId), bold: true }, cw);
	if (account?.label) x = canvas.text(x + 2, y, account.label, { fg: THEME.fg, bold: true }, cx + cw - x - 2);
	const position = view.sidebar || view.stacked ? "" : `‹ ${selected + 1}/${cards.length} ›`;
	const email = account?.email ? (view.showEmail ? account.email : redactEmail(account.email)) : "";
	const right = [email, position].filter(Boolean).join("  ");
	if (right && x + cellWidth(right) + 2 <= cx + cw) textRight(canvas, cx + cw, y, right, { fg: THEME.muted });
	const plan = account?.plan && !account.label.toLowerCase().replace(/\s+/g, "")
		.includes(account.plan.toLowerCase().replace(/\s+/g, "")) ? account.plan : "";
	const held = account?.heldUntil != null ? heldNote(account, now) : "";
	if (plan || held) {
		const px = plan ? canvas.text(cx, y + 1, plan.toUpperCase(), { fg: THEME.faint, bold: true }, cw) : cx;
		if (held && px + 2 + cellWidth(held) <= cx + cw) textRight(canvas, cx + cw, y + 1, held, { fg: THEME.warn });
		y += 1;
	}
	y += 2;
	for (let i = 0; i < cw; i++) canvas.put(cx + i, y, "─", 1, { fg: THEME.selection });
	y += 2;

	if (card.kind === "provider" || account.status !== "ok" || account.windows.length === 0) {
		const error = card.status === "error";
		const text = card.kind === "provider" ? card.message?.replace(/^error:\s*/, "") ?? ""
			: account.status === "loading" ? `${spinner(now)} loading quota…`
				: account.status === "error" ? account.error ?? "unknown error" : "no quota windows";
		if (error) {
			canvas.fill(cx, y, cw, 3, { bg: THEME.badBg });
			for (let row = 0; row < 3; row++) canvas.put(cx, y + row, "▌", 1, { fg: THEME.bad, bg: THEME.badBg });
			canvas.text(cx + 3, y + 1, `✕  ${text}`, { fg: THEME.bad, bold: true }, cw - 4);
		} else {
			canvas.text(cx, y, text, { fg: THEME.muted }, cw);
		}
		const hint = actionHint(card);
		if (hint) {
			const hy = y + (error ? 4 : 2);
			const hx = canvas.text(cx, hy, hint.lead, { fg: THEME.muted }, cw);
			canvas.text(hx + 1, hy, ` ${hint.command} `, { fg: THEME.fg, bg: THEME.chrome, bold: true }, cx + cw - hx - 1);
		}
		return;
	}

	const extras = account.extras;
	const detailsRows = extras.length ? extras.length + 4 : 0;
	heading(canvas, cx, y, "LIMITS");
	y += 2;
	const available = bottom - y;
	const perWindow = windowRows(account.windows.length, available - detailsRows);
	for (const window of account.windows) {
		if (y >= bottom) break;
		const tone = percentTone(window.percentRemaining);
		const low = tone === "warn" || tone === "bad";
		const pct = formatPercent(window.percentRemaining);
		const rel = formatReset(window.resetsAt, date, "relative", renderZone);
		const resetClock = formatReset(window.resetsAt, date, "clock", renderZone);
		const labelStyle = { fg: tone === "bad" ? THEME.bad : THEME.fg };
		const pctStyle = { fg: low ? THEME[tone] : THEME.fg, bold: low };
		if (perWindow === 1) {
			const labelWidth = Math.min(16, Math.max(...account.windows.map(w => cellWidth(w.label))));
			const tail = rel ? `  ${rel.padStart(6)}` : "";
			canvas.text(cx, y, window.label, labelStyle, labelWidth);
			const pctX = cx + cw - cellWidth(tail) - 4;
			canvas.text(pctX, y, pct.padStart(4), pctStyle);
			if (tail) canvas.text(pctX + 4, y, tail, { fg: THEME.muted });
			drawBar(canvas, cx + labelWidth + 2, y, pctX - 2 - (cx + labelWidth + 2), window.percentRemaining, view.color);
			y += 1;
			continue;
		}
		canvas.text(cx, y, window.label, labelStyle, cw - 8);
		const pctX = textRight(canvas, cx + cw, y, pct, pctStyle);
		if (perWindow === 2 && rel) {
			const resetText = `Resets in ${rel}`;
			if (cx + cellWidth(window.label) + 4 + cellWidth(resetText) < pctX) textRight(canvas, pctX - 3, y, resetText, { fg: THEME.faint });
		}
		drawBar(canvas, cx, y + 1, cw, window.percentRemaining, view.color);
		if (perWindow >= 3) {
			const rx = canvas.text(cx, y + 2, rel ? `Resets in ${rel}` : "No reset scheduled", { fg: THEME.muted }, cw);
			if (resetClock) canvas.text(rx, y + 2, `  ·  ${resetClock}`, { fg: THEME.faint }, cx + cw - rx);
			if (window.detail) textRight(canvas, cx + cw, y + 2, window.detail, { fg: THEME.faint });
		}
		y += perWindow;
	}
	if (detailsRows && bottom - y >= detailsRows) {
		y += perWindow === 4 ? 1 : 2;
		heading(canvas, cx, y, "DETAILS");
		y += 2;
		for (const extra of extras) {
			canvas.text(cx, y, extra.label || "—", { fg: THEME.muted }, Math.floor(cw / 2));
			textRight(canvas, cx + cw, y, formatExtraValue(extra.value, date), { fg: THEME.fg });
			y += 1;
		}
	}
	if (view.showUpNext && bottom - y >= UP_NEXT_MIN_ROWS) drawUpNext(canvas, cards, card, cx, cw, y + 1, bottom, now);
}

/** Narrowest overview card; wider terminals fit more columns. */
export const GRID_MIN_CARD = 34;
/** Widest overview card; a few cards on a wide screen are centred. */
const GRID_MAX_CARD = 64;
const GRID_GAP_X = 2;
const GRID_GAP_Y = 1;

/**
 * Bar fill for the overview: the provider's accent while healthy, the tone
 * colour once quota runs low.
 */
function gridFill(card, percent) {
	const tone = percentTone(percent);
	return tone === "warn" || tone === "bad" ? THEME[tone] : accent(card.providerId);
}

/**
 * Whether a remaining percentage displays as 0% (the window is used up).
 * @param {number | null | undefined} percent
 * @returns {boolean}
 */
export function isExhausted(percent) {
	return percent != null && Number.isFinite(percent) && percent < 0.5;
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

/**
 * Latest reset among an account's used-up windows: when it is usable again.
 * @param {import("./layout.js").Card} card
 * @returns {string | null} ISO time
 */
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

/**
 * "Claude main" for one account, "Claude main, Codex work" for several.
 * @param {import("./layout.js").Card[]} cards
 */
function accountNames(cards) {
	return cards.map(card => `${card.providerName} ${card.account.label}`.trim()).join(", ");
}

/**
 * Summary tiles: a coloured rail, a small-caps label, and a bold value.
 * Tiles that do not fit are dropped from the right.
 * @returns {number} rows used
 */
function drawSummary(canvas, cards, x, y, width, now) {
	const stats = fleetStats(cards, now);
	const date = new Date(now);
	// One used-up account leads with when it is back; several are just listed.
	const outNote = stats.out.length === 1 && backAt(stats.out[0])
		? `↻ ${formatReset(backAt(stats.out[0]), date, "relative", renderZone)} · ${accountNames(stats.out)}`
		: accountNames(stats.out);
	const tiles = [
		{ label: "ACCOUNTS", value: String(stats.accounts), fg: THEME.fg, rail: THEME.info },
		{ label: "HEALTHY", value: String(stats.healthy.length), fg: stats.healthy.length ? THEME.good : THEME.faint, rail: THEME.good },
		{ label: "RUNNING LOW", value: String(stats.low.length), fg: stats.low.length ? THEME.warn : THEME.faint, rail: THEME.warn,
			note: accountNames(stats.low) },
		{ label: "OUT OF QUOTA", value: String(stats.out.length), fg: stats.out.length ? THEME.bad : THEME.faint, rail: THEME.bad,
			note: outNote },
		{ label: "ERRORS", value: String(stats.errors), fg: stats.errors ? THEME.bad : THEME.faint, rail: THEME.bad },
	];
	if (stats.next) {
		const { card, window } = stats.next;
		tiles.push({
			label: "NEXT RESET", value: formatReset(window.resetsAt, date, "relative", renderZone),
			fg: THEME.info, rail: accent(card.providerId),
			note: `${card.providerName} ${card.account.label} · ${window.label}`,
		});
	}
	let count = tiles.length;
	while (count > 1 && Math.floor((width - (count - 1) * GRID_GAP_X) / count) < 14) count--;
	const tileWidth = Math.floor((width - (count - 1) * GRID_GAP_X) / count);
	tiles.slice(0, count).forEach((tile, i) => {
		const tx = x + i * (tileWidth + GRID_GAP_X);
		canvas.fill(tx, y, tileWidth, 2, { bg: THEME.panel });
		canvas.put(tx, y, "▎", 1, { fg: tile.rail, bg: THEME.panel });
		canvas.put(tx, y + 1, "▎", 1, { fg: tile.rail, bg: THEME.panel });
		canvas.text(tx + 2, y, tile.label, { fg: THEME.faint, bold: true }, tileWidth - 3);
		const vx = canvas.text(tx + 2, y + 1, tile.value, { fg: tile.fg, bold: true }, tileWidth - 3);
		const end = tx + tileWidth - 1;
		if (tile.note && vx + 3 < end) canvas.text(vx + 2, y + 1, tile.note, { fg: THEME.muted }, end - vx - 2);
	});
	return 2;
}

/**
 * Whether a card shows quota windows (otherwise it shows a status message).
 * @param {import("./layout.js").Card} card
 */
function hasWindows(card) {
	return card.kind === "account" && card.status === "ok" && card.account.windows.length > 0;
}

/**
 * Content rows inside an overview card (between its borders).
 * @param {import("./layout.js").Card} card
 * @param {1 | 2} density - rows per window
 */
function gridContentRows(card, density) {
	if (hasWindows(card)) return card.account.windows.length * density;
	return actionHint(card) ? 2 : 1;
}

/**
 * One rounded overview card. The title rides the top border and the masked
 * email the bottom one; the selected card is raised with an accent frame.
 * Rows outside [clipTop, clipBottom) are not drawn.
 */
function drawGridCard(canvas, view, card, box, { selected, density, spacious, clipTop, clipBottom, now }) {
	const { x, y, w, h } = box;
	if (w < 8) return;
	const line = (ly, draw) => { if (ly >= clipTop && ly < clipBottom) draw(ly); };
	const tint = accent(card.providerId);
	const bg = selected ? THEME.chrome : THEME.panel;
	const frame = { fg: selected ? tint : THEME.border, bg, bold: selected };
	const right = x + w - 2;
	for (let row = 0; row < h; row++) line(y + row, ly => canvas.fill(x, ly, w, 1, { bg }));
	line(y, ly => {
		canvas.text(x, ly, `╭${"─".repeat(w - 2)}╮`, frame);
		let tx = canvas.text(x + 2, ly, " ● ", { fg: tint, bg });
		tx = canvas.text(tx, ly, card.providerName, { fg: tint, bg, bold: true }, right - tx - 1);
		const label = card.account?.label ?? "";
		if (label && tx + 3 < right) {
			tx = canvas.text(tx, ly, " ", { bg });
			tx = canvas.text(tx, ly, label, { fg: THEME.fg, bg, bold: true }, right - tx - 1);
		}
		tx = canvas.text(tx, ly, " ", { bg });
		// A used-up account is badged in place of its plan.
		const out = quotaState(card) === "out";
		const badge = out ? " ✕ OUT " : card.account?.plan ? ` ${card.account.plan.toUpperCase()} ` : "";
		if (badge && tx + 1 + cellWidth(badge) <= right) {
			textRight(canvas, right, ly, badge, out ? { fg: THEME.ink, bg: THEME.bad, bold: true } : { fg: THEME.faint, bg, bold: true });
		}
	});
	line(y + h - 1, ly => {
		canvas.text(x, ly, `╰${"─".repeat(w - 2)}╯`, frame);
		// A rate-limited account keeps its last data; say so on the left.
		const held = card.account?.heldUntil != null ? ` ${heldNote(card.account, now)} ` : "";
		let left = x + 2;
		if (held) left = canvas.text(left, ly, held, { fg: THEME.warn, bg }, w - 4);
		const email = card.account?.email ? ` ${view.showEmail ? card.account.email : redactEmail(card.account.email)} ` : "";
		if (email && left + cellWidth(email) + 2 <= right) textRight(canvas, right, ly, email, { fg: THEME.faint, bg });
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
		line(cy, ly => canvas.text(cx, ly, text, { fg: error ? THEME.bad : THEME.muted, bg, bold: error }, cw));
		const hint = actionHint(card);
		if (hint) line(cy + 1, ly => canvas.text(cx, ly, `→ ${hint.command}`, { fg: THEME.info, bg }, cw));
		return;
	}
	const date = new Date(now);
	const labelWidth = Math.min(14, Math.max(...account.windows.map(window => cellWidth(window.label))));
	for (const window of account.windows) {
		const tone = percentTone(window.percentRemaining);
		const low = tone === "warn" || tone === "bad";
		const pct = formatPercent(window.percentRemaining).padStart(4);
		const pctStyle = { fg: low ? THEME[tone] : tone === "none" ? THEME.faint : THEME.fg, bg, bold: true };
		const rel = formatReset(window.resetsAt, date, "relative", renderZone);
		const fill = gridFill(card, window.percentRemaining);
		if (density === 2) {
			line(cy, ly => {
				canvas.text(cx, ly, window.label, { fg: THEME.fg, bg }, cw - 6);
				const px = textRight(canvas, cx + cw, ly, pct, pctStyle);
				const reset = rel ? `↻ ${rel}` : "";
				if (reset && cx + cellWidth(window.label) + 2 + cellWidth(reset) < px - 1) {
					textRight(canvas, px - 2, ly, reset, { fg: THEME.faint, bg });
				}
			});
			line(cy + 1, ly => drawBar(canvas, cx, ly, cw, window.percentRemaining, view.color, fill));
			cy += 2;
			continue;
		}
		line(cy, ly => {
			const tail = rel && cw >= 34 ? ` ${rel.padStart(7)}` : "";
			canvas.text(cx, ly, window.label, { fg: THEME.fg, bg }, labelWidth);
			const px = cx + cw - cellWidth(tail) - 4;
			canvas.text(px, ly, pct, pctStyle);
			if (tail) canvas.text(px + 4, ly, tail, { fg: THEME.faint, bg });
			drawBar(canvas, cx + labelWidth + 1, ly, px - 1 - (cx + labelWidth + 1), window.percentRemaining, view.color, fill);
		});
		cy += 1;
	}
}

/**
 * Overview tab: summary tiles over a responsive grid of account cards.
 * Picks the roomiest density that fits, then scrolls to keep the selected
 * card's row in view.
 * @returns {number} grid columns, for row-wise keyboard movement
 */
function drawOverview(canvas, view, cards, selected, now) {
	const top = 1;
	const bottom = canvas.rows - 1;
	canvas.fill(0, top, canvas.cols, bottom - top, { bg: THEME.bg });
	const pad = canvas.cols >= 60 ? 2 : canvas.cols >= 20 ? 1 : 0;
	const width = canvas.cols - pad * 2;
	if (width <= 0 || bottom <= top) return 1;
	let y = top + (bottom - top >= 10 ? 1 : 0);
	if (!cards.length) {
		const message = view.loading ? `${spinner(now)} scanning accounts…` : "No accounts";
		canvas.text(pad + Math.max(0, Math.floor((width - cellWidth(message)) / 2)), top + Math.floor((bottom - top) / 2), message, { fg: THEME.muted });
		return 1;
	}
	if (bottom - y >= 14 && width >= 40) y += drawSummary(canvas, cards, pad, y, width, now) + 1;
	const columns = Math.max(1, Math.min(cards.length, Math.floor((width + GRID_GAP_X) / (GRID_MIN_CARD + GRID_GAP_X))));
	const cardWidth = Math.min(GRID_MAX_CARD, Math.floor((width - GRID_GAP_X * (columns - 1)) / columns));
	const gridWidth = cardWidth * columns + GRID_GAP_X * (columns - 1);
	const gx = pad + Math.max(0, Math.floor((width - gridWidth) / 2));
	const available = bottom - y;
	const layout = (density, spacious) => {
		const rows = [];
		for (let start = 0; start < cards.length; start += columns) {
			const content = Math.max(...cards.slice(start, start + columns).map(card => gridContentRows(card, density)));
			const at = rows.length ? rows.at(-1).at + rows.at(-1).height + GRID_GAP_Y : 0;
			rows.push({ at, height: 2 + (spacious ? 2 : 0) + content });
		}
		return { rows, density, spacious, total: rows.at(-1).at + rows.at(-1).height };
	};
	const options = [[2, true], [2, false], [1, true], [1, false]].map(([density, spacious]) => layout(density, spacious));
	const chosen = options.find(option => option.total <= available) ?? options.at(-1);
	// When the grid scrolls, reserve a row above and below for "more" markers.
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
			selected: index === selected, density: chosen.density, spacious: chosen.spacious,
			clipTop: gridTop, clipBottom: gridBottom, now,
		});
	});
	const marker = (my, text) => canvas.text(pad + Math.max(0, Math.floor((width - cellWidth(text)) / 2)), my, text, { fg: THEME.muted }, width);
	if (markers && above) marker(y, `▲ ${above} more`);
	if (markers && below) marker(bottom - 1, `▼ ${below} more`);
	return columns;
}

function drawHelp(canvas) {
	const keyWidth = Math.max(...HELP.map(([key]) => cellWidth(key)));
	const inner = Math.max(...HELP.map(([, what]) => cellWidth(what))) + keyWidth + 4;
	const w = Math.min(canvas.cols - 2, inner + 6);
	const h = Math.min(canvas.rows - 2, HELP.length + 4);
	if (w < 16 || h < 5) return;
	const x = Math.floor((canvas.cols - w) / 2);
	const y = Math.max(1, Math.floor((canvas.rows - h) / 2));
	const border = { fg: THEME.info, bg: THEME.chrome };
	canvas.fill(x, y, w, h, { bg: THEME.chrome });
	canvas.text(x, y, `╭${"─".repeat(w - 2)}╮`, border);
	canvas.text(x, y + h - 1, `╰${"─".repeat(w - 2)}╯`, border);
	for (let row = y + 1; row < y + h - 1; row++) {
		canvas.put(x, row, "│", 1, border);
		canvas.put(x + w - 1, row, "│", 1, border);
	}
	canvas.text(x + 2, y, " Keys ", { fg: THEME.fg, bg: THEME.chrome, bold: true });
	HELP.slice(0, h - 4).forEach(([key, what], i) => {
		canvas.text(x + 3, y + 2 + i, key, { fg: THEME.info, bold: true });
		canvas.text(x + 3 + keyWidth + 3, y + 2 + i, what, { fg: THEME.fg }, w - keyWidth - 9);
	});
}

/** Rows the stacked detail pane needs before narrow views switch to it. */
const STACKED_DETAIL_MIN_ROWS = 10;

/**
 * Narrow terminals stack the list above the selected account's detail once the
 * view is focused on one provider or one account and there is room for both.
 */
function stacked(view, cards, rows) {
	const accounts = cards.filter(card => card.kind === "account").length;
	return (view.providerFilter !== null || accounts === 1) && rows - 2 - 4 >= STACKED_DETAIL_MIN_ROWS;
}

/**
 * Render the whole watch screen.
 * @param {{ snapshot: unknown, providerFilter: string | null, selected: string | null,
 *   showEmail: boolean, showHelp: boolean, loading: boolean, error: string | null,
 *   lastUpdatedAt: string | null, nextRefreshAt: number | null, interval: number,
 *   overview?: boolean }} view
 * @param {{ cols: number, rows: number }} size
 * @param {{ now: number, color: boolean, timeZone?: string }} opts
 * @returns {{ lines: string[], cards: import("./layout.js").Card[], selected: number, columns: number }}
 */
export function renderShell(view, { cols, rows }, { now, color, timeZone = DEFAULT_TIME_ZONE }) {
	renderZone = timeZone;
	const canvas = new Canvas(cols, rows, color ? { fg: THEME.fg, bg: THEME.bg } : {});
	const cards = tabCards(view.snapshot, view);
	const selected = selectedIndex(cards, view.selected);
	if (rows <= 0 || cols <= 0) return { lines: [], cards, selected, columns: 1 };
	const sidebar = cols >= SIDEBAR_MIN_COLS && rows >= 6;
	const ctx = { ...view, sidebar, color };
	let columns = 1;
	if (rows >= 3) {
		if (view.overview) {
			columns = drawOverview(canvas, ctx, cards, selected, now);
		} else if (sidebar) {
			const width = Math.max(28, Math.min(40, Math.round(cols * 0.3)));
			drawSidebar(canvas, ctx, cards, selected, width, now);
			drawDetail(canvas, ctx, cards, selected, width + 1, now);
		} else if (stacked(ctx, cards, rows)) {
			// Header (3) + list rows; the detail pane takes what remains.
			const listBottom = Math.min(1 + 3 + sidebarRows(cards).length, rows - 1 - STACKED_DETAIL_MIN_ROWS);
			drawSidebar(canvas, ctx, cards, selected, cols, now, { mode: "stacked", bottom: listBottom });
			drawDetail(canvas, { ...ctx, stacked: true }, cards, selected, 0, now, listBottom);
		} else {
			drawSidebar(canvas, ctx, cards, selected, cols, now, { mode: "overview" });
		}
	}
	// Chrome is drawn after the body so scrolled content never covers it.
	drawTopBar(canvas, ctx, now);
	if (rows >= 2) drawStatusBar(canvas, ctx, cards, now);
	if (rows >= 3 && view.showHelp) drawHelp(canvas);
	return { lines: canvas.toLines(color), cards, selected, columns };
}
