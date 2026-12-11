/** Documentation-only terminal previews. Uses fixture data and the real watch renderer. */
import { createServer } from "node:http";
import { createAppState, completeScan, renderFrame } from "../lib/tui/app.js";
import { cellWidth } from "../lib/tui/width.js";

const now = Date.parse("2026-10-26T10:00:00Z");
const reset = hours => new Date(now + hours * 3_600_000).toISOString();
const account = (label, email, plan, session, weekly, sessionHours, weeklyHours) => ({
	label, email, plan, status: "ok", error: null,
	windows: [
		{ id: "session", label: "Session", percentRemaining: session, resetsAt: reset(sessionHours) },
		{ id: "weekly", label: "Weekly", percentRemaining: weekly, resetsAt: reset(weeklyHours) },
	],
});
const snapshot = {
	schemaVersion: 1, complete: true, generatedAt: new Date(now).toISOString(),
	providers: [
		{ id: "codex", name: "Codex", accounts: [
			account("personal", "alex@example.com", "Plus", 51, 92, 3.6, 166),
			account("work", "dev@example.com", "Pro", 82, 64, 4.2, 113),
		] },
		{ id: "claude", name: "Claude", accounts: [
			account("main", "alex@example.com", "Max", 100, 73, 5, 130),
			account("work", "dev@example.com", "Pro", 42, 83, 4, 153),
		] },
		{ id: "antigravity", name: "Antigravity", accounts: [
			account("personal", "alex@example.com", "Google AI Pro", 100, 87, 5, 121),
			account("work", "dev@example.com", "Google AI Pro", 67, 18, 3, 25),
		] },
	],
};

const escape = text => text.replace(/[&<>\"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
const boxPaths = {
	"─": "M0 10H10", "━": "M0 10H10", "╸": "M0 10H5", "│": "M5 0V20",
	"╭": "M5 20V15Q5 10 10 10", "╮": "M0 10Q5 10 5 15V20",
	"╰": "M5 0V5Q5 10 10 10", "╯": "M0 10Q5 10 5 5V0",
};
const glyphs = text => escape(text).replace(/[─━╸│╭╮╰╯]/g, char =>
	`<svg class="box" viewBox="0 0 10 20" preserveAspectRatio="none" aria-hidden="true"><path d="${boxPaths[char]}" fill="none" stroke="currentColor" stroke-width="${char === "━" || char === "╸" ? 2 : 1}"/></svg>`);

/** Convert the renderer's SGR runs to spans without changing terminal cell positions. */
function ansiHtml(line) {
	let html = "";
	let cursor = 0;
	let style = {};
	const run = value => {
		const css = Object.entries(style).map(([key, value]) => `${key}:${value}`).join(";");
		return `<span style="width:${cellWidth(value)}ch;${css}">${glyphs(value)}</span>`;
	};
	for (const match of line.matchAll(/\x1b\[([0-9;]*)m/g)) {
		html += run(line.slice(cursor, match.index));
		const codes = match[1].split(";").map(Number);
		for (let index = 0; index < codes.length; index++) {
			const code = codes[index];
			if (code === 0) style = {};
			if (code === 1) style["font-weight"] = "700";
			if (code === 38 && codes[index + 1] === 2) {
				style.color = `rgb(${codes.slice(index + 2, index + 5).join(",")})`;
				index += 4;
			} else if (code === 48 && codes[index + 1] === 2) {
				style["background-color"] = `rgb(${codes.slice(index + 2, index + 5).join(",")})`;
				index += 4;
			}
		}
		cursor = match.index + match[0].length;
	}
	return html + run(line.slice(cursor));
}

function page(overview) {
	const state = createAppState({ providers: snapshot.providers });
	completeScan(state, snapshot, now);
	state.overview = overview;
	state.selected = "codex:personal";
	state.showUpNext = !overview;
	const lines = renderFrame(state, { cols: 112, rows: 29 }, { now, color: true, timeZone: "Europe/Berlin" });
	return `<!doctype html><html lang="en"><meta charset="utf-8"><title>QuotaMeter terminal ${overview ? "overview" : "detail"}</title>
<style>
*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:#071321;color:#d6deeb}body{display:flex;justify-content:center;align-items:center;min-height:100vh;padding:24px}
.terminal{overflow:hidden;border:1px solid #294359;border-radius:12px;box-shadow:0 20px 80px #0008;background:#011627;width:max-content}
.title{height:40px;display:flex;align-items:center;gap:10px;padding:0 18px;background:#0c2133;border-bottom:1px solid #1d3b53;font:12px 'Segoe UI',sans-serif;color:#9eb5c8}
.dots{letter-spacing:4px;color:#456276}.command{color:#d6deeb}.demo{margin-left:auto;font-size:11px;color:#7794ac}
.screen{padding:12px 10px;font-family:'Consolas',monospace;font-size:16px;line-height:20px;white-space:pre;font-variant-ligatures:none}
.row{height:20px}.row span{display:inline-block;height:20px;line-height:20px;vertical-align:top}.box{display:inline-block;width:1ch;height:20px;vertical-align:top}
</style><main class="terminal"><div class="title"><span class="dots">● ● ●</span><span class="command">qm watch${overview ? " · overview" : " · account details"}</span><span class="demo">EXAMPLE ACCOUNTS</span></div><div class="screen">${lines.map(line => `<div class="row">${ansiHtml(line)}</div>`).join("")}</div></main></html>`;
}

const pages = new Map([["/overview", page(true)], ["/detail", page(false)]]);
const server = createServer((request, response) => {
	const body = pages.get(request.url);
	response.writeHead(body ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" });
	response.end(body ?? "Not found");
});
server.listen(0, "127.0.0.1", () => console.log(`Screenshot previews: http://127.0.0.1:${server.address().port}/overview`));
