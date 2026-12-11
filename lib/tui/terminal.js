import { emitKeypressEvents } from "node:readline";
import { cellWidth } from "./width.js";

const ENTER = "\x1b[?1049h\x1b[?25l";
const LEAVE = "\x1b[?25h\x1b[?1049l";

/** Translate readline key events into app actions. */
export function keyAction(text, key = {}) {
	if (key.ctrl && key.name === "c") return "quit";
	if (key.name === "tab") return key.shift ? "prevTab" : "nextTab";
	if (key.name === "escape") return "escape";
	const byName = { up: "up", down: "down", left: "left", right: "right", pageup: "pageUp",
		pagedown: "pageDown", return: "open", enter: "open", space: "toggle" };
	if (byName[key.name]) return byName[key.name];
	if (text === " ") return "toggle";
	return ({ q: "quit", r: "refresh", e: "email", "?": "help", s: "settings", ",": "settings",
		t: "cycleTheme", x: "hide", H: "showHidden", j: "down", k: "up", h: "left",
		l: "right", u: "upnext", "+": "slower", "=": "slower", "-": "faster", "1": "all", "2": "codex",
		"3": "claude", "4": "antigravity", "5": "overview", o: "overview" })[text] ?? null;
}

/**
 * Own terminal state for one watch session. Restore before reporting completion.
 * Inject streams/process for tests. Both stdin and stdout must be terminals.
 */
export function createTerminal({
	input = process.stdin, output = process.stdout, proc = process,
	keypress = emitKeypressEvents, onAction = () => {}, onResize = () => {},
	onExit = () => {},
} = {}) {
	let active = false;
	let previousRaw = false;
	let previousPaused = true;
	/** Lines currently on screen; null forces a full repaint. */
	let painted = null;
	const resized = () => {
		painted = null;
		onResize();
	};
	const onKey = (text, key) => {
		const action = keyAction(text, key);
		if (action) onAction(action);
	};
	const onSignal = signal => {
		stop();
		onExit(signal);
	};
	const onInt = () => onSignal("SIGINT");
	const onTerm = () => onSignal("SIGTERM");
	function stop() {
		if (!active) return;
		active = false;
		input.removeListener("keypress", onKey);
		output.removeListener("resize", resized);
		painted = null;
		proc.removeListener("exit", stop);
		proc.removeListener("SIGINT", onInt);
		proc.removeListener("SIGTERM", onTerm);
		proc.removeListener("uncaughtExceptionMonitor", stop);
		try { input.setRawMode(previousRaw); }
		finally {
			if (previousPaused) input.pause();
			output.write(LEAVE);
		}
	}
	return {
		get active() { return active; },
		get size() { return { cols: output.columns ?? 80, rows: output.rows ?? 24 }; },
		start() {
			if (active) return true;
			if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function") return false;
			previousRaw = Boolean(input.isRaw);
			// A fresh TTY has readableFlowing=null but isPaused()===false. Restore
			// that inactive state too, otherwise our resume() keeps Node alive.
			previousPaused = input.readableFlowing !== true;
			active = true;
			proc.on("exit", stop);
			proc.on("SIGINT", onInt);
			proc.on("SIGTERM", onTerm);
			// Monitoring preserves Node's default fatal-error behavior after restoration.
			proc.on("uncaughtExceptionMonitor", stop);
			try {
				keypress(input);
				input.setRawMode(true);
				input.on("keypress", onKey);
				output.on("resize", resized);
				input.resume();
				output.write(ENTER);
				return true;
			} catch (error) { stop(); throw error; }
		},
		write(lines) {
			if (!active) return;
			// The first frame, and any frame after a resize or a height change,
			// clears and repaints everything. Clear before painting: erasing after
			// a full-width line can erase its last cell in the wrap-pending state.
			if (!painted || painted.length !== lines.length) {
				painted = [...lines];
				output.write(`\x1b[?2026h\x1b[H\x1b[2J${lines.join("\r\n")}\x1b[?2026l`);
				return;
			}
			// Later frames rewrite only the changed rows in place and never clear
			// the screen, so nothing blanks between frames. A row narrower than the
			// terminal erases its own stale tail; a full-width row never erases.
			// Synchronized output (DEC 2026) presents the update atomically where
			// supported; other terminals ignore it.
			const cols = output.columns ?? 80;
			let out = "";
			lines.forEach((line, row) => {
				if (line !== painted[row]) out += `\x1b[${row + 1};1H${line}${cellWidth(line) < cols ? "\x1b[K" : ""}`;
			});
			painted = [...lines];
			if (out) output.write(`\x1b[?2026h${out}\x1b[?2026l`);
		},
		stop,
	};
}
