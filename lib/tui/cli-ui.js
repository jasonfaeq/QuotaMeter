/**
 * Aesthetic truecolor CLI formatters for help, settings, theme gallery,
 * accounts, sources, and status notices. Zero runtime dependencies; degrades
 * cleanly to crisp plain text when `color` is false.
 * Depends on: ./width.js, ../settings.js
 */

import { cellWidth, padEnd, truncate } from "./width.js";
import { BAR_STYLES, SETTING_DEFS, THEMES, THEME_IDS, getTheme, isCardHidden } from "../settings.js";

const RESET = "\x1b[0m";

/**
 * @param {string} hex
 * @returns {string}
 */
function rgb(hex) {
	const n = Number.parseInt(hex.slice(1), 16);
	return `${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
}

/**
 * Paint text with truecolor foreground, optional background and weight.
 * @param {string} text
 * @param {{ fg?: string, bg?: string, bold?: boolean, dim?: boolean }} style
 * @param {boolean} color
 */
export function paint(text, style, color) {
	if (!color || !text) return String(text ?? "");
	const codes = [];
	if (style.bold) codes.push("1");
	if (style.dim) codes.push("2");
	if (style.fg) codes.push(`38;2;${rgb(style.fg)}`);
	if (style.bg) codes.push(`48;2;${rgb(style.bg)}`);
	return codes.length ? `\x1b[${codes.join(";")}m${text}${RESET}` : String(text);
}

/**
 * Build the gauge wordmark ("▂▄▆█ quotameter").
 */
export function wordmark(theme, color) {
	const bars = [
		paint("▂", { fg: theme.faint }, color),
		paint("▄", { fg: theme.muted }, color),
		paint("▆", { fg: theme.warn }, color),
		paint("█", { fg: theme.brand }, color),
	].join("");
	return `${bars} ${paint("quota", { fg: theme.fg, bold: true }, color)}${paint("meter", { fg: theme.brand, bold: true }, color)}`;
}

/**
 * Draw a rounded titled box around styled body lines.
 */
function frameBox(title, rightTitle, bodyLines, width, theme, color) {
	const w = Math.max(40, Math.min(100, width));
	const inner = w - 4;
	const borderStyle = { fg: theme.border };
	const titlePad = ` ${title} `;
	const rightPad = rightTitle ? ` ${rightTitle} ` : "";
	const fillLen = Math.max(1, w - 4 - cellWidth(titlePad) - cellWidth(rightPad));
	const top = paint("╭─", borderStyle, color)
		+ paint(titlePad, { fg: theme.fg, bold: true }, color)
		+ paint("─".repeat(fillLen), borderStyle, color)
		+ (rightPad ? paint(rightPad, { fg: theme.faint }, color) : "")
		+ paint("─╮", borderStyle, color);
	const bottom = paint(`╰${"─".repeat(w - 2)}╯`, borderStyle, color);
	const side = paint("│", borderStyle, color);
	const rows = bodyLines.map(line => {
		const vis = cellWidth(line);
		const content = vis > inner ? truncate(line, inner) : `${line}${" ".repeat(inner - vis)}`;
		return `${side} ${content} ${side}`;
	});
	return [top, ...rows, bottom].join("\n");
}

/**
 * One-line styled confirmation/info notice.
 */
export function renderNotice(kind, message, { color = false, themeId } = {}) {
	const theme = getTheme(themeId);
	const icon = kind === "error" ? paint("✕", { fg: theme.bad, bold: true }, color)
		: kind === "warn" ? paint("▲", { fg: theme.warn, bold: true }, color)
			: paint("✓", { fg: theme.good, bold: true }, color);
	return `${icon} ${paint(message, { fg: theme.fg }, color)}`;
}

/**
 * Styled CLI help screen with categorized commands and options.
 */
export function renderHelp(provider = null, { color = false, themeId, version } = {}) {
	const theme = getTheme(themeId);
	const prefix = provider ? `qm ${provider}` : "qm <provider>";
	const sections = [
		{
			title: "VIEWS",
			rows: [
				["qm", "Show quota dashboard once (Overview cards)"],
				["qm watch", "Live interactive TUI (aliases: tui, -w)"],
				["qm watch --settings", "Open live TUI directly into Settings"],
				["qm quota [label]", "Filter output by account label"],
				[`${prefix} [quota] [label]`, "Show quota for one provider"],
			],
		},
		{
			title: "SETTINGS & VISIBILITY",
			rows: [
				["qm settings", "View all settings & hidden accounts (alias: config)"],
				["qm settings set <k> <v>", "Change a setting permanently"],
				["qm settings reset", "Restore all default settings"],
				["qm hide <provider[:label]>", "Hide an account or whole provider"],
				["qm show <provider[:label]|all>", "Unhide an account, provider, or everything"],
				["qm plan <provider:label> <name>", "Set or clear a custom subscription label"],
				["qm theme [name]", "Preview themes or switch color palette"],
			],
		},
		{
			title: "ACCOUNTS",
			rows: [
				["qm accounts", "List managed accounts & visibility"],
				["qm sources", "List physical credential sources"],
				[`${prefix} add [label]`, "Enroll a new account via OAuth"],
				[`${prefix} reauth <label>`, "Refresh / re-authenticate an account"],
				[`${prefix} rename <old> <new>`, "Rename an account label"],
				[`${prefix} remove <label>`, "Remove a saved login locally"],
			],
		},
		{
			title: "OPTIONS",
			rows: [
				["--all, -a", "Include hidden accounts and providers"],
				["--theme <name>", `Override theme (${THEME_IDS.join(", ")})`],
				["--style <mode>", "One-shot layout: cards, classic, compact"],
				["--remaining", "Display remaining % instead of used %"],
				["--compact, -c", "Grep-friendly single-line metrics"],
				["--json", "Machine-readable schema v1 JSON"],
				["--once", "Print once even with watch command"],
				["--show-email", "Reveal full email addresses locally"],
				["--interval <seconds>", "Watch refresh interval (default 30, min 15)"],
				["--settings, -s", "Launch watch directly into Settings modal"],
				["--no-color", "Disable ANSI color output"],
				["--version, -v · --help, -h", "Show version or this help"],
			],
		},
	];

	const cmdCol = 32;
	const lines = [];
	const badge = version ? paint(`v${version}`, { fg: theme.faint }, color) : "";
	lines.push(`${wordmark(theme, color)}  ${paint("multi-account AI quota monitor", { fg: theme.muted }, color)}${badge ? `  ${badge}` : ""}`);
	lines.push(paint("─".repeat(74), { fg: theme.border }, color));
	for (const section of sections) {
		lines.push("");
		lines.push(paint(section.title, { fg: theme.brand, bold: true }, color));
		for (const [cmd, desc] of section.rows) {
			const padded = padEnd(cmd, cmdCol);
			lines.push(`  ${paint(padded, { fg: theme.info, bold: true }, color)} ${paint(desc, { fg: theme.muted }, color)}`);
		}
	}
	lines.push("");
	lines.push(`${paint("Providers:", { fg: theme.faint, bold: true }, color)} ${paint("codex", { fg: theme.accents.codex }, color)} · ${paint("claude", { fg: theme.accents.claude }, color)} · ${paint("antigravity", { fg: theme.accents.antigravity }, color)}    ${paint("Tip:", { fg: theme.faint, bold: true }, color)} ${paint("press s in watch mode for interactive Settings", { fg: theme.muted }, color)}`);
	return lines.join("\n");
}

/**
 * Styled settings overview for `qm settings`.
 */
export function renderSettingsTable(settings, accounts = [], { color = false, cols = 92 } = {}) {
	const theme = getTheme(settings.theme);
	const w = Math.max(56, Math.min(96, cols));
	const body = [];
	let currentSection = null;
	for (const def of SETTING_DEFS) {
		if (def.section !== currentSection) {
			if (currentSection !== null) body.push("");
			currentSection = def.section;
			body.push(paint(def.section.toUpperCase(), { fg: theme.brand, bold: true }, color));
		}
		const val = settings[def.key];
		const keyCol = padEnd(def.key, 17);
		const labelCol = padEnd(def.label, 20);
		let formatted = def.format(val);
		if (def.key === "theme") {
			const th = getTheme(val);
			const dots = [th.accents.codex, th.accents.claude, th.accents.antigravity, th.brand]
				.map(c => paint("●", { fg: c }, color)).join(" ");
			formatted = `${formatted}  ${dots}`;
		}
		const valColor = def.type === "boolean" ? (val ? theme.good : theme.faint) : theme.info;
		body.push(`  ${paint(keyCol, { fg: theme.faint }, color)} ${paint(labelCol, { fg: theme.fg }, color)} ${paint(formatted, { fg: valColor, bold: true }, color)}`);
	}

	body.push("");
	body.push(paint("VISIBILITY", { fg: theme.brand, bold: true }, color));
	if (!accounts.length && !settings.hiddenAccounts.length && !settings.hiddenProviders.length) {
		body.push(`  ${paint("No managed accounts found.", { fg: theme.faint }, color)}`);
	} else {
		for (const acc of accounts) {
			const hidden = isCardHidden(settings, { kind: "account", providerId: acc.provider, account: { label: acc.label } });
			const mark = hidden ? paint("[ ]", { fg: theme.faint }, color) : paint("[✓]", { fg: theme.good, bold: true }, color);
			const key = `${acc.provider}:${acc.label}`;
			const provColor = theme.accents[acc.provider] ?? theme.info;
			const status = hidden ? paint("hidden", { fg: theme.warn }, color) : paint("visible", { fg: theme.good }, color);
			const planOverride = settings.planOverrides?.[key.toLowerCase()];
			const planTag = planOverride ? `  ${paint(planOverride, { fg: theme.info }, color)}` : "";
			body.push(`  ${mark}  ${paint(padEnd(key, 24), { fg: provColor, bold: !hidden }, color)} ${status}${planTag}`);
		}
		if (settings.hiddenProviders.length) {
			body.push(`  ${paint("Hidden providers:", { fg: theme.faint }, color)} ${paint(settings.hiddenProviders.join(", "), { fg: theme.warn }, color)}`);
		}
	}

	body.push("");
	body.push(`${paint("Commands:", { fg: theme.faint, bold: true }, color)} ${paint("qm settings set <key> <value>", { fg: theme.info }, color)} · ${paint("qm hide <provider:label>", { fg: theme.info }, color)} · ${paint("qm watch --settings", { fg: theme.info }, color)}`);

	const header = `${wordmark(theme, color)}  ${paint("Settings", { fg: theme.muted }, color)}`;
	return `${header}\n${frameBox("Configuration", "~/.quotameter-settings.json", body, w, theme, color)}`;
}

/**
 * Styled truecolor palette gallery for `qm theme`.
 */
export function renderThemeGallery(activeThemeId, { color = false, cols = 86 } = {}) {
	const current = getTheme(activeThemeId);
	const body = [];
	for (const id of THEME_IDS) {
		const th = THEMES[id];
		const isCurrent = id === current.id;
		const bullet = isCurrent ? paint("●", { fg: current.good, bold: true }, color) : paint("○", { fg: current.faint }, color);
		const idCol = padEnd(id, 14);
		const nameCol = padEnd(th.name, 19);
		const swatches = [th.bg, th.chrome, th.accents.codex, th.accents.claude, th.accents.antigravity, th.good, th.warn, th.bad, th.brand]
			.map(hex => paint("██", { fg: hex }, color)).join(" ");
		const tag = isCurrent ? paint(" active", { fg: current.good, bold: true }, color) : "";
		body.push(`  ${bullet} ${paint(idCol, { fg: isCurrent ? current.fg : current.info, bold: isCurrent }, color)} ${paint(nameCol, { fg: current.muted }, color)} ${swatches}${tag}`);
	}
	body.push("");
	body.push(`  ${paint("Apply:", { fg: current.faint }, color)} ${paint("qm theme <name>", { fg: current.info }, color)}`);
	body.push(`  ${paint("Bars: ", { fg: current.faint }, color)} ${Object.values(BAR_STYLES).map(b => `${b.id} ${b.preview}`).join("  ·  ")}`);
	return `${wordmark(current, color)}  ${paint("Themes", { fg: current.muted }, color)}\n${frameBox("Available Themes", `${THEME_IDS.length} palettes`, body, Math.min(92, cols), current, color)}`;
}

/**
 * Styled accounts table for `qm accounts` in interactive TTYs.
 */
export function renderAccountsTable(records, settings, { color = false, cols = 92 } = {}) {
	const theme = getTheme(settings?.theme);
	if (!records.length) {
		return renderNotice("warn", "No managed accounts. Run qm <provider> add <label>.", { color, themeId: settings?.theme });
	}
	const body = [];
	const provW = Math.max(10, ...records.map(r => cellWidth(r.provider))) + 2;
	const labelW = Math.max(10, ...records.map(r => cellWidth(r.label))) + 2;
	body.push(`  ${paint(padEnd("PROVIDER", provW), { fg: theme.faint, bold: true }, color)} ${paint(padEnd("LABEL", labelW), { fg: theme.faint, bold: true }, color)} ${paint(padEnd("STATUS", 18), { fg: theme.faint, bold: true }, color)} ${paint(padEnd("VIEW", 10), { fg: theme.faint, bold: true }, color)} ${paint("EMAIL", { fg: theme.faint, bold: true }, color)}`);
	body.push(`  ${paint("─".repeat(Math.min(82, Math.max(48, cols - 8))), { fg: theme.border }, color)}`);
	for (const rec of records) {
		const provColor = theme.accents[rec.provider] ?? theme.info;
		const hidden = isCardHidden(settings, { kind: "account", providerId: rec.provider, account: { label: rec.label } });
		const dot = paint("● ", { fg: provColor }, color);
		const provCell = dot + paint(padEnd(rec.provider, provW - 2), { fg: provColor, bold: true }, color);
		const labelCell = paint(padEnd(rec.label, labelW), { fg: hidden ? theme.faint : theme.fg, bold: !hidden }, color);
		const statusText = rec.readOnly ? "▲ reauth required" : "● managed";
		const statusCell = paint(padEnd(statusText, 18), { fg: rec.readOnly ? theme.warn : theme.good }, color);
		const viewCell = paint(padEnd(hidden ? "hidden" : "visible", 10), { fg: hidden ? theme.warn : theme.muted }, color);
		const emailCell = paint(rec.email ?? "—", { fg: theme.faint }, color);
		body.push(`  ${provCell} ${labelCell} ${statusCell} ${viewCell} ${emailCell}`);
	}
	return `${wordmark(theme, color)}\n${frameBox("Managed Accounts", `${records.length} total`, body, Math.min(96, cols), theme, color)}`;
}

/**
 * Styled sources table for `qm sources` in interactive TTYs.
 */
export function renderSourcesTable(records, settings, { color = false, cols = 100 } = {}) {
	const theme = getTheme(settings?.theme);
	if (!records.length) {
		return renderNotice("warn", "No credential sources discovered.", { color, themeId: settings?.theme });
	}
	const body = [];
	for (const rec of records) {
		const provColor = theme.accents[rec.provider] ?? theme.info;
		const badge = rec.writable
			? paint("writable ", { fg: theme.good }, color)
			: paint("read-only", { fg: theme.faint }, color);
		body.push(`  ${paint("●", { fg: provColor }, color)} ${paint(padEnd(rec.provider, 12), { fg: provColor, bold: true }, color)} ${paint(padEnd(rec.label || "—", 12), { fg: theme.fg }, color)} ${paint(padEnd(rec.kind, 8), { fg: theme.muted }, color)} ${badge}  ${paint(rec.location, { fg: theme.faint }, color)}`);
	}
	return `${wordmark(theme, color)}\n${frameBox("Credential Sources", `${records.length} discovered`, body, Math.min(104, cols), theme, color)}`;
}
