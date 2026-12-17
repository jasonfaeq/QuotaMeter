/**
 * CLI constant, Codex reset credit, and package metadata tests.
 * Run with: bun test test/format.test.js
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
	PRIMARY_CMD,
	USAGE_URL,
	RESET_CREDITS_URL,
} from "../lib/constants.js";

import {
	fetchResetCredits,
	fetchUsage,
	mergeResetCredits,
} from "../lib/codex-usage.js";

import {
	buildChecks,
	checkFilesArrayExists,
	checkPackageName,
	checkRequiredFiles,
} from "../scripts/preflight.js";

// ─────────────────────────────────────────────────────────────────────────────
// CLI constants tests
// ─────────────────────────────────────────────────────────────────────────────

describe("PRIMARY_CMD constant", () => {
	test("equals 'quotameter'", () => {
		expect(PRIMARY_CMD).toBe("quotameter");
	});

	test("Codex usage endpoints point to the wham backend", () => {
		expect(USAGE_URL).toBe("https://chatgpt.com/backend-api/wham/usage");
		expect(RESET_CREDITS_URL).toBe(
			"https://chatgpt.com/backend-api/wham/rate-limit-reset-credits"
		);
	});
});

describe("Codex banked reset usage", () => {
	test("mergeResetCredits preserves the usage summary and adds credit details", () => {
		const usage = {
			rate_limit_reset_credits: { available_count: 2, resets_to_redeem: 1 },
		};
		const details = {
			available_count: 2,
			total_earned_count: 4,
			credits: [{ id: "credit_1", expires_at: "2026-07-27T12:00:00Z" }],
		};

		expect(mergeResetCredits(usage, details)).toEqual({
			rate_limit_reset_credits: {
				available_count: 2,
				resets_to_redeem: 1,
				total_earned_count: 4,
				credits: details.credits,
			},
		});
	});

	test("fetchResetCredits sends the required Codex Desktop headers", async () => {
		const originalFetch = globalThis.fetch;
		let request;
		globalThis.fetch = async (url, options) => {
			request = { url, options };
			return {
				ok: true,
				json: async () => ({ available_count: 0, credits: [] }),
			};
		};

		try {
			await fetchResetCredits({ access: "token", accountId: "acct_1" });
			expect(request.url).toBe(RESET_CREDITS_URL);
			expect(request.options.headers.Authorization).toBe("Bearer token");
			expect(request.options.headers["OpenAI-Beta"]).toBe("codex-1");
			expect(request.options.headers.originator).toBe("Codex Desktop");
			expect(request.options.headers["chatgpt-account-id"]).toBe("acct_1");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("fetchUsage enriches quota usage and tolerates reset-credit failures", async () => {
		const originalFetch = globalThis.fetch;
		let resetCreditsShouldFail = false;
		globalThis.fetch = async url => {
			if (url === RESET_CREDITS_URL) {
				return resetCreditsShouldFail
					? { ok: false, status: 403 }
					: {
							ok: true,
							json: async () => ({
								available_count: 1,
								credits: [{ expires_at: "2026-07-27T12:00:00Z" }],
							}),
						};
			}
			expect(url).toBe(USAGE_URL);
			return {
				ok: true,
				json: async () => ({
					plan_type: "pro",
					rate_limit_reset_credits: { available_count: 1 },
				}),
			};
		};

		try {
			const enriched = await fetchUsage({ access: "token", accountId: "acct_1" });
			expect(enriched.rate_limit_reset_credits.credits).toHaveLength(1);

			resetCreditsShouldFail = true;
			const fallback = await fetchUsage({ access: "token", accountId: "acct_1" });
			expect(fallback.plan_type).toBe("pro");
			expect(fallback.rate_limit_reset_credits).toEqual({ available_count: 1 });
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// package.json metadata validation tests
// ─────────────────────────────────────────────────────────────────────────────

describe("package.json metadata", () => {
	let pkg;

	beforeEach(() => {
		pkg = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf-8"));
	});

	test("has name equal to 'quotameter'", () => {
		expect(pkg.name).toBe("quotameter");
	});

	test("has files array defined", () => {
		expect(Array.isArray(pkg.files)).toBe(true);
	});

	test("files array includes 'quotameter.js'", () => {
		expect(pkg.files).toContain("quotameter.js");
	});

	test("files array ships the CLI and its documentation", () => {
		expect(pkg.files).toContain("lib/");
		expect(pkg.files).toContain("docs/");
		expect(pkg.files).not.toContain("quotameter-server.js");
		expect(pkg.files).not.toContain("web/");
		expect(pkg.files).not.toContain("parked/");
	});

	test("files array includes 'README.md'", () => {
		expect(pkg.files).toContain("README.md");
	});

	test("bin includes 'quotameter' command", () => {
		expect(pkg.bin).toHaveProperty("quotameter");
		expect(pkg.bin["quotameter"]).toBe("./quotameter.js");
	});

	test("bin includes 'qm' alias", () => {
		expect(pkg.bin).toHaveProperty("qm");
		expect(pkg.bin["qm"]).toBe("./quotameter.js");
	});

	test("credits JasonFaeq as the author", () => {
		expect(pkg.author).toBe("JasonFaeq");
	});

	test("bin exposes only terminal commands", () => {
		expect(Object.keys(pkg.bin).sort()).toEqual(["qm", "quotameter"]);
		expect(pkg.scripts).not.toHaveProperty("app");
	});

	test("has repository field", () => {
		expect(pkg.repository).toBeDefined();
		expect(pkg.repository.type).toBe("git");
		expect(pkg.repository.url).toContain("github.com");
	});

	test("has engines.node >= 18", () => {
		expect(pkg.engines).toBeDefined();
		expect(pkg.engines.node).toBeDefined();
		const nodeVersion = pkg.engines.node;
		const match = nodeVersion.match(/>=?\s*(\d+)/);
		expect(match).not.toBeNull();
		expect(parseInt(match[1], 10)).toBeGreaterThanOrEqual(18);
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// CI workflow tests
// ─────────────────────────────────────────────────────────────────────────────

describe("CI workflow", () => {
	const workflowPath = join(import.meta.dir, "../.github", "workflows", "ci.yml");
	let workflow;

	beforeEach(() => {
		workflow = existsSync(workflowPath) ? readFileSync(workflowPath, "utf-8") : "";
	});

	test("ci workflow file exists", () => {
		expect(existsSync(workflowPath)).toBe(true);
	});

	test("workflow triggers on push", () => {
		expect(workflow).toContain("push:");
	});

	test("workflow triggers on pull_request", () => {
		expect(workflow).toContain("pull_request:");
	});

	test("workflow runs bun test", () => {
		expect(workflow).toContain("bun test");
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Preflight checks tests
// ─────────────────────────────────────────────────────────────────────────────

describe("preflight checks", () => {
	test("fails if name is not quotameter", () => {
		const result = checkPackageName({ name: "wrong-name" });
		expect(result.pass).toBe(false);
		expect(result.message).toContain("expected 'quotameter'");
	});

	test("fails if files array is missing", () => {
		const result = checkFilesArrayExists({});
		expect(result.pass).toBe(false);
		expect(result.message).toContain("missing files array");
	});

	test("fails if required files are missing", () => {
		const result = checkRequiredFiles({ files: ["README.md"] });
		expect(result.pass).toBe(false);
		expect(result.message).toContain("quotameter.js");
		expect(result.message).toContain("lib/");
		expect(result.message).toContain("docs/");
		expect(result.message).toContain("LICENSE");
	});

	test("passes with correct configuration", () => {
		const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf-8"));
		const checks = buildChecks(pkg, { skipGit: true });
		const allPass = checks.every(check => check.pass);
		expect(allPass).toBe(true);
	});

	test("returns clear error messages", () => {
		const result = checkPackageName({ name: "broken" });
		expect(result.message).toContain("package.json name is");
	});
});
