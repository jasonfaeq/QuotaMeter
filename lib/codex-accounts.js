/**
 * Codex account discovery. Read-only: nothing here writes.
 * Depends on: lib/jwt.js, lib/container.js, lib/paths.js
 */

import { existsSync, readFileSync } from "node:fs";
import { extractAccountId } from "./jwt.js";
import { readMultiAccountContainer } from "./container.js";
import { getCodexCliAuthPath } from "./paths.js";

/**
 * Load accounts from CODEX_ACCOUNTS environment variable
 * @returns {Array<{label: string, accountId: string, access: string, refresh: string, expires?: number, source: string}>}
 */
export function loadAccountsFromEnv() {
	const envAccounts = process.env.CODEX_ACCOUNTS;
	if (!envAccounts) return [];

	try {
		const parsed = JSON.parse(envAccounts);
		const accounts = Array.isArray(parsed) ? parsed : parsed?.accounts ?? [];
		return accounts
			.filter(isValidAccount)
			.map(a => ({ ...a, source: "env" }));
	} catch {
		console.error("Warning: CODEX_ACCOUNTS env var is not valid JSON");
		return [];
	}
}

/**
 * Load accounts from a multi-account JSON file
 * @param {string} filePath - Path to the JSON file
 * @returns {Array<{label: string, accountId: string, access: string, refresh: string, expires?: number, source: string}>}
 */
export function loadAccountsFromFile(filePath) {
	const container = readMultiAccountContainer(filePath);
	if (!container.exists) return [];
	return container.accounts
		.filter(isValidAccount)
		.map(a => ({ ...a, source: filePath }));
}

/**
 * Load account from Codex CLI auth.json (single account format)
 * Returns array with single account for consistency with other loaders
 * @returns {Array<{label: string, accountId: string, access: string, refresh: string, expires?: number, source: string}>}
 */
export function loadAccountFromCodexCli() {
	const codexAuthPath = getCodexCliAuthPath();
	if (!existsSync(codexAuthPath)) return [];

	try {
		const raw = readFileSync(codexAuthPath, "utf-8");
		const parsed = JSON.parse(raw);
		const tokens = parsed?.tokens;

		if (!tokens?.access_token || !tokens?.refresh_token) {
			return [];
		}

		const accountId = typeof tokens.account_id === "string" && tokens.account_id
			? tokens.account_id
			: extractAccountId(tokens.access_token);
		if (!accountId) {
			return [];
		}

		return [{
			label: "codex-cli",
			accountId,
			access: tokens.access_token,
			refresh: tokens.refresh_token,
			expires: tokens.expires_at ? tokens.expires_at * 1000 : Date.now() - 1000,
			source: codexAuthPath,
		}];
	} catch {
		return [];
	}
}

export function isValidAccount(a) {
	return a?.label && a?.accountId && a?.access && a?.refresh;
}
