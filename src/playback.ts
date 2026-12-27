import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

async function connected(): Promise<boolean> {
	try {
		await run("/usr/bin/ydotool", ["key", "--help"], { timeout: 1000 });
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			throw new Error("Install ydotool at /usr/bin/ydotool for shortcut playback.");
		}
		return false;
	}
}

async function startService(): Promise<void> {
	await run("/usr/bin/systemctl", ["--user", "start", "ydotool.service"], { timeout: 3000 });
}

export class PlaybackService {
	private pending?: Promise<void>;
	private checkedUntil = 0;

	private readonly probe: typeof connected;
	private readonly start: typeof startService;

	constructor(probe = connected, start = startService) {
		this.probe = probe;
		this.start = start;
	}

	prepare(): Promise<void> {
		if (this.pending) return this.pending;
		if (Date.now() < this.checkedUntil) return Promise.resolve();
		this.pending = this.ensureReady().then(() => {
			this.checkedUntil = Date.now() + 2000;
		}).finally(() => {
			this.pending = undefined;
		});
		return this.pending;
	}

	invalidate(): void {
		this.checkedUntil = 0;
	}

	get starting() {
		return this.pending;
	}

	private async ensureReady(): Promise<void> {
		if (await this.probe()) return;
		if (process.env.YDOTOOL_SOCKET) {
			throw new Error("Check the daemon and permissions for your custom YDOTOOL_SOCKET.");
		}
		try {
			await this.start();
		} catch {
			throw new Error("Start ydotoold manually or check systemctl --user status ydotool.service.");
		}
		for (let attempt = 0; attempt < 15; attempt++) {
			await delay(100);
			if (await this.probe()) return;
		}
		throw new Error("Check ydotoold access to /dev/uinput and OpenDeck access to its socket.");
	}
}
