import { createTerminal } from "./terminal.js";
import {
	TAB_ORDER,
	renderShell,
	selectedIndex,
	settingsAccountItems,
	settingsPrefItems,
	tabCards,
} from "./shell.js";
import { toDisplaySnapshot } from "../snapshot.js";
import { localTimeZone } from "./render.js";
import {
	DEFAULT_SETTINGS,
	cycleSetting,
	normalizeSettings,
	setAccountHidden,
	setProviderHidden,
} from "../settings.js";

/** Seconds between automatic refreshes; `r` refreshes immediately. */
export const DEFAULT_INTERVAL = 30;

/** Initial watch state. Keep completed and successful timestamps distinct. */
export function createAppState({
	providers = [],
	interval,
	showEmail,
	settings,
	openSettings = false,
	showHidden = false,
} = {}) {
	const hasSettings = settings != null;
	const resolved = normalizeSettings(settings ?? {});
	const effectiveInterval = Math.max(15, interval ?? (hasSettings ? resolved.interval : DEFAULT_INTERVAL));
	const effectiveShowEmail = showEmail ?? (hasSettings ? resolved.emailDisplay === "full" : false);
	return {
		snapshot: { schemaVersion: 1, generatedAt: null,
			providers: providers.map(({ id, name }) => ({ id, name, loading: true, accounts: [] })) },
		loading: false, lastUpdatedAt: null, lastSuccessfulAt: null, nextRefreshAt: null,
		error: null, scroll: 0, showEmail: effectiveShowEmail, providerFilter: null,
		showHelp: false, showSettings: Boolean(openSettings), settingsTab: "accounts",
		settingsCursor: 0, showHidden: Boolean(showHidden),
		selected: null, showUpNext: false,
		overview: hasSettings ? resolved.defaultView !== "detail" : false,
		gridColumns: 1, held: [],
		interval: effectiveInterval,
		settings: resolved,
	};
}

/** Apply one completed scan; individual account errors do not mark the scan stale. */
export function completeScan(state, snapshot, now) {
	applySnapshot(state, state.snapshot, snapshot, now);
	state.loading = false;
	state.error = null;
	state.lastUpdatedAt = snapshot.generatedAt ?? new Date(now).toISOString();
	if (snapshot.providers?.some(provider => provider.accounts?.some(account => account.status === "ok"))) {
		state.lastSuccessfulAt = state.lastUpdatedAt;
	}
	state.nextRefreshAt = now + state.interval * 1000;
}

/**
 * Overlay an in-progress scan on the previous completed snapshot so a refresh
 * never blanks the screen: accounts still loading keep their last data, and
 * providers not yet discovered keep their previous accounts.
 */
export function mergeProgress(previous, partial) {
	if (!previous?.providers?.length || !Array.isArray(partial?.providers)) return partial;
	const before = new Map(previous.providers.map(provider => [provider.id, provider]));
	return { ...partial, providers: partial.providers.map(provider => {
		const old = before.get(provider.id);
		if (!old) return provider;
		const accounts = provider.accounts ?? [];
		if (provider.loading && !provider.error && !accounts.length) return { ...old, loading: true };
		const oldAccounts = new Map((old.accounts ?? []).map(account => [account.label, account]));
		return { ...provider, accounts: accounts.map(account => account.status === "loading"
			&& oldAccounts.has(account.label) ? oldAccounts.get(account.label) : account) };
	}) };
}

const RATE_LIMITED = /Rate limited; retry in (\d+) seconds?/;

/**
 * Keep showing an account's last good data while its provider rate-limits
 * reads, instead of replacing the card with the error.
 */
export function holdRateLimited(previous, snapshot, now) {
	const held = [];
	if (!previous?.providers?.length || !Array.isArray(snapshot?.providers)) return { snapshot, held };
	const before = new Map(previous.providers.map(provider => [provider.id, provider]));
	const providers = snapshot.providers.map((provider, providerIndex) => {
		const good = new Map((before.get(provider.id)?.accounts ?? [])
			.filter(account => account.status === "ok" && !account.error)
			.map(account => [account.label, account]));
		return { ...provider, accounts: (provider.accounts ?? []).map((account, accountIndex) => {
			const match = RATE_LIMITED.exec(account.status === "error" ? account.error ?? "" : "");
			const kept = good.get(account.label);
			if (!match || !kept) return account;
			held.push({ provider: providerIndex, account: accountIndex, until: now + Number(match[1]) * 1000 });
			return kept;
		}) };
	});
	return { snapshot: { ...snapshot, providers }, held };
}

function applySnapshot(state, previous, snapshot, now) {
	const result = holdRateLimited(previous, snapshot, now);
	state.snapshot = result.snapshot;
	state.held = result.held;
}

function displaySnapshot(state) {
	const reveal = state.showEmail || state.settings?.emailDisplay === "full";
	const source = toDisplaySnapshot(state.snapshot, { showEmail: reveal });
	for (const { provider, account, until } of state.held ?? []) {
		const target = source.providers[provider]?.accounts[account];
		if (target) target.heldUntil = until;
	}
	return { ...source, providers: source.providers
		.map(provider => state.loading && state.lastUpdatedAt === null && !provider.error
			&& !provider.accounts.length && state.snapshot.complete !== true ? { ...provider, accounts: [{
				label: "", email: null, plan: null, status: "loading", windows: [],
			}] } : provider) };
}

/**
 * Move the account selection by `delta`, clamped to the visible accounts.
 * @param {object} state
 * @param {number} delta
 */
export function moveSelection(state, delta) {
	const cards = tabCards(displaySnapshot(state), state);
	if (!cards.length) return;
	const index = selectedIndex(cards, state.selected);
	state.selected = cards[Math.min(cards.length - 1, Math.max(0, index + delta))].key;
}

/**
 * Switch to a tab: a provider filter (`null` for all) or "overview".
 * @param {object} state
 * @param {string | null} tab
 */
export function selectTab(state, tab) {
	state.overview = tab === "overview";
	if (!state.overview) {
		if (state.providerFilter !== tab) state.selected = null;
		state.providerFilter = tab;
	}
}

/**
 * Cycle tabs in top-bar order.
 * @param {object} state
 * @param {number} delta
 */
export function cycleTab(state, delta) {
	const current = state.overview ? "overview" : state.providerFilter;
	const index = Math.max(0, TAB_ORDER.indexOf(current));
	selectTab(state, TAB_ORDER[(index + delta + TAB_ORDER.length) % TAB_ORDER.length]);
}

/**
 * Apply one navigation key.
 * @param {object} state
 * @param {string} action
 * @param {number} page
 */
export function navigate(state, action, page) {
	const step = state.overview ? Math.max(1, state.gridColumns) : 1;
	if (action === "up") moveSelection(state, -step);
	if (action === "down") moveSelection(state, step);
	if (action === "pageUp") moveSelection(state, -Math.max(page, step));
	if (action === "pageDown") moveSelection(state, Math.max(page, step));
	if (action === "left") state.overview ? moveSelection(state, -1) : cycleTab(state, -1);
	if (action === "right") state.overview ? moveSelection(state, 1) : cycleTab(state, 1);
	if (action === "nextTab") cycleTab(state, 1);
	if (action === "prevTab") cycleTab(state, -1);
	if (action === "open" && state.overview) {
		state.overview = false;
		state.providerFilter = null;
	}
}

/**
 * Apply an updated Settings object to app state and persist via `onSave`.
 */
function commitSettings(state, next, onSave, now) {
	const normalized = normalizeSettings(next);
	state.settings = normalized;
	state.showEmail = normalized.emailDisplay === "full";
	if (state.interval !== normalized.interval) {
		state.interval = Math.max(15, normalized.interval);
		if (now != null) state.nextRefreshAt = now + state.interval * 1000;
	}
	if (typeof onSave === "function") {
		try { onSave(normalized); } catch { /* Persistence failure must not crash the TUI. */ }
	}
}

/**
 * Handle one keypress action while the Settings modal is open.
 * Pure against injected `onSave` so it can be unit-tested offline.
 * @param {object} state
 * @param {string} action
 * @param {{ onSave?: (settings: object) => void, now?: number }} [opts]
 * @returns {boolean} true if the action was consumed
 */
export function handleSettingsAction(state, action, { onSave, now } = {}) {
	if (!state.showSettings) return false;
	if (action === "escape" || action === "settings") {
		state.showSettings = false;
		return true;
	}
	if (action === "nextTab" || action === "prevTab") {
		state.settingsTab = state.settingsTab === "accounts" ? "prefs" : "accounts";
		state.settingsCursor = 0;
		return true;
	}
	const snap = displaySnapshot(state);
	const items = state.settingsTab === "accounts"
		? settingsAccountItems(snap, state.settings)
		: settingsPrefItems();
	if (!items.length) return true;
	state.settingsCursor = Math.max(0, Math.min(items.length - 1, state.settingsCursor));
	if (action === "up") {
		state.settingsCursor = (state.settingsCursor - 1 + items.length) % items.length;
		return true;
	}
	if (action === "down") {
		state.settingsCursor = (state.settingsCursor + 1) % items.length;
		return true;
	}
	if (action === "pageUp") {
		state.settingsCursor = Math.max(0, state.settingsCursor - 5);
		return true;
	}
	if (action === "pageDown") {
		state.settingsCursor = Math.min(items.length - 1, state.settingsCursor + 5);
		return true;
	}
	const active = items[state.settingsCursor];
	if (["toggle", "open", "right", "left"].includes(action) && active) {
		const delta = action === "left" ? -1 : 1;
		if (active.kind === "account") {
			commitSettings(state, setAccountHidden(state.settings, active.key), onSave, now);
		} else if (active.kind === "provider") {
			commitSettings(state, setProviderHidden(state.settings, active.providerId), onSave, now);
		} else if (active.kind === "setting") {
			commitSettings(state, cycleSetting(state.settings, active.def.key, delta), onSave, now);
		} else if (active.kind === "action") {
			if (active.id === "showAll") {
				commitSettings(state, { ...state.settings, hiddenAccounts: [], hiddenProviders: [] }, onSave, now);
			} else if (active.id === "reset") {
				commitSettings(state, DEFAULT_SETTINGS, onSave, now);
			}
		}
		return true;
	}
	return true;
}

/** Render a bounded full frame: exactly `rows` lines of at most `cols` cells. */
export function renderFrame(state, { cols, rows }, { now = Date.now(), color = false, timeZone } = {}) {
	cols = Math.max(0, Math.floor(cols));
	rows = Math.max(0, Math.floor(rows));
	if (!rows || !cols) return [];
	const result = renderShell({ ...state, snapshot: displaySnapshot(state) }, { cols, rows }, { now, color, timeZone });
	if (result.selected >= 0) state.selected = result.cards[result.selected].key;
	state.gridColumns = result.columns;
	return result.lines;
}

/**
 * Run a full-screen session. Return false when either stream is not a TTY.
 * The caller owns loading defaults, so this layer never accesses credentials.
 */
export async function runWatch({
	providers,
	loadSnapshot,
	interval,
	showEmail,
	color = false,
	labelFilter,
	settings,
	onSaveSettings,
	openSettings = false,
	showHidden = false,
	terminalFactory = createTerminal,
	now = Date.now,
} = {}) {
	const state = createAppState({ providers, interval, showEmail, settings, openSettings, showHidden });
	let closed = false;
	let pendingFrame = null;
	let inFlight = null;
	let timer = null;
	let resolveDone;
	const done = new Promise(resolve => { resolveDone = resolve; });
	const draw = () => {
		if (closed || pendingFrame !== null) return;
		pendingFrame = setImmediate(() => {
			pendingFrame = null;
			if (!closed) terminal.write(renderFrame(state, terminal.size, { now: now(), color, timeZone: localTimeZone() }));
		});
	};
	const finish = () => {
		if (closed) return;
		closed = true;
		clearInterval(timer);
		if (pendingFrame !== null) clearImmediate(pendingFrame);
		terminal.stop();
		resolveDone();
	};
	const refresh = () => {
		if (closed || inFlight) return inFlight;
		const previous = state.snapshot;
		const previousHeld = state.held;
		state.loading = true;
		draw();
		inFlight = (async () => {
			try {
				await Promise.resolve();
				const snapshot = await loadSnapshot({ providers, labelFilter, onProgress(partial) {
					if (!closed) { applySnapshot(state, previous, mergeProgress(previous, partial), now()); draw(); }
				} });
				if (!closed) completeScan(state, snapshot, now());
			} catch {
				if (!closed) {
					state.snapshot = previous;
					state.held = previousHeld;
					state.loading = false;
					state.error = "Quota unavailable; retry with r";
					state.nextRefreshAt = now() + state.interval * 1000;
				}
			} finally { inFlight = null; draw(); }
		})();
		return inFlight;
	};
	const terminal = terminalFactory({ onResize: draw, onExit: finish, onAction(action) {
		const page = Math.max(1, Math.floor((terminal.size.rows - 2) / 2));
		if (action === "quit") return finish();
		if (state.showSettings) {
			handleSettingsAction(state, action, { onSave: onSaveSettings, now: now() });
			draw();
			return;
		}
		if (action === "escape") {
			if (state.showHelp) { state.showHelp = false; draw(); }
			return;
		}
		if (action === "settings") {
			state.showHelp = false;
			state.showSettings = true;
			state.settingsCursor = 0;
			draw();
			return;
		}
		if (action === "refresh") { refresh(); return; }
		if (action === "email") {
			const next = cycleSetting(state.settings, "emailDisplay", 1);
			commitSettings(state, next, onSaveSettings, now());
		}
		if (action === "cycleTheme") {
			commitSettings(state, cycleSetting(state.settings, "theme", 1), onSaveSettings, now());
		}
		if (action === "hide" && state.selected && state.selected.includes(":") && !state.selected.endsWith(":")) {
			commitSettings(state, setAccountHidden(state.settings, state.selected), onSaveSettings, now());
		}
		if (action === "showHidden") state.showHidden = !state.showHidden;
		if (action === "help") state.showHelp = !state.showHelp;
		if (action === "upnext") state.showUpNext = !state.showUpNext;
		navigate(state, action, page);
		if (["all", "codex", "claude", "antigravity", "overview"].includes(action)) {
			selectTab(state, action === "all" ? null : action);
		}
		if (action === "slower" || action === "faster") {
			const nextInterval = Math.max(15, state.interval + (action === "slower" ? 15 : -15));
			commitSettings(state, { ...state.settings, interval: nextInterval }, onSaveSettings, now());
			state.nextRefreshAt = now() + state.interval * 1000;
		}
		draw();
	} });
	if (!terminal.start()) return false;
	try {
		refresh();
		let lastSecond = -1;
		timer = setInterval(() => {
			const at = now();
			if (!state.loading && state.nextRefreshAt !== null && at >= state.nextRefreshAt) refresh();
			const second = Math.floor(at / 1000);
			if (state.loading || second !== lastSecond) {
				lastSecond = second;
				draw();
			}
		}, 100);
		await done;
		await inFlight;
		return true;
	} finally { finish(); }
}
