/** Read schema-v1 banked-reset extras without exposing provider credit records. */
export function bankedResetDetails(account, now = Date.now()) {
	const extras = Array.isArray(account?.extras) ? account.extras : [];
	const count = extras.find(extra => extra.id === "banked-resets");
	if (!count) return null;
	const parsedCount = Number(count.value);
	const availableCount = Number.isFinite(parsedCount) ? Math.max(0, Math.floor(parsedCount)) : 0;
	let dates = extras.filter(extra => /^banked-expiry-\d+$/.test(extra.id));
	// Cached snapshots from earlier versions contain only the earliest expiry.
	if (dates.length === 0) dates = extras.filter(extra => extra.id === "banked-expires").slice(0, 1);
	let expirations = dates
		.map(extra => typeof extra.value === "string" ? Date.parse(extra.value) : NaN)
		.filter(Number.isFinite)
		.sort((left, right) => left - right);
	if (expirations.length > availableCount) expirations = [];
	const unknownCount = availableCount - expirations.length;
	const elapsedCount = expirations.filter(value => value <= now).length;
	expirations = expirations.filter(value => value > now).map(value => new Date(value).toISOString());
	return { availableCount, expirations, unknownCount, elapsedCount };
}
