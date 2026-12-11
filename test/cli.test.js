import { describe, expect, test } from "bun:test";
import { parseArgs, runCli } from "../lib/cli.js";
import { buildSnapshot, normalizeAntigravityAccount, normalizeClaudeAccount, normalizeCodexAccount, toPublicSnapshot } from "../lib/snapshot.js";
import { normalizeAntigravityQuota } from "../lib/antigravity-usage.js";

describe("command parsing", () => {
	test("defaults to one-shot quota and accepts provider shorthand", () => {
		expect(parseArgs([])).toMatchObject({ command: "quota", provider: null });
		expect(parseArgs(["codex", "work", "--json"])).toMatchObject({
			command: "quota", provider: "codex", args: ["work"], options: { json: true },
		});
	});
	test.each(["watch", "tui", "-w"])("recognizes live alias %s", alias => {
		expect(parseArgs([alias]).command).toBe("watch");
	});
	test("treats arbitrary words in account-label positions as labels", () => {
		expect(parseArgs(["codex", "remove", "factory"]).args).toEqual(["factory"]);
		expect(parseArgs(["quota", "synthetic"]).args).toEqual(["synthetic"]);
	});
	test("keeps the label supplied to the watch flag", () => {
		expect(parseArgs(["codex", "-w", "work"])).toMatchObject({
			command: "watch", provider: "codex", args: ["work"],
		});
		expect(parseArgs(["-w", "factory"]).args).toEqual(["factory"]);
		expect(parseArgs(["codex", "-w", "synthetic"]).args).toEqual(["synthetic"]);
	});
	test.each(["switch", "sync", "set-plan"])("rejects unknown command %s", command => {
		expect(() => parseArgs([command])).toThrow(`Unknown command: ${command}`);
	});
	test.each(["--local", "--oauth", "--token"])("rejects unknown flag %s", flag => {
		expect(() => parseArgs([flag])).toThrow(`Unknown option: ${flag}`);
	});
	test("validates interval rather than silently accepting malformed input", () => {
		for (const value of ["", "14", "NaN", "Infinity", "nope"]) {
			expect(() => parseArgs(["--interval", value])).toThrow();
		}
		expect(parseArgs(["watch", "--interval=15"]).options.interval).toBe(15);
		expect(() => parseArgs(["--interval"])).toThrow();
	});
	test("rejects missing CRUD operands and unknown flags", () => {
		expect(() => parseArgs(["claude", "rename", "work"])).toThrow();
		expect(() => parseArgs(["antigravity", "reauth"])).toThrow();
		expect(() => parseArgs(["--wat"])).toThrow();
	});
});

describe("command execution", () => {
	const now = "2026-09-18T20:00:00Z";
	const account = { label: "work", email: "alice@example.test" };
	const snapshot = buildSnapshot([
		{ id: "codex", name: "Codex", accounts: [normalizeCodexAccount(account, { usage: {
			plan_type: "pro", rate_limit: { primary_window: { used_percent: 36 }, secondary_window: { used_percent: 20 } },
			additional_rate_limits: [{ limit_name: "GPT-5", rate_limit: { primary_window: { used_percent: 100 } } }],
		} }, now)] },
		{ id: "claude", name: "Claude", accounts: [normalizeClaudeAccount(account, { usage: {
			five_hour: { utilization: 36 }, seven_day: { utilization: 20 }, seven_day_opus: { utilization: 100 },
		} }, now)] },
		{ id: "antigravity", name: "Antigravity", accounts: [normalizeAntigravityAccount(account, {
			usage: normalizeAntigravityQuota({ groups: [
				{ displayName: "Gemini Models", buckets: [
					{ bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.8 },
					{ bucketId: "gemini-5h", window: "5h", remainingFraction: 0.64 },
				] },
				{ displayName: "Claude and GPT models", buckets: [
					{ bucketId: "3p-weekly", window: "weekly", remainingFraction: 0 },
					{ bucketId: "3p-5h", window: "5h", remainingFraction: 0 },
				] },
			] }),
		}, now)] },
	], { complete: true, generatedAt: now });
	function fixture() {
		let text = ""; let errors = ""; let calls = 0;
		return { deps: { providers: snapshot.providers.map(({ id, name }) => ({ id, name })),
			output: { columns: 80, isTTY: false, write(value) { text += value; } },
			errorOutput: { write(value) { errors += value; } },
			async loadSnapshot() { calls++; return snapshot; } },
			text: () => text, errors: () => errors, calls: () => calls };
	}
	test("JSON and terminal output show session and weekly quotas and redact by default", async () => {
		const json = fixture(); await runCli(["--json"], json.deps);
		expect(JSON.parse(json.text()).schemaVersion).toBe(1);
		for (const provider of JSON.parse(json.text()).providers) {
			expect(provider.accounts[0].windows.map(window => window.label)).toEqual(["Session", "Weekly"]);
			expect(provider.accounts[0].windows[0].percentRemaining).toBe(64);
		}
		expect(JSON.parse(json.text()).providers[2].accounts[0].windows.map(window => window.id))
			.toEqual(["gemini-gemini-5h", "gemini-gemini-weekly"]);
		expect(toPublicSnapshot(snapshot).providers[2].accounts[0].windows).toHaveLength(4);
		expect(snapshot.providers[2].accounts[0].windows).toHaveLength(4);
		expect(json.text()).not.toContain("alice@example.test");
		for (const args of [[], ["--compact"], ["watch", "--once"]]) {
			const terminal = fixture(); await runCli(args, terminal.deps);
			// 36% used reads as 36%, never as the 64% that is left.
			expect(terminal.text()).toContain("36%");
			expect(terminal.text()).not.toContain("64%");
			expect(terminal.text()).toContain("Session");
			expect(terminal.text()).toContain("Weekly");
			expect(terminal.text()).not.toContain("GPT-5");
			expect(terminal.text()).not.toContain("Opus");
			expect(terminal.text()).not.toContain("Claude And GPT Models");
			expect(terminal.text()).not.toContain("alice@example.test");
		}
	});
	test("show-email explicitly reveals identity", async () => {
		const f = fixture(); await runCli(["--json", "--show-email"], f.deps);
		expect(f.text()).toContain("alice@example.test");
	});
	test("non-TTY watch falls back once with stderr hint", async () => {
		const f = fixture(); f.deps.runWatch = async () => false;
		await runCli(["watch"], f.deps);
		expect(f.calls()).toBe(1);
		expect(f.errors()).toContain("showing quota once");
		expect(f.text()).toContain("36%");
	});
	test("once bypasses alternate screen even with watch command", async () => {
		const f = fixture(); f.deps.runWatch = async () => { throw new Error("must not start"); };
		await runCli(["watch", "--once"], f.deps);
		expect(f.calls()).toBe(1);
		expect(f.errors()).toBe("");
	});
});
