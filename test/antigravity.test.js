/**
 * Tests for Google AI Pro / Antigravity quota support.
 * Run with: bun test antigravity.test.js
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
	ANTIGRAVITY_AICODE_URL,
	ANTIGRAVITY_CLOUD_CODE_URL,
	ANTIGRAVITY_METHOD_ID,
	ANTIGRAVITY_TOKEN_URL,
	ANTIGRAVITY_TIMEOUT_MS,
	ANTIGRAVITY_USER_AGENT,
} from "../lib/constants.js";

import {
	normalizeAntigravityAccount,
	splitAntigravityRefresh,
	loadAntigravityAccountsFromEnv,
	loadAntigravityAccountsFromOpenCodeFile,
	loadAntigravityAccountsFromIntegrationDb,
	loadAllAntigravityAccounts,
} from "../lib/antigravity-accounts.js";

import {
	ANTIGRAVITY_API_DISABLED_ERROR,
	normalizeAntigravityQuota,
	fetchAntigravityUsage,
} from "../lib/antigravity-usage.js";
import { safePublicError } from "../lib/snapshot.js";
import { normalizeAntigravityAccount as normalizeSnapshotAccount, toPublicSnapshot } from "../lib/snapshot.js";
import { renderCompact } from "../lib/tui/render.js";

import {
	isAntigravityTokenExpiring,
	refreshAntigravityToken,
	ensureFreshAntigravityToken,
} from "../lib/antigravity-tokens.js";

const QUOTA = {
	groups: [
		{
			displayName: "Gemini Models",
			buckets: [
				{
					bucketId: "gemini-weekly",
					displayName: "Weekly Limit Remaining",
					window: "weekly",
					resetTime: "2026-08-20T21:12:04Z",
					remainingFraction: 0.8171796,
				},
				{
					bucketId: "gemini-5h",
					displayName: "Five Hour Limit Remaining",
					window: "5h",
					resetTime: "2026-08-15T01:30:19Z",
					remainingFraction: 0.0040261,
				},
			],
		},
		{
			displayName: "Claude and GPT models",
			buckets: [
				{
					bucketId: "3p-weekly",
					displayName: "Weekly Limit Remaining",
					window: "weekly",
					resetTime: "2026-08-21T22:06:03Z",
					remainingFraction: 1,
				},
				{
					bucketId: "3p-5h",
					displayName: "Five Hour Limit Remaining",
					window: "5h",
					resetTime: "2026-08-15T03:06:03Z",
					remainingFraction: 1,
				},
			],
		},
	],
};

describe("Antigravity constants", () => {
	test("uses Cloud Code and a positive timeout", () => {
		expect(ANTIGRAVITY_CLOUD_CODE_URL).toBe("https://daily-cloudcode-pa.googleapis.com");
		expect(ANTIGRAVITY_TOKEN_URL).toBe("https://oauth2.googleapis.com/token");
		expect(ANTIGRAVITY_METHOD_ID).toBe("google-ai-pro");
		expect(ANTIGRAVITY_TIMEOUT_MS).toBeGreaterThan(0);
		expect(ANTIGRAVITY_USER_AGENT).toContain("antigravity/cli/");
	});
});

describe("Antigravity account discovery", () => {
	const dbPath = join(tmpdir(), `quotameter-antigravity-${process.pid}.db`);
	const openCodePath = join(tmpdir(), `quotameter-antigravity-${process.pid}.json`);
	let originalRefresh;
	let originalAccounts;
	let originalLabel;

	beforeEach(() => {
		originalRefresh = process.env.ANTIGRAVITY_REFRESH;
		originalAccounts = process.env.ANTIGRAVITY_ACCOUNTS;
		originalLabel = process.env.ANTIGRAVITY_LABEL;
		delete process.env.ANTIGRAVITY_REFRESH;
		delete process.env.ANTIGRAVITY_ACCESS;
		delete process.env.ANTIGRAVITY_ACCOUNTS;
		delete process.env.ANTIGRAVITY_LABEL;
		delete process.env.ANTIGRAVITY_PROJECT;
		writeFileSync(dbPath, "placeholder");
	});

	afterEach(() => {
		if (originalRefresh === undefined) delete process.env.ANTIGRAVITY_REFRESH;
		else process.env.ANTIGRAVITY_REFRESH = originalRefresh;
		if (originalAccounts === undefined) delete process.env.ANTIGRAVITY_ACCOUNTS;
		else process.env.ANTIGRAVITY_ACCOUNTS = originalAccounts;
		if (originalLabel === undefined) delete process.env.ANTIGRAVITY_LABEL;
		else process.env.ANTIGRAVITY_LABEL = originalLabel;
		delete process.env.ANTIGRAVITY_ACCESS;
		delete process.env.ANTIGRAVITY_PROJECT;
		rmSync(dbPath, { force: true });
		rmSync(openCodePath, { force: true });
	});

	test("splits an OpenCode compound refresh token", () => {
		expect(splitAntigravityRefresh("1//abc|canvas-wallaby-dvmxc")).toEqual({
			refresh: "1//abc",
			projectId: "canvas-wallaby-dvmxc",
		});
	});

	test("normalizes a shuvcode google-ai-pro credential", () => {
		expect(normalizeAntigravityAccount({
			type: "oauth",
			methodID: "google-ai-pro",
			access: "ya29.a",
			refresh: "1//abc",
			expires: 1_786_748_153_121,
			metadata: {
				email: "user@gmail.com",
				projectId: "canvas-wallaby-dvmxc",
				paidTier: "g1-pro-tier",
			},
		}, {
			label: "user@gmail.com",
			source: "/tmp/opencode.db",
		})).toMatchObject({
			label: "user@gmail.com",
			access: "ya29.a",
			refresh: "1//abc",
			projectId: "canvas-wallaby-dvmxc",
			email: "user@gmail.com",
			paidTier: "g1-pro-tier",
			source: "/tmp/opencode.db",
		});
	});

	test("ignores Google API-key credentials", () => {
		expect(normalizeAntigravityAccount({ type: "key", key: "AIza" })).toBeNull();
	});

	test("loads environment and OpenCode file accounts", () => {
		process.env.ANTIGRAVITY_REFRESH = "1//env";
		process.env.ANTIGRAVITY_PROJECT = "env-project";
		process.env.ANTIGRAVITY_LABEL = "env";
		writeFileSync(openCodePath, JSON.stringify({
			activeIndex: 0,
			accounts: [{ refreshToken: "1//oc|oc-project", email: "oc@gmail.com" }],
		}));
		expect(loadAntigravityAccountsFromEnv()[0]).toMatchObject({
			label: "env",
			refresh: "1//env",
			projectId: "env-project",
		});
		expect(loadAntigravityAccountsFromOpenCodeFile(openCodePath)[0]).toMatchObject({
			refresh: "1//oc",
			projectId: "oc-project",
			email: "oc@gmail.com",
		});
	});

	test("loads integration credentials through the injectable SQLite seam", async () => {
		let closed = false;
		class FakeDatabase {
			prepare() {
				return {
					all: () => [{
						id: "cred-1",
						label: "user@gmail.com",
						value: JSON.stringify({
							type: "oauth",
							methodID: "google-ai-pro",
							refresh: "1//db",
							access: "ya29.db",
							metadata: { projectId: "db-project" },
						}),
					}],
				};
			}
			close() {
				closed = true;
			}
		}
		const accounts = await loadAntigravityAccountsFromIntegrationDb(dbPath, {
			DatabaseSync: FakeDatabase,
		});
		expect(accounts[0]).toMatchObject({
			label: "user@gmail.com",
			refresh: "1//db",
			projectId: "db-project",
		});
		expect(closed).toBe(true);
	});

	test("prefers a live shuvcode credential over a stale OpenCode file refresh for the same project", async () => {
		writeFileSync(openCodePath, JSON.stringify({
			accounts: [{ refreshToken: "1//stale|canvas-wallaby-dvmxc" }],
		}));
		class FakeDatabase {
			prepare() {
				return {
					all: () => [{
						id: "1",
						label: "user@gmail.com",
						value: JSON.stringify({
							type: "oauth",
							methodID: "google-ai-pro",
							access: "ya29.live",
							refresh: "1//live",
							metadata: { email: "user@gmail.com", projectId: "canvas-wallaby-dvmxc" },
						}),
					}],
				};
			}
			close() {}
		}
		const accounts = await loadAllAntigravityAccounts({
			dbPaths: [dbPath],
			openCodePath,
			DatabaseSync: FakeDatabase,
		});
		expect(accounts).toHaveLength(1);
		expect(accounts[0].access).toBe("ya29.live");
	});

	test("deduplicates the same refresh with environment precedence", async () => {
		process.env.ANTIGRAVITY_REFRESH = "1//same";
		class FakeDatabase {
			prepare() {
				return {
					all: () => [{
						id: "1",
						label: "db",
						value: JSON.stringify({
							type: "oauth",
							methodID: "google-ai-pro",
							refresh: "1//same",
						}),
					}],
				};
			}
			close() {}
		}
		const accounts = await loadAllAntigravityAccounts({
			dbPaths: [dbPath],
			openCodePath: join(tmpdir(), "missing-antigravity.json"),
			DatabaseSync: FakeDatabase,
		});
		expect(accounts).toHaveLength(1);
		expect(accounts[0].source).toBe("env:ANTIGRAVITY_REFRESH");
	});
});

describe("Antigravity quota API", () => {
	const argon = JSON.parse(readFileSync(new URL("./fixtures/antigravity-argon.json", import.meta.url), "utf8"));

	test("keeps Argon quotas separate through HTTP, snapshot, public and terminal output", async () => {
		const before = structuredClone(argon);
		const result = await fetchAntigravityUsage({ access: "fixture-token", projectId: "fixture-project" }, {
			fetchFn: async () => new Response(JSON.stringify(argon)),
		});
		expect(result.success).toBe(true);
		expect(result.usage.groups.map(group => group.id)).toEqual(["gemini", "gemini-4-argon"]);
		const account = normalizeSnapshotAccount({ label: "fixture", email: "fixture@example.com" }, result, "2026-10-22T12:00:00Z");
		expect(account.windows.map(window => [window.label, window.percentRemaining, window.resetsAt])).toEqual([
			["Weekly", 80, "2026-10-26T12:00:00.000Z"],
			["Gemini 4 Argon Weekly", 35, "2026-10-27T12:00:00.000Z"],
			["Gemini 4 Argon 5h", 0, "2026-10-22T15:00:00.000Z"],
		]);
		expect(new Set(account.windows.map(window => window.id)).size).toBe(3);
		expect(account.status).toBe("ok");
		const snapshot = toPublicSnapshot({ complete: true, generatedAt: "2026-10-22T12:00:00Z", providers: [{ id: "antigravity", accounts: [account] }] });
		const text = renderCompact(snapshot, { width: 120, color: false }).join("\n");
		expect(text).toContain("Gemini 4 Argon Weekly");
		expect(JSON.stringify(snapshot)).not.toContain("fixture@example.com");
		expect(argon).toEqual(before);
	});

	test("recognizes snake-case Argon groups and model buckets inside a generic Gemini group", () => {
		const usage = normalizeAntigravityQuota({ groups: [{ display_name: "Gemini 4 Argon", buckets: [{
			bucket_id: "weekly", window: "weekly", remaining_fraction: 0.5,
		}] }] });
		expect(usage.groups[0].id).toBe("gemini-4-argon");
		const grouped = normalizeAntigravityQuota({ groups: [{ id: "gemini", displayName: "Gemini Models", buckets: [{
			bucketId: "gemini-4-argon-weekly", displayName: "Weekly Limit Remaining", window: "weekly", remainingFraction: 0.2,
		}] }] });
		expect(normalizeSnapshotAccount({}, { usage: grouped }).windows[0]).toMatchObject({ label: "Gemini 4 Argon Weekly", percentRemaining: 20, resetsAt: null });
		grouped.groups[0].buckets[0].window = null;
		grouped.groups[0].buckets[0].displayName = "Gemini 4 Argon weekly";
		expect(normalizeSnapshotAccount({}, { usage: grouped }).windows[0].label).toBe("Gemini 4 Argon weekly");
	});

	test("does not invent an Argon quota when the service reports only legacy groups", () => {
		expect(normalizeAntigravityQuota(QUOTA).groups.some(group => group.id.includes("argon"))).toBe(false);
	});

	test("normalizes Gemini and 3P buckets", () => {
		const usage = normalizeAntigravityQuota(QUOTA);
		expect(usage.groups).toHaveLength(2);
		expect(usage.groups[0].id).toBe("gemini");
		expect(usage.groups[0].buckets[1].percentRemaining).toBeCloseTo(0.40261);
		expect(usage.groups[1].id).toBe("3p");
		expect(usage.groups[1].buckets[0].percentRemaining).toBe(100);
	});

	test("a disabled Cloud Code API on the OAuth client's project is reported, not hidden", async () => {
		const disabled = async () => new Response(JSON.stringify({
			error: { code: 403, status: "PERMISSION_DENIED", details: [{ reason: "SERVICE_DISABLED" }] },
		}), { status: 403 });
		const result = await fetchAntigravityUsage({ access: "ya29.secret" }, { fetchFn: disabled });
		expect(result).toMatchObject({ success: false, error: ANTIGRAVITY_API_DISABLED_ERROR, status: 403 });
		expect(safePublicError(result.error)).toBe(ANTIGRAVITY_API_DISABLED_ERROR);

		const denied = async () => new Response("{}", { status: 403 });
		const signIn = await fetchAntigravityUsage({ access: "ya29.secret" }, { fetchFn: denied });
		expect(signIn.error).toBe("Google AI Pro sign-in required");
	});

	test("fetches the aicode quota summary with one bearer-auth GET, no project lookup", async () => {
		const requests = [];
		const result = await fetchAntigravityUsage({ access: "ya29.secret" }, {
			fetchFn: async (url, options) => {
				requests.push({ url, options });
				return { ok: true, status: 200, json: async () => ({ summary: { response: QUOTA } }) };
			},
		});
		expect(requests).toHaveLength(1);
		expect(requests[0].url).toBe(`${ANTIGRAVITY_AICODE_URL}/v1alpha/remote:getUserQuotaSummary`);
		expect(requests[0].options.method).toBe("GET");
		expect(requests[0].options.body).toBeUndefined();
		expect(requests[0].options.headers.Authorization).toBe("Bearer ya29.secret");
		expect(result.success).toBe(true);
		expect(result.usage.groups.map(group => group.id)).toEqual(["gemini", "3p"]);
	});

	test("returns auth errors without leaking tokens", async () => {
		const result = await fetchAntigravityUsage({
			access: "ya29.secret",
			projectId: "proj",
		}, {
			fetchFn: async () => ({ ok: false, status: 401, text: async () => "nope" }),
		});
		expect(result).toEqual({
			success: false,
			error: "Google AI Pro sign-in required",
			status: 401,
		});
	});
});

describe("Antigravity token refresh", () => {
	let originalClientId;
	let originalClientSecret;

	beforeEach(() => {
		originalClientId = process.env.ANTIGRAVITY_CLIENT_ID;
		originalClientSecret = process.env.ANTIGRAVITY_CLIENT_SECRET;
		process.env.ANTIGRAVITY_CLIENT_ID = "test-client-id";
		process.env.ANTIGRAVITY_CLIENT_SECRET = "test-client-secret";
	});

	afterEach(() => {
		if (originalClientId === undefined) delete process.env.ANTIGRAVITY_CLIENT_ID;
		else process.env.ANTIGRAVITY_CLIENT_ID = originalClientId;
		if (originalClientSecret === undefined) delete process.env.ANTIGRAVITY_CLIENT_SECRET;
		else process.env.ANTIGRAVITY_CLIENT_SECRET = originalClientSecret;
	});

	test("treats missing expiry as expiring", () => {
		expect(isAntigravityTokenExpiring("ya29.a", Date.now() + 60_000)).toBe(true);
		expect(isAntigravityTokenExpiring("ya29.a", Date.now() + 10 * 60_000)).toBe(false);
	});

	test("refreshes in memory and keeps the current refresh token", async () => {
		const account = {
			access: "old",
			refresh: "1//same",
			expires: Date.now() - 1000,
		};
		const result = await ensureFreshAntigravityToken(account, {
			fetchFn: async (url, options) => {
				expect(url).toBe(ANTIGRAVITY_TOKEN_URL);
				expect(options.body.get("refresh_token")).toBe("1//same");
				return {
					ok: true,
					text: async () => JSON.stringify({ access_token: "ya29.new", expires_in: 3600 }),
				};
			},
		});
		expect(result).toEqual({ ok: true, refreshed: true });
		expect(account.access).toBe("ya29.new");
		expect(account.refresh).toBe("1//same");
	});

	test("requires a configured OAuth client", async () => {
		delete process.env.ANTIGRAVITY_CLIENT_ID;
		delete process.env.ANTIGRAVITY_CLIENT_SECRET;
		const result = await refreshAntigravityToken("1//x", {
			fetchFn: async () => {
				throw new Error("should not fetch");
			},
		});
		expect(result.error).toContain("ANTIGRAVITY_CLIENT_ID");
	});

	test("refresh HTTP errors stay status-prefixed", async () => {
		const result = await refreshAntigravityToken("1//x", {
			fetchFn: async () => ({
				ok: false,
				status: 400,
				text: async () => '{"error":"invalid_grant"}',
			}),
		});
		expect(result.error).toContain("HTTP 400");
	});
});
