/**
 * Claude account discovery. Read-only: nothing here writes.
 *
 * OAuth only: a row without an OAuth token is not a usable account.
 * Depends on: lib/container.js
 */

import { readMultiAccountContainer } from "./container.js";

/**
 * Project a raw store row onto the fields the Claude adapter reads.
 * @param {unknown} raw
 * @param {string} source
 * @returns {object | null}
 */
export function normalizeClaudeAccount(raw, source) {
	if (!raw || typeof raw !== "object") return null;
	const label = raw.label ?? null;
	const oauthToken = raw.oauthToken ?? raw.oauth_token ?? raw.accessToken ?? raw.access_token ?? null;
	const orgId = raw.orgId ?? raw.org_id ?? null;
	const oauthRefreshToken = raw.oauthRefreshToken ?? raw.oauth_refresh_token ?? null;
	const oauthExpiresAt = raw.oauthExpiresAt ?? raw.oauth_expires_at ?? null;
	const oauthScopes = raw.oauthScopes ?? raw.oauth_scopes ?? null;
	const subscriptionType = raw.subscriptionType ?? raw.subscription_type ?? null;
	const rateLimitTier = raw.rateLimitTier ?? raw.rate_limit_tier ?? null;
	const planOverride = raw.planOverride ?? raw.plan_override ?? raw.displayPlan ?? null;
	const accountUuid = raw.accountUuid ?? raw.account_uuid ?? null;
	const email = raw.email ?? null;
	return {
		label,
		oauthToken,
		orgId,
		oauthRefreshToken,
		oauthExpiresAt,
		oauthScopes,
		subscriptionType,
		rateLimitTier,
		planOverride,
		accountUuid,
		email,
		source,
	};
}

/**
 * @param {object | null} account
 * @returns {boolean}
 */
export function isValidClaudeAccount(account) {
	if (!account?.label) return false;
	return Boolean(account.oauthToken);
}

export function loadClaudeAccountsFromEnv() {
	const envAccounts = process.env.CLAUDE_ACCOUNTS;
	if (!envAccounts) return [];

	try {
		const parsed = JSON.parse(envAccounts);
		const accounts = Array.isArray(parsed) ? parsed : parsed?.accounts ?? [];
		return accounts
			.map(a => normalizeClaudeAccount(a, "env"))
			.filter(a => a && isValidClaudeAccount(a));
	} catch {
		console.error("Warning: CLAUDE_ACCOUNTS env var is not valid JSON");
		return [];
	}
}

export function loadClaudeAccountsFromFile(filePath) {
	const container = readMultiAccountContainer(filePath);
	if (!container.exists) return [];
	return container.accounts
		.map(a => normalizeClaudeAccount(a, filePath))
		.filter(a => a && isValidClaudeAccount(a));
}
