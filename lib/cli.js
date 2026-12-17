import { readFileSync } from "node:fs";
import { sanitize } from "./tui/width.js";
import {
	DEFAULT_SETTINGS,
	THEMES,
	THEME_IDS,
	loadSettings,
	normalizeAccountKey,
	normalizeSettings,
	parseSettingValue,
	resetSettings,
	saveSettings,
	setAccountHidden,
	setAccountPlan,
	setProviderHidden,
	updateSettings,
} from "./settings.js";
import {
	renderAccountsTable,
	renderHelp,
	renderNotice,
	renderSettingsTable,
	renderSourcesTable,
	renderThemeGallery,
} from "./tui/cli-ui.js";

const PROVIDER_IDS = ["codex", "claude", "antigravity"];
const BOOLEAN_FLAGS = new Map([
	["--json", "json"], ["--compact", "compact"], ["-c", "compact"],
	["--once", "once"], ["--show-email", "showEmail"], ["--no-color", "noColor"],
	["--version", "version"], ["-v", "version"], ["--help", "help"], ["-h", "help"],
	["-w", "watch"], ["--all", "all"], ["-a", "all"],
	["--remaining", "remaining"], ["--settings", "openSettings"], ["-s", "openSettings"],
	["-i", "interactive"], ["--interactive", "interactive"],
]);
const STYLE_MODES = ["cards", "classic", "compact"];

function cliError(message, exitCode = 1) {
	return Object.assign(new Error(message), { exitCode });
}

/** Where to switch accounts before signing in again, per provider. */
const SIGN_IN_SITES = Object.freeze({ codex: "chatgpt.com", claude: "claude.ai", antigravity: "your Google account chooser" });

/** Stable account identity of a stored login row, when the provider supplied one. */
function rowIdentity(row) {
	const id = row?.accountUuid ?? row?.accountId ?? row?.email;
	return typeof id === "string" && id ? id.toLowerCase() : null;
}

/** Parse the command surface without reading credentials or touching a terminal. */
export function parseArgs(args) {
	const options = { interval: 30, intervalExplicit: false };
	const positional = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === "--interval" || arg.startsWith("--interval=")) {
			const value = arg === "--interval" ? args[++index] : arg.slice(11);
			const interval = Number(value);
			if (!value || !Number.isFinite(interval) || interval < 15) {
				throw cliError("--interval must be a number of seconds, at least 15.");
			}
			options.interval = interval;
			options.intervalExplicit = true;
		} else if (arg === "--theme" || arg.startsWith("--theme=")) {
			const value = (arg === "--theme" ? args[++index] : arg.slice(8))?.trim().toLowerCase();
			if (!value || !THEME_IDS.includes(value)) {
				throw cliError(`--theme must be one of: ${THEME_IDS.join(", ")}`);
			}
			options.theme = value;
		} else if (arg === "--style" || arg.startsWith("--style=")) {
			const value = (arg === "--style" ? args[++index] : arg.slice(8))?.trim().toLowerCase();
			if (!value || !STYLE_MODES.includes(value)) {
				throw cliError(`--style must be one of: ${STYLE_MODES.join(", ")}`);
			}
			options.style = value;
		} else if (BOOLEAN_FLAGS.has(arg)) {
			options[BOOLEAN_FLAGS.get(arg)] = true;
		} else if (arg.startsWith("-")) {
			throw cliError(`Unknown option: ${arg}`);
		} else {
			positional.push(arg);
		}
	}
	const provider = PROVIDER_IDS.includes(positional[0]) ? positional.shift() : null;
	let command = positional.shift() ?? "quota";
	if (options.watch) {
		if (!["quota", "tui", "watch"].includes(command)) positional.unshift(command);
		command = "watch";
	} else if (command === "tui") command = "watch";
	else if (command === "config") command = "settings";

	const topLevelCommands = ["quota", "watch", "accounts", "sources", "settings", "hide", "show", "theme", "plan"];
	const providerCommands = ["quota", "watch", "accounts", "sources", "add", "reauth", "rename", "remove", "hide", "show", "plan"];

	if (!provider && !topLevelCommands.includes(command)) {
		throw cliError(`Unknown command: ${command}`);
	}
	if (provider && !providerCommands.includes(command)) {
		positional.unshift(command);
		command = "quota";
	}
	const count = positional.length;
	if (!options.help && !options.version) {
		if (command === "settings") {
			const sub = positional[0];
			if (sub === "set" && count !== 3) throw cliError("Usage: qm settings set <key> <value>");
			if (sub === "reset" && count !== 1) throw cliError("Usage: qm settings reset");
			if (sub && !["set", "reset"].includes(sub)) throw cliError(`Unknown settings subcommand: ${sub}. Use 'set' or 'reset'.`);
		} else if (command === "hide" || command === "show") {
			const max = provider ? 1 : 2;
			const min = provider ? 0 : 1;
			if (count < min || count > max) {
				throw cliError(`Usage: qm ${command} <provider[:label]>${command === "show" ? " | all" : ""}`);
			}
		} else if (command === "theme") {
			if (count > 1) throw cliError("Usage: qm theme [name]");
		} else if (command === "plan") {
			if (count < 2) throw cliError("Usage: qm plan <provider:label> <subscription|clear>");
		} else {
			const maximum = command === "rename" ? 2 : ["accounts", "sources"].includes(command) ? 0 : 1;
			const minimum = command === "rename" ? 2 : ["reauth", "remove"].includes(command) ? 1 : 0;
			if (count < minimum || count > maximum) {
				throw cliError(`Invalid arguments for ${provider ? `${provider} ` : ""}${command}. See --help.`);
			}
		}
	}
	return { provider, command, args: positional, options };
}

/** Compact, shared command help for all providers. */
export function helpText(provider = null, opts = {}) {
	return renderHelp(provider, { ...opts, version: packageVersion() });
}

/** Read package metadata relative to the installed module. */
export function packageVersion() {
	return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
}

/**
 * Resolve settings cleanly: explicit test injection wins; mocked snapshots
 * without injected settings use pure defaults so tests never read user home.
 */
function resolveCliSettings(deps) {
	if (deps.settings) return normalizeSettings(deps.settings);
	if (typeof deps.loadSettings === "function") return normalizeSettings(deps.loadSettings());
	if (typeof deps.loadSnapshot === "function" || deps.providers || deps.store) return normalizeSettings(DEFAULT_SETTINGS);
	return loadSettings();
}

/**
 * Resolve a hide/show target from `(provider, args)`.
 */
function resolveTarget(provider, args) {
	if (provider && args.length === 0) return { kind: "provider", provider };
	if (provider && args.length === 1) return { kind: "account", key: `${provider}:${args[0]}` };
	if (!provider && args.length === 2) {
		const p = args[0].toLowerCase();
		if (!PROVIDER_IDS.includes(p)) throw cliError(`Unknown provider: ${args[0]}`);
		return { kind: "account", key: `${p}:${args[1]}` };
	}
	const raw = String(args[0] ?? "").trim();
	if (raw.toLowerCase() === "all") return { kind: "all" };
	if (raw.includes(":")) {
		const key = normalizeAccountKey(raw);
		if (!key) throw cliError(`Invalid account target '${raw}'. Expected <provider>:<label>.`);
		return { kind: "account", key };
	}
	const p = raw.toLowerCase();
	if (PROVIDER_IDS.includes(p)) return { kind: "provider", provider: p };
	throw cliError(`Unknown target '${raw}'. Specify <provider>:<label> (e.g. claude:main) or a provider name.`);
}

/** Execute the parsed command; dependencies may be injected for offline tests. */
export async function runCli(argv = process.argv.slice(2), deps = {}) {
	const parsed = parseArgs(argv);
	const { provider, command, args, options } = parsed;
	const output = deps.output ?? process.stdout;
	const errorOutput = deps.errorOutput ?? process.stderr;
	const write = value => output.write(`${value}\n`);
	const color = !options.noColor && process.env.NO_COLOR === undefined && Boolean(output.isTTY);
	const persisted = resolveCliSettings(deps);
	const persist = typeof deps.saveSettings === "function"
		? next => deps.saveSettings(next)
		: next => saveSettings(next);

	if (options.version) { write(packageVersion()); return; }
	if (options.help) { write(helpText(provider, { color, themeId: options.theme ?? persisted.theme })); return; }

	if (command === "theme") {
		if (!args.length) {
			if (options.json) {
				write(JSON.stringify({ active: persisted.theme, themes: THEME_IDS }, null, 2));
			} else {
				write(renderThemeGallery(options.theme ?? persisted.theme, { color, cols: output.columns ?? 86 }));
			}
			return;
		}
		const target = args[0].trim().toLowerCase();
		if (!THEME_IDS.includes(target)) {
			throw cliError(`Unknown theme '${args[0]}'. Available: ${THEME_IDS.join(", ")}`);
		}
		const saved = persist({ ...persisted, theme: target });
		if (options.json) write(JSON.stringify({ theme: saved.theme }, null, 2));
		else write(renderNotice("ok", `Theme set to ${THEMES[saved.theme].name} (${saved.theme})`, { color, themeId: saved.theme }));
		return;
	}

	if (command === "plan") {
		const rawTarget = provider ? `${provider}:${args[0]}` : args[0];
		const key = normalizeAccountKey(rawTarget);
		if (!key) throw cliError(`Invalid account target '${rawTarget}'. Expected <provider>:<label>.`);
		const rawValue = args.slice(1).join(" ").trim();
		const clearing = ["clear", "reset", "none"].includes(rawValue.toLowerCase());
		const saved = persist(setAccountPlan(persisted, key, clearing ? null : rawValue));
		if (options.json) write(JSON.stringify({ key, plan: saved.planOverrides[key] ?? null }, null, 2));
		else write(renderNotice("ok", clearing
			? `Cleared custom plan for ${key}`
			: `Plan for ${key} set to ${saved.planOverrides[key]}`, { color, themeId: saved.theme }));
		return;
	}

	if (command === "hide" || command === "show") {
		const target = resolveTarget(provider, args);
		const hiding = command === "hide";
		let next;
		let label;
		if (target.kind === "all") {
			if (hiding) throw cliError("Specify an account or provider to hide.");
			next = { ...persisted, hiddenAccounts: [], hiddenProviders: [] };
			label = "all accounts and providers";
		} else if (target.kind === "provider") {
			next = setProviderHidden(persisted, target.provider, hiding);
			label = `provider ${target.provider}`;
		} else {
			next = setAccountHidden(persisted, target.key, hiding);
			label = target.key;
		}
		const saved = persist(next);
		if (options.json) {
			write(JSON.stringify({ hiddenAccounts: saved.hiddenAccounts, hiddenProviders: saved.hiddenProviders }, null, 2));
		} else {
			write(renderNotice("ok", `${hiding ? "Hidden" : "Showing"} ${label}`, { color, themeId: saved.theme }));
		}
		return;
	}

	if (command === "settings") {
		if (options.interactive) {
			// Launch watch mode directly into the Settings modal.
			const registry = deps.providers ?? (await import("./providers/index.js")).providers;
			const load = deps.loadSnapshot ?? (await import("./quota.js")).loadSnapshot;
			const watch = deps.runWatch ?? (await import("./tui/app.js")).runWatch;
			const launched = await watch({
				providers: registry,
				loadSnapshot: load,
				interval: options.intervalExplicit ? options.interval : persisted.interval,
				showEmail: options.showEmail ? true : persisted.emailDisplay === "full",
				color,
				settings: persisted,
				onSaveSettings: persist,
				openSettings: true,
				showHidden: Boolean(options.all),
			});
			if (launched) return;
			errorOutput.write("Interactive settings need a terminal; showing current configuration.\n");
		}
		if (args[0] === "reset") {
			const saved = typeof deps.saveSettings === "function" ? persist(DEFAULT_SETTINGS) : resetSettings();
			if (options.json) write(JSON.stringify(saved, null, 2));
			else write(renderNotice("ok", "Reset all settings to defaults", { color, themeId: saved.theme }));
			return;
		}
		if (args[0] === "set") {
			const parsedVal = parseSettingValue(args[1], args[2]);
			if (!parsedVal.ok) throw cliError(parsedVal.error);
			const saved = typeof deps.saveSettings === "function"
				? persist({ ...persisted, [args[1]]: parsedVal.value })
				: updateSettings({ [args[1]]: parsedVal.value });
			if (options.json) write(JSON.stringify({ [args[1]]: saved[args[1]] }, null, 2));
			else write(renderNotice("ok", `Set ${args[1]} = ${saved[args[1]]}`, { color, themeId: saved.theme }));
			return;
		}
		if (options.json) {
			write(JSON.stringify(persisted, null, 2));
			return;
		}
		const store = deps.store ?? await import("./credential-store.js");
		const registry = deps.providers ?? (await import("./providers/index.js")).providers;
		const managed = registry.flatMap(item =>
			store.listManagedAccounts(item.id).map(row => ({ provider: item.id, label: row.label })),
		);
		write(renderSettingsTable(persisted, managed, { color, cols: output.columns ?? 92 }));
		return;
	}

	const registry = deps.providers ?? (await import("./providers/index.js")).providers;
	const selected = provider ? registry.filter(item => item.id === provider) : registry;
	if (provider && selected.length === 0) throw cliError(`Unknown provider: ${provider}`);
	const snapshots = deps.snapshots ?? await import("./snapshot.js");

	if (command === "sources") {
		const sources = (await Promise.all(selected.map(item => item.discoverSources()))).flat();
		const cleanSourceText = value => {
			const text = sanitize(typeof value === "string" ? value : "");
			return options.showEmail ? text : text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
				email => snapshots.maskEmail(email) ?? "[redacted]");
		};
		const records = sources.map(source => {
			let location = source.location;
			if (source.kind === "remote") {
				try {
					const url = new URL(location);
					url.username = ""; url.password = ""; url.search = ""; url.hash = "";
					location = url.toString();
				} catch { location = "remote"; }
			}
			return { provider: cleanSourceText(source.provider), label: cleanSourceText(source.label),
				kind: ["managed", "env", "harness", "remote"].includes(source.kind) ? source.kind : "harness",
				location: cleanSourceText(location),
				identityKey: source.identityKey == null ? null : cleanSourceText(source.identityKey),
				writable: Boolean(source.writable) };
		});
		if (options.json) write(JSON.stringify(records, null, 2));
		else if (color) write(renderSourcesTable(records, persisted, { color, cols: output.columns ?? 100 }));
		else for (const source of records) write(`${source.provider}\t${source.label}\t${source.kind}\t${source.writable ? "writable" : "read-only"}\t${source.location}`);
		return;
	}

	if (["accounts", "add", "reauth", "rename", "remove"].includes(command)) {
		const store = deps.store ?? await import("./credential-store.js");
		if (command === "accounts") {
			const seen = new Set();
			const records = selected.flatMap(item => store.listManagedAccounts(item.id).flatMap(row => {
				const identity = `${item.id}:${row.raw.accountId ?? row.raw.email ?? row.label}`;
				if (seen.has(identity)) return [];
				seen.add(identity);
				return [{ provider: item.id, label: snapshots.redactPublicText(row.label),
					email: options.showEmail && snapshots.maskEmail(row.raw.email)
						? snapshots.sanitizeText(row.raw.email, 254) : snapshots.maskEmail(row.raw.email),
					enrollment: row.enrollment, readOnly: row.readOnly }];
			}));
			if (options.json) write(JSON.stringify(records, null, 2));
			else if (color) write(renderAccountsTable(records, persisted, { color, cols: output.columns ?? 92 }));
			else if (!records.length) write("No managed accounts. Use qm <provider> add.");
			else for (const account of records) write(`${account.provider}\t${account.label}\t${account.readOnly ? "reauth required" : "managed"}`);
			return;
		}
		let label = args[0];
		if (command === "add" && !label) {
			if (!process.stdin.isTTY && !deps.promptInput) throw cliError("Provide an account label: qm <provider> add <label>.");
			const prompt = deps.promptInput ?? (await import("./prompts.js")).promptInput;
			label = await prompt("Account label: ");
		}
		if (!label?.trim() || /[\x00-\x1f\x7f]/.test(label)) throw cliError("Provide a non-empty account label without control characters.");
		if (command === "rename") {
			if (!args[1]?.trim() || /[\x00-\x1f\x7f]/.test(args[1])) throw cliError("Provide a valid new label.");
			store.renameManagedAccount(provider, label, args[1]);
		} else if (command === "remove") {
			if (!store.removeManagedAccount(provider, label).removed) throw cliError(`Account '${label}' not found.`);
		} else {
			const existing = store.findManagedAccount(provider, label);
			if (command === "add" && existing) throw cliError(`Account '${label}' already exists. Use reauth.`);
			if (command === "reauth" && !existing) throw cliError(`Account '${label}' not found.`);
			const credential = await selected[0].login({ label });
			const identity = rowIdentity(credential);
			const duplicate = identity && store.listManagedAccounts(provider)
				.find(row => row.label !== label && rowIdentity(row.raw) === identity);
			if (duplicate) {
				const who = snapshots.maskEmail(credential.email);
				throw cliError(`That sign-in is the same ${provider} account as '${duplicate.label}'${who ? ` (${who})` : ""}. `
					+ `Switch accounts in ${SIGN_IN_SITES[provider] ?? "your browser"}, then run ${command} again.`);
			}
			if (command === "add") store.addManagedAccount(provider, { ...credential, label });
			else store.replaceManagedAccount(provider, label, credential);
		}
		const result = { provider, command, label: command === "rename" ? args[1] : label };
		if (options.json) write(JSON.stringify(result));
		else if (color) write(renderNotice("ok", `${provider}: ${command} ${result.label}`, { color, themeId: persisted.theme }));
		else write(`${provider}: ${command} ${result.label}`);
		return;
	}

	const effectiveSettings = normalizeSettings({
		...persisted,
		...(options.theme ? { theme: options.theme } : {}),
		...(options.style ? { cliStyle: options.style } : {}),
		...(options.remaining ? { percentMode: "remaining" } : {}),
		...(options.showEmail ? { emailDisplay: "full" } : {}),
		...(options.intervalExplicit ? { interval: options.interval } : {}),
	});

	const load = deps.loadSnapshot ?? (await import("./quota.js")).loadSnapshot;
	if (command === "watch" && !options.once && !options.json && !options.compact) {
		const watch = deps.runWatch ?? (await import("./tui/app.js")).runWatch;
		if (await watch({
			providers: selected,
			loadSnapshot: load,
			labelFilter: args[0],
			interval: effectiveSettings.interval,
			showEmail: effectiveSettings.emailDisplay === "full",
			color,
			settings: effectiveSettings,
			onSaveSettings: persist,
			openSettings: Boolean(options.openSettings),
			showHidden: Boolean(options.all),
		})) return;
		errorOutput.write("Watch needs an interactive terminal; showing quota once.\n");
	}
	const snapshot = await load({ providers: selected, labelFilter: args[0] });
	const display = snapshots.toDisplaySnapshot(snapshot, { showEmail: effectiveSettings.emailDisplay === "full" });
	if (options.json) { write(JSON.stringify(display, null, 2)); return; }
	const render = deps.render ?? await import("./tui/render.js");
	const timeZone = render.localTimeZone();
	const styleMode = options.compact ? "compact" : effectiveSettings.cliStyle;
	let lines;
	if (styleMode === "compact") {
		lines = render.renderCompact(display, { showEmail: effectiveSettings.emailDisplay === "full", timeZone });
	} else if (styleMode === "classic") {
		lines = render.renderStatic(display, { cols: output.columns ?? 80, color, showEmail: effectiveSettings.emailDisplay === "full", timeZone });
	} else {
		const { renderStaticOverview } = await import("./tui/shell.js");
		lines = renderStaticOverview(display, {
			cols: output.columns ?? 100,
			color,
			showEmail: effectiveSettings.emailDisplay === "full",
			showHidden: Boolean(options.all),
			settings: effectiveSettings,
			providerFilter: provider,
			timeZone,
		});
	}
	write(lines.join("\n"));
}
