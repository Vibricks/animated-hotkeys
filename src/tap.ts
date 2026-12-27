import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type Shortcut = { code: string; modifiers: string[]; label: string };

const modifiers = new Map(Object.entries({
	ControlLeft: 29, ControlRight: 97, ShiftLeft: 42, ShiftRight: 54,
	AltLeft: 56, AltRight: 100, MetaLeft: 125, MetaRight: 126,
}));

const keys = new Map(Object.entries({
	Escape: 1, Minus: 12, Equal: 13, Backspace: 14, Tab: 15,
	BracketLeft: 26, BracketRight: 27, Enter: 28, Semicolon: 39, Quote: 40,
	Backquote: 41, Backslash: 43, Comma: 51, Period: 52, Slash: 53, Space: 57,
	IntlBackslash: 86, F11: 87, F12: 88, PrintScreen: 99, Pause: 119,
	Home: 102, ArrowUp: 103, PageUp: 104, ArrowLeft: 105, ArrowRight: 106,
	End: 107, ArrowDown: 108, PageDown: 109, Insert: 110, Delete: 111,
	NumpadMultiply: 55, Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74,
	Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78, Numpad1: 79,
	Numpad2: 80, Numpad3: 81, Numpad0: 82, NumpadDecimal: 83,
	NumpadEnter: 96, NumpadDivide: 98, NumpadEqual: 117,
	AudioVolumeMute: 113, AudioVolumeDown: 114, AudioVolumeUp: 115,
	MediaTrackNext: 163, MediaPlayPause: 164, MediaTrackPrevious: 165, MediaStop: 166,
}));

for (const [offset, row] of [[16, "QWERTYUIOP"], [30, "ASDFGHJKL"], [44, "ZXCVBNM"]] as const) {
	[...row].forEach((letter, i) => keys.set("Key" + letter, offset + i));
}
[..."1234567890"].forEach((digit, i) => keys.set("Digit" + digit, 2 + i));
for (let i = 1; i <= 10; i++) keys.set("F" + i, 58 + i);
for (let i = 13; i <= 24; i++) keys.set("F" + i, 183 + i - 13);

export function tapCodes(shortcut: Shortcut): number[] {
	const key = keys.get(shortcut.code) ?? modifiers.get(shortcut.code);
	const mods = shortcut.modifiers;
	if (!key || !Array.isArray(mods) || mods.length > modifiers.size || new Set(mods).size !== mods.length) {
		throw new Error("Unsupported shortcut. Record a different key.");
	}
	return [...mods.map(name => {
		const code = modifiers.get(name);
		if (!code || code === key) throw new Error("Unsupported modifier. Record the shortcut again.");
		return code;
	}), key];
}

const run = promisify(execFile);
async function send(events: string[]) {
	await run("/usr/bin/ydotool", ["key", ...events], { timeout: 2000 });
}

export type PressMode = "tap" | "hold";

export function pressMode(value: unknown): PressMode {
	return value === "hold" ? "hold" : "tap";
}

type Press = {
	device: string;
	mode: PressMode;
	codes: number[];
	acquired: number[];
	cancelled: boolean;
	signature: string;
};

function signature(mode: PressMode, shortcut?: Shortcut | null): string {
	return JSON.stringify([mode, shortcut?.code, shortcut?.modifiers]);
}

export class ShortcutPlayback {
	private readonly presses = new Map<string, Press>();
	private readonly owners = new Map<number, number>();
	private readonly uncertain = new Set<number>();
	private pending = Promise.resolve();
	private closed = false;

	private readonly prepare: () => Promise<void>;
	private readonly output: typeof send;
	private readonly invalidate: () => void;

	constructor(
		prepare: () => Promise<void>,
		output = send,
		invalidate = () => {},
	) {
		this.prepare = prepare;
		this.output = output;
		this.invalidate = invalidate;
	}

	async down(
		context: string, device: string, mode: PressMode, shortcut?: Shortcut | null,
	): Promise<void> {
		if (this.closed) return;
		const previous = this.presses.get(context);
		// A second down can mean the deck lost the release. Consume repeats until up.
		if (previous) return this.cancelHold(previous);

		const press: Press = {
			device, mode, codes: [], acquired: [], cancelled: false,
			signature: signature(mode, shortcut),
		};
		this.presses.set(context, press);
		if (!shortcut) return;
		press.codes = tapCodes(shortcut);

		// Readiness can take seconds. Keep it outside the output queue so releases can run.
		try {
			await this.prepare();
		} catch (error) {
			if (press.cancelled || this.closed) return;
			throw error;
		}

		await this.enqueue(async () => {
			if (press.cancelled || this.closed) return;
			await this.flushReleases();
			if (press.cancelled || this.closed) return;

			const primary = press.codes.at(-1)!;
			if (mode === "tap" && this.owners.has(primary)) return;

			const fresh = press.codes.filter(code => !this.owners.has(code));
			const downs = fresh.map(code => code + ":1");
			if (mode === "tap") {
				try {
					await this.output([...downs, ...fresh.slice().reverse().map(code => code + ":0")]);
				} catch {
					await this.recover(fresh);
				}
				return;
			}

			try {
				if (downs.length) await this.output(downs);
			} catch {
				await this.recover(fresh);
			}
			for (const code of press.codes) {
				this.owners.set(code, (this.owners.get(code) ?? 0) + 1);
			}
			press.acquired = press.codes;
			if (press.cancelled || this.closed) await this.release(press);
		});
	}

	up(context: string): Promise<void> {
		const press = this.presses.get(context);
		this.presses.delete(context);
		return this.cancelHold(press);
	}

	settingsChanged(context: string, mode: PressMode, shortcut?: Shortcut | null): Promise<void> {
		const press = this.presses.get(context);
		if (press?.signature === signature(mode, shortcut)) return Promise.resolve();
		return this.cancelHold(press);
	}

	disconnect(device: string): Promise<void> {
		return this.releaseMatching(press => press.device === device);
	}

	async shutdown(): Promise<void> {
		this.closed = true;
		try {
			await this.releaseMatching(() => true);
		} finally {
			await this.enqueue(() => this.flushReleases());
		}
	}

	private async releaseMatching(matches: (press: Press) => boolean): Promise<void> {
		const releases = [...this.presses].filter(([, press]) => matches(press));
		const results = await Promise.allSettled(releases.map(([context]) => this.up(context)));
		const failure = results.find(result => result.status === "rejected");
		if (failure) throw failure.reason;
	}

	private cancelHold(press?: Press): Promise<void> {
		if (!press || press.mode !== "hold" || press.cancelled) return Promise.resolve();
		press.cancelled = true;
		return this.enqueue(() => this.release(press));
	}

	private async release(press: Press): Promise<void> {
		if (!press.acquired.length) return;
		for (const code of press.acquired.slice().reverse()) {
			const count = this.owners.get(code)!;
			if (count > 1) this.owners.set(code, count - 1);
			else {
				this.owners.delete(code);
				this.uncertain.add(code);
			}
		}
		press.acquired = [];
		try {
			await this.flushReleases();
		} catch {
			await this.flushReleases();
			throw new Error("ydotool failed during release. A retry sent key-up events.");
		}
	}

	private async recover(codes: number[]): Promise<never> {
		this.invalidate();
		for (const code of codes.slice().reverse()) this.uncertain.add(code);
		await this.flushReleases();
		throw new Error("ydotool failed during playback. Cleanup sent key-up events.");
	}

	private async flushReleases(): Promise<void> {
		if (!this.uncertain.size) return;
		try {
			await this.output([...this.uncertain].map(code => code + ":0"));
			this.uncertain.clear();
		} catch {
			this.invalidate();
			throw new Error("ydotool could not release keys. Check the daemon and socket. Keys may still be held.");
		}
	}

	private enqueue(task: () => Promise<void>): Promise<void> {
		const next = this.pending.then(task);
		this.pending = next.catch(() => {});
		return next;
	}
}
