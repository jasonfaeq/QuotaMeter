import { clampPercent, riskFor } from "./quota-risk.js?v=2";
import { bankedResetDetails } from "./banked-resets.js?v=1";

const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const RETRY_INTERVAL_MS = 30 * 1000;
const REQUEST_TIMEOUT_MS = 75 * 1000;
const TIME_REFRESH_MS = 15 * 1000;

const PROVIDER_ICONS = Object.freeze({
	codex: "/icons/providers/openai.svg",
	claude: "/icons/providers/anthropic.svg",
	antigravity: "/icons/providers/antigravity.svg",
});

// Meter groups left off the board, by provider id and scope label as shown on the card.
// Remove an entry to bring its meters back.
const HIDDEN_SCOPES = Object.freeze({
	antigravity: ["Claude & GPT"],
});

const FAILURES = Object.freeze({
	network: {
		status: "Service unreachable",
		title: "Can't reach the QuotaMeter service.",
		hint: ["Start it with ", "quotameter-server", ", then try again."],
	},
	timeout: {
		status: "Scan timed out",
		title: "The quota scan timed out.",
		hint: ["Providers can be slow to answer. Try again in a moment."],
	},
	unavailable: {
		status: "Quota unavailable",
		title: "Quota data is unavailable right now.",
		hint: ["The local service answered but could not load quota. Try again in a moment."],
	},
	format: {
		status: "Unsupported data",
		title: "This dashboard does not understand the service's data.",
		hint: ["Update QuotaMeter so the dashboard and the service match."],
	},
});

const state = {
	banked: null,
	deferredInstallPrompt: null,
	failure: null,
	isLoading: false,
	nextRefreshAt: Date.now() + REFRESH_INTERVAL_MS,
	snapshot: null,
	timesUpdatedAt: 0,
};

// Rebuilt on every board render; refreshed in place as time passes.
let meterBindings = [];
let bankedBindings = [];

const elements = {
	bankedPopover: document.querySelector("#banked-popover"),
	board: document.querySelector("#board"),
	installButton: document.querySelector("#install-button"),
	nextReset: document.querySelector("#next-reset"),
	nextScan: document.querySelector("#next-scan"),
	refreshButton: document.querySelector("#refresh-button"),
	scanStatus: document.querySelector("#scan-status"),
	scanText: document.querySelector("#scan-text"),
};

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const weekdayClockFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fullFormat = new Intl.DateTimeFormat(undefined, {
	weekday: "short",
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

function element(tagName, options = {}, children = []) {
	const node = document.createElement(tagName);
	if (options.className) node.className = options.className;
	if (options.text !== undefined) node.textContent = String(options.text);
	for (const [name, value] of Object.entries(options.attributes ?? {})) {
		if (value !== null && value !== undefined) node.setAttribute(name, String(value));
	}
	for (const child of children) {
		if (child) node.append(child);
	}
	return node;
}

function image(src, alt = "", className = "") {
	return element("img", { className, attributes: { src, alt } });
}

function clear(node) {
	while (node.firstChild) node.firstChild.remove();
}

function formatPercent(value) {
	const percent = clampPercent(value);
	if (percent === null) return "—";
	return Number.isInteger(percent) ? String(percent) : percent.toFixed(1);
}

/** Whole-number meter reading that never rounds up to more quota than is left. */
function meterPercent(value) {
	const percent = clampPercent(value);
	if (percent === null) return "—";
	if (percent > 0 && percent < 1) return "<1";
	return String(Math.floor(percent));
}

function parseDate(value) {
	if (!value) return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

function formatDuration(ms) {
	if (ms <= 0) return "now";
	const minutes = Math.max(1, Math.floor(ms / 60000));
	const days = Math.floor(minutes / 1440);
	const hours = Math.floor((minutes % 1440) / 60);
	const mins = minutes % 60;
	if (days > 0) return `${days}d ${hours}h`;
	if (hours > 0) return `${hours}h ${mins}m`;
	return `${mins}m`;
}

function daysBetween(from, to) {
	const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
	const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
	return Math.round((end - start) / 86400000);
}

/** Short local reset time: "14:05" today, "Tue 14:05" this week, "Nov 3" after that. */
function formatResetClock(date, now) {
	const days = daysBetween(new Date(now), date);
	if (days === 0) return clockFormat.format(date);
	if (days > 0 && days < 7) return weekdayClockFormat.format(date);
	return dayFormat.format(date);
}

function periodFromSeconds(value) {
	const seconds = Number(value);
	if (!Number.isFinite(seconds) || seconds <= 0) return null;
	if (seconds === 7 * 86400) return "Weekly";
	if (seconds === 86400) return "Daily";
	if (seconds < 86400) return `${Math.round(seconds / 3600)}h`;
	return `${Math.round(seconds / 86400)}d`;
}

/** Split a window label into its model scope and period, e.g. "Gemini 4 Argon" and "5h". */
function windowParts(window) {
	const label = typeof window?.label === "string" && window.label.trim() ? window.label.trim() : "Limit";
	const match = label.match(/^(.*?)\s*\b(session|weekly|daily|monthly|\d+\s*[hd])$/i);
	let scope = match ? match[1] : label;
	let period = match ? match[2] : periodFromSeconds(window?.windowSeconds);
	if (!period) {
		scope = "";
		period = label;
	}
	return {
		scope: scope.replace(/\band\b/gi, "&").replace(/\s+models?$/i, "").trim(),
		period: period.charAt(0).toUpperCase() + period.slice(1),
	};
}

function windowLength(window) {
	const seconds = Number(window?.windowSeconds);
	return Number.isFinite(seconds) && seconds > 0 ? seconds : Number.MAX_VALUE;
}

/** Group an account's windows by scope: general limits first, shorter periods first. */
function scopeGroups(windows) {
	const groups = new Map();
	for (const window of windows) {
		const { scope, period } = windowParts(window);
		if (!groups.has(scope)) groups.set(scope, []);
		groups.get(scope).push({ window, period });
	}
	return [...groups]
		.sort(([left], [right]) => Number(left !== "") - Number(right !== ""))
		.map(([scope, items]) => ({
			scope,
			items: items.sort((left, right) => windowLength(left.window) - windowLength(right.window)),
		}));
}

function accountName(account, index) {
	// Public snapshots redact addresses used as labels; the masked email still tells accounts apart.
	const label = typeof account?.label === "string"
		? account.label.replace(/\[redacted\]/gi, " ").replace(/\s+/g, " ").trim()
		: "";
	return label || account?.email || `Account ${index + 1}`;
}

function problemCopy(message, label) {
	const text = typeof message === "string" && message.trim() ? message.trim() : "Quota data unavailable";
	const [title, detail = ""] = text.split(/;\s*/, 2);
	const run = detail.match(/^run (qm \S+ (add|reauth))$/);
	if (!run) return { title, detail, command: null };
	const cleanLabel = typeof label === "string" && !/\[redacted\]/i.test(label) ? label.trim() : "";
	const argument = /\s/.test(cleanLabel) ? `"${cleanLabel}"` : cleanLabel;
	return { title, detail: "", command: run[2] === "reauth" && argument ? `${run[1]} ${argument}` : run[1] };
}

function setUnits(card, units, groups) {
	card.style.setProperty("--units", String(Math.max(1, units)));
	card.style.setProperty("--groups", String(Math.max(1, groups)));
}

function renderHead(provider, name, account) {
	const providerName = provider.name ?? provider.id;
	const details = [providerName, name];
	if (account?.email && account.email !== name) details.push(account.email);
	if (account?.plan) details.push(account.plan);
	const head = element("header", { className: "account-head", attributes: { title: details.join(" · ") } }, [
		element("h2", { className: "account-name" }, [
			image(PROVIDER_ICONS[provider.id] ?? "/icons/logo.svg", providerName, "provider-icon"),
			element("span", { text: name }),
		]),
		element("span", { className: "account-plan", text: account?.plan ?? "" }),
	]);
	if (account?.status === "ok" && account.error) {
		head.append(element("span", {
			className: "soft-error",
			text: "!",
			attributes: { role: "img", "aria-label": account.error, title: account.error },
		}));
	}
	const banked = renderBankedBadge(account);
	if (banked) head.append(banked);
	return head;
}

function renderProblem(message, label) {
	const copy = problemCopy(message, label);
	return element("div", { className: "account-problem" }, [
		element("strong", { text: copy.title }),
		copy.detail ? element("span", { text: copy.detail }) : null,
		copy.command ? element("code", { text: copy.command }) : null,
	]);
}

function renderMeter(account, { window, period }) {
	const remaining = clampPercent(window.percentRemaining);
	const risk = riskFor(account, window);
	const countdown = element("span", { className: "meter-countdown" });
	const clock = element("span", { className: "meter-clock" });
	const meter = element("div", {
		className: "meter",
		attributes: {
			role: "meter",
			"aria-label": window.label ?? period,
			"aria-valuemin": 0,
			"aria-valuemax": 100,
			"aria-valuenow": remaining,
			"data-risk": risk.id,
		},
	}, [
		element("span", { className: "meter-value" }, [
			document.createTextNode(meterPercent(remaining)),
			remaining === null ? null : element("small", { text: "%" }),
		]),
		element("span", { className: "meter-track" }, [element("span", { className: "meter-fill" })]),
		element("span", { className: "meter-period", text: period }),
		element("span", { className: "meter-reset" }, [countdown, clock]),
	]);
	meter.style.setProperty("--level", String(remaining ?? 0));
	meterBindings.push({ meter, window, remaining, countdown, clock });
	return meter;
}

function updateMeter({ meter, window, remaining, countdown, clock }, now) {
	const resetsAt = parseDate(window.resetsAt);
	const untilReset = resetsAt ? resetsAt.getTime() - now : null;
	countdown.textContent = untilReset === null ? "—" : formatDuration(untilReset);
	clock.textContent = resetsAt && untilReset > 0 ? formatResetClock(resetsAt, now) : "";

	const lines = [remaining === null ? "Not reported" : `${formatPercent(remaining)}% left`];
	if (untilReset !== null) {
		lines.push(untilReset > 0 ? `Resets in ${formatDuration(untilReset)} (${fullFormat.format(resetsAt)})` : "Reset due now");
	}
	if (window.detail) lines.push(window.detail);
	meter.title = [window.label ?? "Quota limit", ...lines].join("\n");
	meter.setAttribute("aria-valuetext", lines.join(", "));
}

function renderAccountCard(provider, account, index) {
	const name = accountName(account, index);
	const hidden = HIDDEN_SCOPES[provider.id] ?? [];
	const windows = (Array.isArray(account.windows) ? account.windows : [])
		.filter(window => !hidden.includes(windowParts(window).scope));
	const card = element("article", {
		className: "account",
		attributes: { "data-provider": provider.id, "data-status": account.status ?? "ok" },
	}, [renderHead(provider, name, account)]);

	if (account.status === "loading") {
		card.append(element("div", { className: "account-problem is-loading" }, [element("strong", { text: "Loading…" })]));
		setUnits(card, 2, 1);
		return card;
	}
	if (account.status === "error" || windows.length === 0) {
		card.append(renderProblem(account.error, account.label));
		setUnits(card, 2, 1);
		return card;
	}

	const groups = scopeGroups(windows);
	const meters = element("div", { className: "meters" });
	for (const group of groups) {
		const node = element("div", { className: "meter-group" }, [
			element("span", { className: "meter-scope", text: group.scope, attributes: { title: group.scope || null } }),
			element("div", { className: "meter-row" }, group.items.map(item => renderMeter(account, item))),
		]);
		node.style.setProperty("--units", String(group.items.length));
		meters.append(node);
	}
	card.append(meters);
	setUnits(card, windows.length, groups.length);
	return card;
}

function renderSetupCard(provider) {
	const noAccounts = !provider.error || provider.error === "No accounts found";
	const card = element("article", {
		className: "account",
		attributes: { "data-provider": provider.id, "data-status": "setup" },
	}, [
		renderHead(provider, provider.name ?? provider.id, null),
		noAccounts
			? element("div", { className: "account-problem" }, [
				element("strong", { text: "No accounts yet" }),
				element("code", { text: `qm ${provider.id} add` }),
			])
			: renderProblem(provider.error, null),
	]);
	setUnits(card, 2, 1);
	return card;
}

function renderBoardMessage() {
	const failure = !state.isLoading && state.failure ? FAILURES[state.failure] : null;
	if (!failure) {
		return element("div", { className: "board-message" }, [element("strong", { text: "Scanning your accounts…" })]);
	}
	const retry = element("button", { className: "text-button", text: "Try again", attributes: { type: "button" } });
	retry.addEventListener("click", () => refreshQuota());
	const [before, command, after] = failure.hint;
	return element("div", { className: "board-message is-error" }, [
		element("strong", { text: failure.title }),
		element("span", {}, [
			document.createTextNode(before),
			command ? element("code", { text: command }) : null,
			after ? document.createTextNode(after) : null,
		]),
		retry,
	]);
}

function renderBoard() {
	meterBindings = [];
	bankedBindings = [];
	if (elements.bankedPopover.matches(":popover-open")) elements.bankedPopover.hidePopover();
	clear(elements.board);
	elements.board.classList.toggle("is-stale", Boolean(state.snapshot && state.failure));

	if (!state.snapshot) {
		elements.board.classList.remove("has-scopes");
		elements.board.append(renderBoardMessage());
		return;
	}
	const providers = Array.isArray(state.snapshot.providers) ? state.snapshot.providers : [];
	if (providers.length === 0) {
		elements.board.append(element("div", { className: "board-message" }, [
			element("strong", { text: "No providers reported." }),
		]));
	}
	for (const provider of providers) {
		const accounts = Array.isArray(provider.accounts) ? provider.accounts : [];
		if (accounts.length === 0) elements.board.append(renderSetupCard(provider));
		accounts.forEach((account, index) => elements.board.append(renderAccountCard(provider, account, index)));
	}
	elements.board.classList.toggle("has-scopes", Boolean(elements.board.querySelector(".meter-scope:not(:empty)")));
	updateTimes();
}

function renderBankedBadge(account) {
	if (!bankedResetDetails(account)) return null;
	const count = element("span", { className: "banked-count" });
	const badge = element("button", {
		className: "banked-badge",
		attributes: { type: "button", popovertarget: "banked-popover", "aria-haspopup": "dialog" },
	}, [count, element("span", { className: "banked-label", text: "banked" })]);
	badge.addEventListener("click", () => {
		// Runs before the popover opens, so it renders and anchors to this badge.
		state.banked?.badge.style.removeProperty("anchor-name");
		badge.style.setProperty("anchor-name", "--banked-anchor");
		state.banked = { account, badge };
		delete elements.bankedPopover.dataset.renderKey;
	});
	bankedBindings.push({ account, badge, count });
	return badge;
}

function updateBankedBadge({ account, badge, count }, now) {
	const banked = bankedResetDetails(account, now);
	count.textContent = String(banked.availableCount);
	badge.classList.toggle("needs-refresh", banked.elapsedCount > 0);
	const parts = [`${banked.availableCount} Codex banked reset${banked.availableCount === 1 ? "" : "s"} at last scan`];
	if (banked.expirations.length > 0) {
		parts.push(`earliest expires in ${formatDuration(Date.parse(banked.expirations[0]) - now)}`);
	}
	if (banked.elapsedCount > 0) parts.push("an expiry has passed since the scan");
	badge.title = parts.join(" · ");
	badge.setAttribute("aria-label", parts.join(", "));
}

function renderBankedPopover(now = Date.now()) {
	const popover = elements.bankedPopover;
	const banked = bankedResetDetails(state.banked?.account, now);
	const renderKey = banked ? `${Math.floor(now / 60000)}:${banked.elapsedCount}` : "";
	if (popover.dataset.renderKey === renderKey && popover.firstChild) return;
	popover.dataset.renderKey = renderKey;
	clear(popover);
	if (!banked) return;
	popover.append(element("header", { className: "popover-head" }, [
		element("strong", { text: "Banked resets" }),
		element("span", { text: `${banked.availableCount} available at last scan` }),
	]));
	if (banked.expirations.length > 0) {
		const list = element("ol", { className: "banked-list", attributes: { "aria-label": "Eligible reset expiries" } });
		banked.expirations.forEach((expiresAt, index) => {
			const date = new Date(expiresAt);
			const earliest = expiresAt === banked.expirations[0];
			list.append(element("li", { className: earliest ? "is-earliest" : "" }, [
				element("span", { className: "banked-name", text: `Reset ${index + 1}` }),
				element("time", { text: fullFormat.format(date), attributes: { datetime: expiresAt } }),
				element("span", { className: "banked-countdown", text: `expires in ${formatDuration(date.getTime() - now)}` }),
				earliest ? element("span", { className: "banked-earliest", text: "Earliest known expiry" }) : null,
			]));
		});
		popover.append(list);
	}
	if (banked.unknownCount > 0) {
		popover.append(element("p", {
			className: "banked-note",
			text: `${banked.unknownCount} reset${banked.unknownCount === 1 ? "" : "s"}: expiry unavailable`,
		}));
	}
	if (banked.elapsedCount > 0) {
		popover.append(element("p", {
			className: "banked-note is-warning",
			text: `${banked.elapsedCount} reset expir${banked.elapsedCount === 1 ? "y has" : "ies have"} passed since this scan. Refresh to confirm availability.`,
		}));
	}
}

/** Soonest reset among windows that are running low, across every account. */
function nextLowReset(now) {
	let next = null;
	for (const provider of state.snapshot?.providers ?? []) {
		(provider.accounts ?? []).forEach((account, index) => {
			if (account.status !== "ok") return;
			for (const window of account.windows ?? []) {
				if ((HIDDEN_SCOPES[provider.id] ?? []).includes(windowParts(window).scope)) continue;
				const risk = riskFor(account, window).id;
				const resetsAt = parseDate(window.resetsAt);
				if (risk === "safe" || risk === "unknown" || !resetsAt || resetsAt.getTime() <= now) continue;
				if (!next || resetsAt < next.resetsAt) {
					next = { provider, name: accountName(account, index), window, risk, resetsAt };
				}
			}
		});
	}
	return next;
}

function updateNextReset(now) {
	const next = nextLowReset(now);
	elements.nextReset.hidden = !next;
	if (!next) return;
	clear(elements.nextReset);
	elements.nextReset.dataset.risk = next.risk;
	elements.nextReset.append(
		element("span", { className: "next-reset-label", text: "Next refill" }),
		element("span", {
			className: "next-reset-what",
			text: `${next.provider.name ?? next.provider.id} · ${next.name} · ${next.window.label ?? "Limit"}`,
		}),
		element("strong", { text: `in ${formatDuration(next.resetsAt.getTime() - now)}` }),
	);
}

function updateTimes() {
	const now = Date.now();
	state.timesUpdatedAt = now;
	for (const binding of meterBindings) updateMeter(binding, now);
	for (const binding of bankedBindings) updateBankedBadge(binding, now);
	if (elements.bankedPopover.matches(":popover-open")) renderBankedPopover(now);
	updateNextReset(now);
}

function updateNextScan() {
	const remaining = state.nextRefreshAt - Date.now();
	elements.nextScan.textContent = state.isLoading
		? ""
		: remaining < 60000 ? "· next in <1m" : `· next in ${Math.ceil(remaining / 60000)}m`;
}

function updateHeader() {
	const { failure, isLoading, snapshot } = state;
	const updated = parseDate(snapshot?.generatedAt);
	const shown = updated ? `showing ${clockFormat.format(updated)}` : "no data yet";
	let mode = "ok";
	let text = updated ? `Updated ${clockFormat.format(updated)}` : "Waiting for data";
	if (isLoading) {
		mode = "loading";
		text = snapshot ? "Refreshing" : "Scanning";
	} else if (!navigator.onLine) {
		mode = snapshot ? "stale" : "error";
		text = `Offline · ${shown}`;
	} else if (failure) {
		mode = snapshot ? "stale" : "error";
		text = snapshot ? `${FAILURES[failure].status} · ${shown}` : FAILURES[failure].status;
	}
	elements.scanStatus.dataset.state = mode;
	elements.scanText.textContent = text;
	elements.refreshButton.disabled = isLoading;
	elements.refreshButton.classList.toggle("is-spinning", isLoading);
	elements.board.setAttribute("aria-busy", String(isLoading));
	updateNextScan();
}

function scanError(kind) {
	return Object.assign(new Error(kind), { kind });
}

async function refreshQuota() {
	if (state.isLoading) return;
	state.isLoading = true;
	updateHeader();
	if (!state.snapshot) renderBoard();
	const controller = new AbortController();
	const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	let received = false;
	try {
		const response = await fetch("/api/quota", {
			cache: "no-store",
			credentials: "same-origin",
			headers: { Accept: "application/json" },
			signal: controller.signal,
		});
		const snapshot = await response.json().catch(() => null);
		if (!response.ok) throw scanError("unavailable");
		if (snapshot?.schemaVersion !== 1 || !Array.isArray(snapshot.providers)) throw scanError("format");
		state.snapshot = snapshot;
		state.failure = null;
		received = true;
	} catch (error) {
		state.failure = error?.name === "AbortError" ? "timeout" : error?.kind ?? "network";
	} finally {
		window.clearTimeout(timeout);
		state.isLoading = false;
		state.nextRefreshAt = Date.now() + (received ? REFRESH_INTERVAL_MS : RETRY_INTERVAL_MS);
		updateHeader();
		if (received || !state.snapshot) renderBoard();
		else elements.board.classList.add("is-stale");
	}
}

function tick() {
	const now = Date.now();
	if (now - state.timesUpdatedAt >= TIME_REFRESH_MS) updateTimes();
	updateNextScan();
	if (now >= state.nextRefreshAt && !document.hidden && navigator.onLine) refreshQuota();
}

function isInstalled() {
	return window.matchMedia("(display-mode: standalone)").matches
		|| window.matchMedia("(display-mode: window-controls-overlay)").matches
		|| navigator.standalone === true;
}

function updateInstallButton() {
	elements.installButton.hidden = isInstalled() || !state.deferredInstallPrompt;
}

async function requestInstall() {
	const prompt = state.deferredInstallPrompt;
	if (!prompt) return;
	state.deferredInstallPrompt = null;
	prompt.prompt();
	await prompt.userChoice.catch(() => null);
	updateInstallButton();
}

function initializeEvents() {
	elements.refreshButton.addEventListener("click", () => refreshQuota());
	elements.installButton.addEventListener("click", requestInstall);
	elements.bankedPopover.addEventListener("beforetoggle", event => {
		if (event.newState === "open") renderBankedPopover();
	});
	document.addEventListener("keydown", event => {
		if (event.key.toLowerCase() !== "r" || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
		if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
		refreshQuota();
	});
	window.addEventListener("beforeinstallprompt", event => {
		event.preventDefault();
		state.deferredInstallPrompt = event;
		updateInstallButton();
	});
	window.addEventListener("appinstalled", () => {
		state.deferredInstallPrompt = null;
		updateInstallButton();
	});
	window.addEventListener("offline", updateHeader);
	window.addEventListener("online", () => {
		updateHeader();
		refreshQuota();
	});
	document.addEventListener("visibilitychange", () => {
		if (document.hidden) return;
		updateTimes();
		if (Date.now() >= state.nextRefreshAt && navigator.onLine) refreshQuota();
	});
}

async function registerServiceWorker() {
	if (!("serviceWorker" in navigator)) return;
	try {
		await navigator.serviceWorker.register("/sw.js", { scope: "/" });
	} catch {
		// The dashboard works without the offline shell.
	}
}

function initialize() {
	initializeEvents();
	updateInstallButton();
	updateHeader();
	renderBoard();
	window.setInterval(tick, 1000);
	registerServiceWorker();
	refreshQuota();
}

initialize();
