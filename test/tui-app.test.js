import { describe, expect, test } from "bun:test";
import { DEFAULT_INTERVAL, createAppState, completeScan, holdRateLimited, mergeProgress, renderFrame, runWatch } from "../lib/tui/app.js";
import { cellWidth } from "../lib/tui/width.js";

const providers = [{ id: "codex", name: "Codex" }];
const snapshot = status => ({ schemaVersion: 1, generatedAt: "2026-09-18T20:00:00Z",
	providers: [{ ...providers[0], accounts: [{ label: "work", status, email: null,
		plan: null, windows: [] }] }] });

describe("watch app", () => {
	test("refreshes every 30 seconds by default", () => {
		expect(DEFAULT_INTERVAL).toBe(30);
		expect(createAppState({ providers }).interval).toBe(30);
	});
	test("completed and successful timestamps are distinct", () => {
		const state = createAppState({ providers });
		completeScan(state, snapshot("error"), 1000);
		expect(state.lastSuccessfulAt).toBeNull();
		expect(state.lastUpdatedAt).toBe("2026-09-18T20:00:00Z");
		expect(state.error).toBeNull();
		completeScan(state, snapshot("ok"), 2000);
		expect(state.lastSuccessfulAt).toBe(state.lastUpdatedAt);
	});
	test("chrome and help remain bounded at tiny sizes", () => {
		const state = createAppState({ providers });
		state.showHelp = true;
		for (const cols of [0, 1, 24, 80]) for (const rows of [0, 1, 2, 8, 24]) {
			const frame = renderFrame(state, { cols, rows }, { now: 0 });
			expect(frame.length).toBeLessThanOrEqual(rows);
			for (const line of frame) expect(cellWidth(line)).toBeLessThanOrEqual(cols);
		}
	});
	test("first scan paints loading cards instead of an empty-account result", () => {
		const state = createAppState({ providers });
		state.loading = true;
		const frame = renderFrame(state, { cols: 80, rows: 24 }, { now: 0 }).join("\n");
		expect(frame).toContain("loading");
		expect(frame).not.toContain("no accounts");
	});
	test("refresh progress keeps previous data instead of flashing loading cards", () => {
		const previous = { ...snapshot("ok"), providers: [
			{ ...snapshot("ok").providers[0], accounts: [{ label: "work", status: "ok", email: null, plan: null,
				windows: [
					{ id: "session", label: "Session", percentRemaining: 64, resetsAt: null },
					{ id: "weekly", label: "Weekly", percentRemaining: 80, resetsAt: null },
					{ id: "additional-gpt-5-primary", label: "GPT-5", percentRemaining: 0, resetsAt: null },
				] }] },
			{ id: "claude", name: "Claude", accounts: [{ label: "main", status: "ok", email: null, plan: null, windows: [] }] },
			{ id: "antigravity", name: "Antigravity", accounts: [{ label: "gemini", status: "ok", windows: [
				{ id: "gemini-gemini-weekly", label: "Weekly", percentRemaining: 80, resetsAt: null },
				{ id: "gemini-gemini-5h", label: "5h", percentRemaining: 64, resetsAt: null },
				{ id: "3p-3p-weekly", label: "Claude And GPT Models Weekly", percentRemaining: 0, resetsAt: null },
				{ id: "3p-3p-5h", label: "Claude And GPT Models 5h", percentRemaining: 0, resetsAt: null },
			] }] },
		] };
		const partial = { schemaVersion: 1, generatedAt: null, complete: false, providers: [
			{ id: "codex", name: "Codex", loading: true, accounts: [
				{ label: "work", status: "loading", email: null, plan: null, windows: [] },
				{ label: "new", status: "loading", email: null, plan: null, windows: [] },
			] },
			{ id: "claude", name: "Claude", loading: true, accounts: [] },
			{ id: "antigravity", name: "Antigravity", loading: true, accounts: [] },
		] };
		const merged = mergeProgress(previous, partial);
		expect(merged.providers[0].accounts[0].windows[0].percentRemaining).toBe(64);
		expect(merged.providers[0].accounts[1].status).toBe("loading");
		expect(merged.providers[1].accounts.map(account => account.label)).toEqual(["main"]);
		const state = createAppState({ providers });
		completeScan(state, previous, 1000);
		state.loading = true;
		state.snapshot = merged;
		state.selected = "codex:work";
		const frame = renderFrame(state, { cols: 100, rows: 24 }, { now: 0 }).join("\n");
		expect(frame).toContain("36%");
		expect(frame).toContain("main");
		expect(frame).toContain("Session");
		expect(frame).toContain("Weekly");
		expect(frame).not.toContain("GPT-5");
		state.overview = true;
		const overview = renderFrame(state, { cols: 120, rows: 30 }, { now: 0 }).join("\n");
		expect(overview).toContain("Session");
		expect(overview).toContain("Weekly");
		expect(overview).not.toContain("GPT-5");
		expect(overview).toContain("Antigravity");
		expect(overview).not.toContain("Claude And GPT");
		expect(overview).not.toContain("5h");
		expect(overview).not.toContain("✕ OUT");
	});
	test("rate-limited accounts keep their last good data with a retry note", () => {
		const good = { schemaVersion: 1, generatedAt: "2026-09-18T20:00:00Z", providers: [{ id: "claude", name: "Claude",
			accounts: [{ label: "main", status: "ok", error: null, email: null, plan: null,
				windows: [{ id: "session", label: "Session", percentRemaining: 64, resetsAt: null }] }] }] };
		const limited = { ...good, generatedAt: "2026-09-18T20:00:30Z", providers: [{ id: "claude", name: "Claude",
			accounts: [{ label: "main", status: "error", error: "Rate limited; retry in 300 seconds", email: null,
				plan: null, windows: [] }] }] };
		const held = holdRateLimited(good, limited, 1000);
		expect(held.snapshot.providers[0].accounts[0].windows[0].percentRemaining).toBe(64);
		expect(held.held).toEqual([{ provider: 0, account: 0, until: 301000 }]);
		// Without earlier data the error is shown as before.
		expect(holdRateLimited(null, limited, 1000).held).toEqual([]);

		const state = createAppState({ providers: [{ id: "claude", name: "Claude" }] });
		completeScan(state, good, 0);
		completeScan(state, limited, 1000);
		completeScan(state, limited, 31000);
		const frame = renderFrame(state, { cols: 100, rows: 24 }, { now: 31000 }).join("\n");
		expect(frame).toContain("36%");
		expect(frame).toContain("rate limited · retry 5m");
		expect(frame).not.toContain("Rate limited; retry");
		state.overview = true;
		const grid = renderFrame(state, { cols: 100, rows: 24 }, { now: 31000 }).join("\n");
		expect(grid).toContain("36%");
		expect(grid).toContain("rate limited · retry 5m");
	});
	test("non-TTY fallback never starts a scan", async () => {
		let calls = 0;
		expect(await runWatch({ providers, loadSnapshot() { calls++; },
			terminalFactory: () => ({ start: () => false }) })).toBe(false);
		expect(calls).toBe(0);
	});
	test("quit restores immediately and awaits an in-flight scan safely", async () => {
		let hooks; let resolveScan; let stopped = false;
		const work = runWatch({ providers, loadSnapshot: () => new Promise(resolve => { resolveScan = resolve; }),
			terminalFactory(options) { hooks = options; return { start: () => true,
				stop() { stopped = true; }, size: { cols: 80, rows: 24 }, write() {} }; } });
		await Promise.resolve();
		hooks.onAction("quit");
		expect(stopped).toBe(true);
		resolveScan(snapshot("ok"));
		expect(await work).toBe(true);
	});
});
