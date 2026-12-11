import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { normalizeCodexAccount, toPublicSnapshot } from "../../../lib/snapshot.js";
import { renderCompact } from "../../../lib/tui/render.js";
import { bankedResetDetails } from "../web/banked-resets.js";

const fixture = JSON.parse(readFileSync(new URL("../../../test/fixtures/banked-resets.json", import.meta.url), "utf8"));
const now = Date.parse(fixture.now);
const future = "2026-10-24T12:00:00.000Z";
const later = "2026-10-25T12:00:00.000Z";

describe("dashboard banked resets", () => {
	test("carries eligible fixture dates across normalization, public projection and display", () => {
		const account = normalizeCodexAccount(fixture.account, { usage: { ...fixture.usage, rate_limit_reset_credits: {
			available_count: 4,
			credits: [
				{ id: "private-credit-id", status: "expired", expires_at: "2026-10-21T12:00:00Z" },
				{ status: "redeemed", expires_at: "2026-10-23T12:00:00Z" },
				{ status: "available", expires_at: later },
				{ status: "available", expires_at: future },
				{ status: "available", expires_at: future },
				{ status: "available", access_token: "fixture-secret-token", location: "/private/auth.json" },
			],
		} } }, fixture.now);
		const snapshot = toPublicSnapshot({ complete: true, generatedAt: fixture.now, providers: [{ id: "codex", accounts: [account] }] });
		const publicAccount = snapshot.providers[0].accounts[0];
		expect(snapshot.schemaVersion).toBe(1);
		expect(bankedResetDetails(publicAccount, now)).toEqual({
			availableCount: 4, expirations: [future, future, later], unknownCount: 1, elapsedCount: 0,
		});
		const serialized = JSON.stringify(snapshot);
		for (const secret of ["fixture@example.com", "private-credit-id", "fixture-secret-token", "/private/auth.json", "credits", "redeemed", "expired"]) {
			expect(serialized).not.toContain(secret);
		}
		expect(publicAccount.email).toBe("f***@example.com");
		expect(renderCompact(snapshot, { width: 100, color: false }).join("\n")).toContain("Banked resets");
	});

	test("supports older summary-only snapshots and reports the missing dates", () => {
		expect(bankedResetDetails({ extras: [
			{ id: "banked-resets", value: "3" },
			{ id: "banked-expires", value: future },
		] }, now)).toEqual({ availableCount: 3, expirations: [future], unknownCount: 2, elapsedCount: 0 });
		expect(bankedResetDetails({ extras: [{ id: "banked-resets", value: "2" }] }, now).unknownCount).toBe(2);
		expect(bankedResetDetails({})).toBeNull();
	});

	test("expiry passage keeps the last reported count and never turns elapsed dates into unknown dates", () => {
		const account = { extras: [
			{ id: "banked-resets", value: "3" },
			{ id: "banked-expiry-1", value: future },
			{ id: "banked-expiry-2", value: later },
		] };
		expect(bankedResetDetails(account, Date.parse(future))).toEqual({
			availableCount: 3, expirations: [later], unknownCount: 1, elapsedCount: 1,
		});
		expect(bankedResetDetails(account, Date.parse(later)).elapsedCount).toBe(2);
	});

	test("zero count, contradictory dates and invalid dates never manufacture available expiries", () => {
		for (const count of ["0", "1"]) {
			expect(bankedResetDetails({ extras: [
				{ id: "banked-resets", value: count },
				{ id: "banked-expiry-1", value: future },
				{ id: "banked-expiry-2", value: later },
			] }, now).expirations).toEqual([]);
		}
		expect(bankedResetDetails({ extras: [
			{ id: "banked-resets", value: "1" }, { id: "banked-expiry-1", value: "invalid" },
		] }, now).unknownCount).toBe(1);
	});
});
