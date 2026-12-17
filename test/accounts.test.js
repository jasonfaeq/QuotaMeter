/**
 * Account loading and validation tests.
 * Run with: bun test test/accounts.test.js
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
	isValidAccount,
	loadAccountsFromEnv,
	loadAccountsFromFile,
} from "../lib/codex-accounts.js";

import {
	isValidClaudeAccount,
	loadClaudeAccountsFromEnv,
	loadClaudeAccountsFromFile,
} from "../lib/claude-accounts.js";

import {
	readClaudeCodeAccount,
	loadClaudeOAuthFromEnv,
	loadClaudeOAuthFromClaudeCode,
} from "../lib/claude-usage.js";

function createMockAccessToken(accountId, email = "test@example.com", planType = "plus") {
	const header = { alg: "RS256", typ: "JWT" };
	const payload = {
		"https://api.openai.com/auth": {
			chatgpt_account_id: accountId,
			chatgpt_plan_type: planType,
		},
		"https://api.openai.com/profile": {
			email,
		},
	};
	const headerB64 = Buffer.from(JSON.stringify(header)).toString("base64");
	const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64");
	return `${headerB64}.${payloadB64}.fake_signature`;
}

const MOCK_ACCOUNT_ID = "acc_12345";
const MOCK_ACCESS_TOKEN = createMockAccessToken(MOCK_ACCOUNT_ID);
const MOCK_REFRESH_TOKEN = "refresh_token_123";

// ─────────────────────────────────────────────────────────────────────────────
// Account validation tests
// ─────────────────────────────────────────────────────────────────────────────

describe("isValidAccount", () => {
	test("returns truthy for valid account with all required fields", () => {
		const account = {
			label: "test",
			accountId: MOCK_ACCOUNT_ID,
			access: MOCK_ACCESS_TOKEN,
			refresh: MOCK_REFRESH_TOKEN,
		};
		expect(isValidAccount(account)).toBeTruthy();
	});

	test("returns falsy for account missing label", () => {
		const account = {
			accountId: MOCK_ACCOUNT_ID,
			access: MOCK_ACCESS_TOKEN,
			refresh: MOCK_REFRESH_TOKEN,
		};
		expect(isValidAccount(account)).toBeFalsy();
	});

	test("returns falsy for account missing access token", () => {
		const account = {
			label: "test",
			accountId: MOCK_ACCOUNT_ID,
			refresh: MOCK_REFRESH_TOKEN,
		};
		expect(isValidAccount(account)).toBeFalsy();
	});

	test("returns falsy for account missing refresh token", () => {
		const account = {
			label: "test",
			accountId: MOCK_ACCOUNT_ID,
			access: MOCK_ACCESS_TOKEN,
		};
		expect(isValidAccount(account)).toBeFalsy();
	});

	test("returns falsy for null input", () => {
		expect(isValidAccount(null)).toBeFalsy();
	});

	test("returns falsy for non-object input", () => {
		expect(isValidAccount("string")).toBeFalsy();
		expect(isValidAccount(123)).toBeFalsy();
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Claude account validation tests
// ─────────────────────────────────────────────────────────────────────────────

describe("isValidClaudeAccount", () => {
	test("returns truthy for valid account with oauthToken", () => {
		const account = {
			label: "claude",
			oauthToken: "oauth-token",
		};
		expect(isValidClaudeAccount(account)).toBeTruthy();
	});

	test("returns falsy for account missing label", () => {
		const account = {
			oauthToken: "oauth-token",
		};
		expect(isValidClaudeAccount(account)).toBeFalsy();
	});

	test("returns falsy for account missing tokens", () => {
		const account = {
			label: "claude",
		};
		expect(isValidClaudeAccount(account)).toBeFalsy();
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// loadAccountsFromEnv tests
// ─────────────────────────────────────────────────────────────────────────────

describe("loadAccountsFromEnv", () => {
	let originalEnv;

	beforeEach(() => {
		originalEnv = process.env.CODEX_ACCOUNTS;
	});

	afterEach(() => {
		if (originalEnv === undefined) {
			delete process.env.CODEX_ACCOUNTS;
		} else {
			process.env.CODEX_ACCOUNTS = originalEnv;
		}
	});

	test("returns empty array when CODEX_ACCOUNTS not set", () => {
		delete process.env.CODEX_ACCOUNTS;
		const accounts = loadAccountsFromEnv();
		expect(accounts).toEqual([]);
	});

	test("returns accounts from JSON array format", () => {
		const mockAccounts = [
			{ label: "env-account", accountId: MOCK_ACCOUNT_ID, access: MOCK_ACCESS_TOKEN, refresh: MOCK_REFRESH_TOKEN },
		];
		process.env.CODEX_ACCOUNTS = JSON.stringify(mockAccounts);
		
		const accounts = loadAccountsFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("env-account");
		expect(accounts[0].source).toBe("env");
	});

	test("returns accounts from {accounts: [...]} format", () => {
		const mockData = {
			accounts: [
				{ label: "env-account-2", accountId: MOCK_ACCOUNT_ID, access: MOCK_ACCESS_TOKEN, refresh: MOCK_REFRESH_TOKEN },
			],
		};
		process.env.CODEX_ACCOUNTS = JSON.stringify(mockData);
		
		const accounts = loadAccountsFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("env-account-2");
		expect(accounts[0].source).toBe("env");
	});

	test("returns empty array for invalid JSON", () => {
		process.env.CODEX_ACCOUNTS = "not valid json {";
		const accounts = loadAccountsFromEnv();
		expect(accounts).toEqual([]);
	});

	test("filters out invalid accounts", () => {
		const mockAccounts = [
			{ label: "valid", accountId: MOCK_ACCOUNT_ID, access: MOCK_ACCESS_TOKEN, refresh: MOCK_REFRESH_TOKEN },
			{ label: "invalid-no-access", accountId: MOCK_ACCOUNT_ID, refresh: MOCK_REFRESH_TOKEN },
		];
		process.env.CODEX_ACCOUNTS = JSON.stringify(mockAccounts);
		
		const accounts = loadAccountsFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("valid");
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// loadClaudeAccountsFromEnv tests
// ─────────────────────────────────────────────────────────────────────────────

describe("loadClaudeAccountsFromEnv", () => {
	let originalEnv;

	beforeEach(() => {
		originalEnv = process.env.CLAUDE_ACCOUNTS;
	});

	afterEach(() => {
		if (originalEnv === undefined) {
			delete process.env.CLAUDE_ACCOUNTS;
		} else {
			process.env.CLAUDE_ACCOUNTS = originalEnv;
		}
	});

	test("returns empty array when CLAUDE_ACCOUNTS not set", () => {
		delete process.env.CLAUDE_ACCOUNTS;
		const accounts = loadClaudeAccountsFromEnv();
		expect(accounts).toEqual([]);
	});

	test("returns accounts from JSON array format", () => {
		const mockAccounts = [
			{ label: "claude-env", oauthToken: "sk-ant-oat-123" },
		];
		process.env.CLAUDE_ACCOUNTS = JSON.stringify(mockAccounts);

		const accounts = loadClaudeAccountsFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("claude-env");
		expect(accounts[0].source).toBe("env");
	});

	test("returns accounts from {accounts: [...]} format", () => {
		const mockData = {
			accounts: [
				{ label: "claude-env-2", oauthToken: "oauth-token" },
			],
		};
		process.env.CLAUDE_ACCOUNTS = JSON.stringify(mockData);

		const accounts = loadClaudeAccountsFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("claude-env-2");
		expect(accounts[0].source).toBe("env");
	});

	test("returns empty array for invalid JSON", () => {
		process.env.CLAUDE_ACCOUNTS = "not valid json {";
		const accounts = loadClaudeAccountsFromEnv();
		expect(accounts).toEqual([]);
	});

	test("filters out invalid accounts", () => {
		const mockAccounts = [
			{ label: "valid", oauthToken: "sk-ant-oat-123" },
			{ label: "invalid-no-auth" },
		];
		process.env.CLAUDE_ACCOUNTS = JSON.stringify(mockAccounts);

		const accounts = loadClaudeAccountsFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("valid");
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// loadAccountsFromFile tests
// ─────────────────────────────────────────────────────────────────────────────

describe("loadAccountsFromFile", () => {
	const testDir = join(tmpdir(), "quotameter-test-" + Date.now());
	const testFile = join(testDir, "accounts.json");

	beforeEach(() => {
		mkdirSync(testDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(testDir, { recursive: true, force: true });
	});

	test("returns empty array for non-existent file", () => {
		const accounts = loadAccountsFromFile("/nonexistent/path/accounts.json");
		expect(accounts).toEqual([]);
	});

	test("returns accounts from JSON array format", () => {
		const mockAccounts = [
			{ label: "file-account", accountId: MOCK_ACCOUNT_ID, access: MOCK_ACCESS_TOKEN, refresh: MOCK_REFRESH_TOKEN },
		];
		writeFileSync(testFile, JSON.stringify(mockAccounts));
		
		const accounts = loadAccountsFromFile(testFile);
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("file-account");
		expect(accounts[0].source).toBe(testFile);
	});

	test("returns accounts from {accounts: [...]} format", () => {
		const mockData = {
			accounts: [
				{ label: "file-account-2", accountId: MOCK_ACCOUNT_ID, access: MOCK_ACCESS_TOKEN, refresh: MOCK_REFRESH_TOKEN },
			],
		};
		writeFileSync(testFile, JSON.stringify(mockData));
		
		const accounts = loadAccountsFromFile(testFile);
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("file-account-2");
		expect(accounts[0].source).toBe(testFile);
	});

	test("returns empty array for invalid JSON file", () => {
		writeFileSync(testFile, "not valid json");
		const accounts = loadAccountsFromFile(testFile);
		expect(accounts).toEqual([]);
	});

	test("preserves extra fields from accounts", () => {
		const mockAccounts = [
			{ label: "account", accountId: MOCK_ACCOUNT_ID, access: MOCK_ACCESS_TOKEN, refresh: MOCK_REFRESH_TOKEN, expires: 123456, customField: "preserved" },
		];
		writeFileSync(testFile, JSON.stringify(mockAccounts));
		
		const accounts = loadAccountsFromFile(testFile);
		expect(accounts[0].expires).toBe(123456);
		expect(accounts[0].customField).toBe("preserved");
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// loadClaudeAccountsFromFile tests
// ─────────────────────────────────────────────────────────────────────────────

describe("loadClaudeAccountsFromFile", () => {
	const testDir = join(tmpdir(), "quotameter-claude-test-" + Date.now());
	const testFile = join(testDir, "claude-accounts.json");

	beforeEach(() => {
		mkdirSync(testDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(testDir, { recursive: true, force: true });
	});

	test("returns empty array for non-existent file", () => {
		const accounts = loadClaudeAccountsFromFile("/nonexistent/path/claude-accounts.json");
		expect(accounts).toEqual([]);
	});

	test("returns accounts from JSON array format", () => {
		const mockAccounts = [
			{ label: "file-claude", oauthToken: "sk-ant-oat-123" },
		];
		writeFileSync(testFile, JSON.stringify(mockAccounts));

		const accounts = loadClaudeAccountsFromFile(testFile);
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("file-claude");
		expect(accounts[0].source).toBe(testFile);
	});

	test("returns accounts from {accounts: [...]} format", () => {
		const mockData = {
			accounts: [
				{ label: "file-claude-2", oauthToken: "oauth-token" },
			],
		};
		writeFileSync(testFile, JSON.stringify(mockData));

		const accounts = loadClaudeAccountsFromFile(testFile);
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("file-claude-2");
		expect(accounts[0].source).toBe(testFile);
	});

	test("returns empty array for invalid JSON file", () => {
		writeFileSync(testFile, "not valid json");
		const accounts = loadClaudeAccountsFromFile(testFile);
		expect(accounts).toEqual([]);
	});

	test("filters out invalid accounts", () => {
		const mockData = {
			accounts: [
				{ label: "valid", oauthToken: "sk-ant-oat-123" },
				{ label: "invalid-no-auth" },
			],
		};
		writeFileSync(testFile, JSON.stringify(mockData));

		const accounts = loadClaudeAccountsFromFile(testFile);
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("valid");
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Claude OAuth loading tests
// ─────────────────────────────────────────────────────────────────────────────

describe("loadClaudeOAuthFromEnv", () => {
	let originalEnv;

	beforeEach(() => {
		originalEnv = process.env.CLAUDE_OAUTH_ACCOUNTS;
	});

	afterEach(() => {
		if (originalEnv === undefined) {
			delete process.env.CLAUDE_OAUTH_ACCOUNTS;
		} else {
			process.env.CLAUDE_OAUTH_ACCOUNTS = originalEnv;
		}
	});

	test("returns empty array when CLAUDE_OAUTH_ACCOUNTS not set", () => {
		delete process.env.CLAUDE_OAUTH_ACCOUNTS;
		const accounts = loadClaudeOAuthFromEnv();
		expect(accounts).toEqual([]);
	});

	test("returns accounts from JSON array format", () => {
		const mockAccounts = [
			{ label: "oauth-env", accessToken: "sk-ant-oat-123" },
		];
		process.env.CLAUDE_OAUTH_ACCOUNTS = JSON.stringify(mockAccounts);

		const accounts = loadClaudeOAuthFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("oauth-env");
		expect(accounts[0].source).toBe("env:CLAUDE_OAUTH_ACCOUNTS");
	});

	test("returns accounts from {accounts: [...]} format", () => {
		const mockData = {
			accounts: [
				{ label: "oauth-env-2", accessToken: "sk-ant-oat-456" },
			],
		};
		process.env.CLAUDE_OAUTH_ACCOUNTS = JSON.stringify(mockData);

		const accounts = loadClaudeOAuthFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("oauth-env-2");
	});

	test("returns empty array for invalid JSON", () => {
		process.env.CLAUDE_OAUTH_ACCOUNTS = "not valid json {";
		const accounts = loadClaudeOAuthFromEnv();
		expect(accounts).toEqual([]);
	});

	test("filters out accounts missing label or accessToken", () => {
		const mockAccounts = [
			{ label: "valid", accessToken: "sk-ant-oat-123" },
			{ label: "no-token" },
			{ accessToken: "sk-ant-oat-456" },
		];
		process.env.CLAUDE_OAUTH_ACCOUNTS = JSON.stringify(mockAccounts);

		const accounts = loadClaudeOAuthFromEnv();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("valid");
	});
});

describe("loadClaudeOAuthFromClaudeCode", () => {
	const testDir = join(tmpdir(), "quotameter-claude-oauth-test-" + Date.now());
	const testCredentialsFile = join(testDir, ".credentials.json");
	let originalEnv;

	beforeEach(() => {
		mkdirSync(testDir, { recursive: true });
		originalEnv = process.env.CLAUDE_CREDENTIALS_PATH;
		process.env.CLAUDE_CREDENTIALS_PATH = testCredentialsFile;
	});

	afterEach(() => {
		rmSync(testDir, { recursive: true, force: true });
		if (originalEnv === undefined) {
			delete process.env.CLAUDE_CREDENTIALS_PATH;
		} else {
			process.env.CLAUDE_CREDENTIALS_PATH = originalEnv;
		}
	});

	test("returns empty array when credentials file not found", () => {
		const accounts = loadClaudeOAuthFromClaudeCode();
		expect(accounts).toEqual([]);
	});

	test("returns account with OAuth credentials and user:profile scope", () => {
		const mockCredentials = {
			claudeAiOauth: {
				accessToken: "sk-ant-oat-123",
				refreshToken: "sk-ant-ort-456",
				expiresAt: Date.now() + 3600000,
				scopes: ["user:inference", "user:profile"],
				subscriptionType: "max",
				rateLimitTier: "default_claude_max_20x",
			},
		};
		writeFileSync(testCredentialsFile, JSON.stringify(mockCredentials));

		const accounts = loadClaudeOAuthFromClaudeCode();
		expect(accounts.length).toBe(1);
		expect(accounts[0].label).toBe("claude-code");
		expect(accounts[0].accessToken).toBe("sk-ant-oat-123");
		expect(accounts[0].subscriptionType).toBe("max");
		expect(accounts[0].source).toBe(testCredentialsFile);
	});

	test("returns empty array when missing user:profile scope", () => {
		const mockCredentials = {
			claudeAiOauth: {
				accessToken: "sk-ant-oat-123",
				scopes: ["user:inference"], // Missing user:profile
			},
		};
		writeFileSync(testCredentialsFile, JSON.stringify(mockCredentials));

		const accounts = loadClaudeOAuthFromClaudeCode();
		expect(accounts).toEqual([]);
	});

	test("returns empty array when accessToken is missing", () => {
		const mockCredentials = {
			claudeAiOauth: {
				refreshToken: "sk-ant-ort-456",
				scopes: ["user:profile"],
			},
		};
		writeFileSync(testCredentialsFile, JSON.stringify(mockCredentials));

		const accounts = loadClaudeOAuthFromClaudeCode();
		expect(accounts).toEqual([]);
	});
});

describe("readClaudeCodeAccount", () => {
	test("reads the account id and email stored beside Claude Code credentials", () => {
		const root = join(tmpdir(), `quotameter-claude-config-${process.pid}`);
		mkdirSync(join(root, ".claude"), { recursive: true });
		try {
			const credentials = join(root, ".claude", ".credentials.json");
			expect(readClaudeCodeAccount(credentials)).toEqual({ accountUuid: null, email: null });
			writeFileSync(join(root, ".claude.json"), JSON.stringify({
				oauthAccount: { accountUuid: "uuid-1", emailAddress: "me@example.test", organizationUuid: "org-1" },
			}));
			expect(readClaudeCodeAccount(credentials)).toEqual({ accountUuid: "uuid-1", email: "me@example.test" });
			writeFileSync(join(root, ".claude.json"), "{ not json");
			expect(readClaudeCodeAccount(credentials)).toEqual({ accountUuid: null, email: null });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
