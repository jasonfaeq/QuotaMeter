/**
 * Claude OAuth usage API fetch and external harness discovery.
 * Depends on: lib/constants.js, lib/paths.js
 *
 * OAuth only. Harness OAuth tokens are read-only: an expired one is reported as needing re-enrollment, never refreshed here.
 */

import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import {
	CLAUDE_CREDENTIALS_PATH,
	CLAUDE_TIMEOUT_MS,
	CLAUDE_OAUTH_USAGE_URL,
	CLAUDE_OAUTH_PROFILE_URL,
	CLAUDE_OAUTH_VERSION,
	CLAUDE_OAUTH_BETA,
} from "./constants.js";
import { getOpencodeAuthPath } from "./paths.js";

/**
 * Read the Claude Code OAuth credential, if it can reach the usage API.
 * @returns {object[]}
 */
/**
 * Read the account identity Claude Code stores beside its credentials
 * (`~/.claude.json` for `~/.claude/.credentials.json`). Identity only; no tokens.
 * @param {string} credentialsPath
 * @returns {{ accountUuid: string | null, email: string | null }}
 */
export function readClaudeCodeAccount(credentialsPath) {
	const configPath = join(dirname(dirname(credentialsPath)), ".claude.json");
	try {
		const account = JSON.parse(readFileSync(configPath, "utf-8"))?.oauthAccount;
		return {
			accountUuid: typeof account?.accountUuid === "string" && account.accountUuid ? account.accountUuid : null,
			email: typeof account?.emailAddress === "string" && account.emailAddress ? account.emailAddress : null,
		};
	} catch {
		return { accountUuid: null, email: null };
	}
}

/**
 * Fetch the Anthropic account behind an OAuth access token.
 * @param {string} accessToken
 * @param {{ fetchFn?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ accountUuid: string, email: string | null } | null>}
 */
export async function fetchClaudeProfile(accessToken, options = {}) {
	if (!accessToken) return null;
	const fetchFn = options.fetchFn ?? fetch;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? CLAUDE_TIMEOUT_MS);
	try {
		const response = await fetchFn(CLAUDE_OAUTH_PROFILE_URL, {
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"anthropic-beta": CLAUDE_OAUTH_BETA,
				Accept: "application/json",
			},
			signal: controller.signal,
		});
		if (!response.ok) return null;
		const account = (await response.json())?.account;
		if (typeof account?.uuid !== "string" || !account.uuid) return null;
		return { accountUuid: account.uuid, email: typeof account.email === "string" && account.email ? account.email : null };
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

export function loadClaudeOAuthFromClaudeCode() {
	const credentialsPath = process.env.CLAUDE_CREDENTIALS_PATH || CLAUDE_CREDENTIALS_PATH;
	if (!existsSync(credentialsPath)) return [];

	try {
		const raw = readFileSync(credentialsPath, "utf-8");
		const parsed = JSON.parse(raw);
		const oauth = parsed?.claudeAiOauth ?? parsed?.claude_ai_oauth;

		if (!oauth?.accessToken) return [];

		// Check if token has user:profile scope (required for usage API)
		const scopes = oauth.scopes ?? [];
		if (!scopes.includes("user:profile")) {
			return [];
		}

		const identity = readClaudeCodeAccount(credentialsPath);
		return [{
			label: "claude-code",
			accountUuid: identity.accountUuid,
			email: identity.email,
			accessToken: oauth.accessToken,
			refreshToken: oauth.refreshToken,
			expiresAt: oauth.expiresAt,
			subscriptionType: oauth.subscriptionType,
			rateLimitTier: oauth.rateLimitTier,
			scopes,
			source: credentialsPath,
		}];
	} catch {
		return [];
	}
}

/**
 * Load Claude OAuth account from OpenCode auth.json
 * @returns {Array<{ label: string, accessToken: string, refreshToken?: string, expiresAt?: number, source: string }>}
 */
export function loadClaudeOAuthFromOpenCode() {
	const authPath = getOpencodeAuthPath();
	if (!existsSync(authPath)) return [];

	try {
		const raw = readFileSync(authPath, "utf-8");
		const parsed = JSON.parse(raw);
		const anthropic = parsed?.anthropic;

		if (!anthropic?.access) return [];

		return [{
			label: "opencode",
			accessToken: anthropic.access,
			refreshToken: anthropic.refresh,
			expiresAt: anthropic.expires,
			source: authPath,
		}];
	} catch {
		return [];
	}
}

/**
 * Load Claude OAuth accounts from environment variable
 * Format: JSON array with { label, accessToken, refreshToken?, ... }
 * @returns {Array<{ label: string, accessToken: string, ... }>}
 */
export function loadClaudeOAuthFromEnv() {
	const envAccounts = process.env.CLAUDE_OAUTH_ACCOUNTS;
	if (!envAccounts) return [];

	try {
		const parsed = JSON.parse(envAccounts);
		const accounts = Array.isArray(parsed) ? parsed : parsed?.accounts ?? [];
		return accounts
			.filter(a => a?.label && a?.accessToken)
			.map(a => ({ ...a, source: "env:CLAUDE_OAUTH_ACCOUNTS" }));
	} catch {
		return [];
	}
}

/**
 * Fetch Claude usage via OAuth API (official endpoint)
 * Endpoint: GET https://api.anthropic.com/api/oauth/usage
 * Required headers:
 *   - Authorization: Bearer <access_token>
 *   - anthropic-version: 2023-06-01
 *   - anthropic-beta: oauth-2025-04-20
 * @param {string} accessToken - OAuth access token with user:profile scope
 * @returns {Promise<{ success: boolean, data?: object, error?: string }>}
 */
const usageCooldowns = new Map();
const RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000;
/**
 * Minimum time between live usage reads for one credential. Anthropic
 * rate-limits this endpoint aggressively, so faster callers (watch mode, the
 * server) reuse the last successful response within this window.
 */
export const CLAUDE_USAGE_MIN_INTERVAL_MS = 2 * 60 * 1000;
/** Last successful usage response per credential hash: { at, data }. */
const usageCache = new Map();

function rateLimitResult(retryAt, now) {
	return { success: false, status: 429, retryAt,
		error: `Rate limited; retry in ${Math.max(1, Math.ceil((retryAt - now) / 1000))} seconds` };
}

/**
 * Fetch usage, respecting an account-specific cooldown after HTTP 429 and
 * reusing a successful response younger than `minIntervalMs`.
 */
export async function fetchClaudeOAuthUsage(accessToken, options = {}) {
	const now = options.now?.() ?? Date.now();
	const minInterval = options.minIntervalMs ?? CLAUDE_USAGE_MIN_INTERVAL_MS;
	const key = createHash("sha256").update(accessToken).digest("hex");
	const cached = usageCache.get(key);
	if (cached && now - cached.at < minInterval) return { success: true, data: cached.data };
	const retryAt = usageCooldowns.get(key);
	if (retryAt > now) return rateLimitResult(retryAt, now);
	for (const [storedKey, deadline] of usageCooldowns) {
		if (deadline <= now) usageCooldowns.delete(storedKey);
	}
	for (const [storedKey, entry] of usageCache) {
		if (now - entry.at >= minInterval) usageCache.delete(storedKey);
	}
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), CLAUDE_TIMEOUT_MS);

	try {
		const res = await (options.fetchFn ?? fetch)(CLAUDE_OAUTH_USAGE_URL, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"anthropic-version": CLAUDE_OAUTH_VERSION,
				"anthropic-beta": CLAUDE_OAUTH_BETA,
			},
			signal: controller.signal,
		});

		if (res.status === 429) {
			const header = res.headers?.get("retry-after");
			const seconds = header === null || header === undefined ? NaN : Number(header);
			const requestedAt = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(header ?? "");
			const deadline = Math.max(now + RATE_LIMIT_COOLDOWN_MS, Number.isFinite(requestedAt) ? requestedAt : 0);
			usageCooldowns.set(key, deadline);
			await res.body?.cancel();
			return rateLimitResult(deadline, now);
		}
		if (!res.ok) {
			const body = await res.text().catch(() => "");
			return {
				success: false,
				error: `HTTP ${res.status}: ${body.slice(0, 200) || res.statusText}`,
			};
		}

		const data = await res.json();
		usageCache.set(key, { at: now, data });
		return { success: true, data };
	} catch (err) {
		const message = err.name === "AbortError" ? "Request timed out" : err.message;
		return { success: false, error: message };
	} finally {
		clearTimeout(timeout);
	}
}
