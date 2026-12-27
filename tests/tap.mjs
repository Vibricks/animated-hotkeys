import assert from "node:assert/strict";
import test from "node:test";
import { PlaybackService } from "../src/playback.ts";
import { ShortcutPlayback, pressMode } from "../src/tap.ts";

const combo = { code: "KeyM", modifiers: ["ControlLeft", "ShiftLeft"], label: "ignored" };
const single = { code: "KeyK", modifiers: [] };
const shift = { code: "ShiftLeft", modifiers: [] };

function fake(prepare = async () => {}, send = async () => {}) {
	const calls = [];
	let busy = false;
	const player = new ShortcutPlayback(prepare, async events => {
		assert.equal(busy, false);
		busy = true;
		calls.push(events);
		try {
			await send(events);
		} finally {
			busy = false;
		}
	});
	return { player, calls };
}

test("Tap defaults, serializes, and ignores duplicate downs and ups", async () => {
	assert.equal(pressMode(undefined), "tap");
	assert.equal(pressMode("other"), "tap");
	assert.equal(pressMode("hold"), "hold");
	const { player, calls } = fake();
	await Promise.all([
		player.down("a", "deck", "tap", combo),
		player.down("a", "deck", "tap", combo),
		player.down("b", "deck", "tap", single),
	]);
	await player.up("a");
	await player.up("a");
	assert.deepEqual(calls, [
		["29:1", "42:1", "50:1", "50:0", "42:0", "29:0"],
		["37:1", "37:0"],
	]);
});

test("malformed, GIF-only and empty settings send no input", async () => {
	const { player, calls } = fake();
	for (const invalid of [{ code: "Unknown" }, { modifiers: ["KeyA"] },
		{ modifiers: ["AltRight", "AltRight"] }, { modifiers: null },
		{ code: "ShiftLeft", modifiers: ["ShiftLeft"] }]) {
		await assert.rejects(player.down("a", "deck", "tap", { ...combo, ...invalid }));
		await player.up("a");
	}
	await player.down("a", "deck", "tap", null);
	await player.down("b", "deck", "hold");
	assert.deepEqual(calls, []);
});

test("simultaneous Hold buttons share Ctrl and release their own keys in reverse order", async () => {
	const { player, calls } = fake();
	await player.down("a", "deck", "hold", combo);
	await player.down("b", "deck", "hold", { ...single, modifiers: ["ControlLeft"] });
	await player.up("a");
	await player.up("b");
	assert.deepEqual(calls, [
		["29:1", "42:1", "50:1"], ["37:1"], ["50:0", "42:0"], ["37:0", "29:0"],
	]);
});

test("Tap uses shared modifiers and skips a primary held by another button", async () => {
	const { player, calls } = fake();
	await player.down("a", "deck", "hold", shift);
	await player.down("b", "deck", "tap", { ...single, modifiers: ["ShiftLeft"] });
	await player.down("c", "deck", "tap", shift);
	await player.up("a");
	await player.up("b");
	await player.down("b", "deck", "tap", single);
	assert.deepEqual(calls, [["42:1"], ["37:1", "37:0"], ["42:0"], ["37:1", "37:0"]]);
});

test("quick release during service startup cancels Hold and preserves Tap", async () => {
	const ready = Promise.withResolvers();
	const { player, calls } = fake(() => ready.promise);
	const hold = player.down("a", "deck", "hold", shift);
	const tap = player.down("b", "deck", "tap", single);
	await player.up("a");
	await player.up("b");
	ready.resolve();
	await Promise.all([hold, tap]);
	assert.deepEqual(calls, [["37:1", "37:0"]]);
});

test("release cancels queued Hold and follows an already running down with cleanup", async () => {
	const started = Promise.withResolvers();
	const finish = Promise.withResolvers();
	const { player, calls } = fake(undefined, async events => {
		if (events.includes("42:1")) {
			started.resolve();
			await finish.promise;
		}
	});
	const active = player.down("a", "deck", "hold", shift);
	await started.promise;
	const queued = player.down("b", "deck", "hold", single);
	const releaseQueued = player.up("b");
	const releaseActive = player.up("a");
	finish.resolve();
	await Promise.all([active, queued, releaseQueued, releaseActive]);
	assert.deepEqual(calls, [["42:1"], ["42:0"]]);
});

test("GIF-only edits preserve holds; mode, shortcut, and visibility changes release them", async () => {
	const { player, calls } = fake();
	await player.down("a", "deck", "hold", shift);
	await player.settingsChanged("a", "hold", { ...shift, label: "edited label" });
	assert.deepEqual(calls, [["42:1"]]);
	await player.settingsChanged("a", "tap", shift);
	await player.down("a", "deck", "tap", single);
	await player.up("a");
	await player.down("b", "deck", "hold", shift);
	await player.settingsChanged("b", "hold", null);
	await player.up("b");
	await player.down("c", "deck", "hold", shift);
	await player.up("c"); // The action also uses up() on disappearance.
	assert.deepEqual(calls, [["42:1"], ["42:0"], ["42:1"], ["42:0"], ["42:1"], ["42:0"]]);
});

test("disconnect releases only the affected deck and shutdown releases the rest", async () => {
	const { player, calls } = fake();
	await player.down("a", "deck1", "hold", shift);
	await player.down("b", "deck2", "hold", { ...single, modifiers: ["ShiftLeft"] });
	await player.disconnect("deck1");
	await player.disconnect("deck1");
	await player.shutdown();
	await player.down("c", "deck2", "tap", single);
	assert.deepEqual(calls, [["42:1"], ["37:1"], ["37:0", "42:0"]]);
});

test("partial Hold failure cleans up only unowned keys; daemon recovery drains pending releases", async () => {
	let offline = false;
	const { player, calls } = fake(undefined, async events => {
		if (offline) throw new Error("timeout");
	});
	await player.down("a", "deck", "hold", shift);
	offline = true;
	await assert.rejects(player.down("b", "deck", "hold", { ...single, modifiers: ["ShiftLeft"] }), /may still be held/);
	await player.up("b");
	await assert.rejects(player.down("b", "deck", "tap", single), /may still be held/);
	await player.up("b");
	offline = false;
	await player.down("b", "deck", "tap", single);
	await player.up("a");
	assert.deepEqual(calls, [["42:1"], ["37:1"], ["37:0"], ["37:0"], ["37:0"], ["37:1", "37:0"], ["42:0"]]);
});

test("Tap failure cleans up in reverse order and release failure retries", async () => {
	let failNext = true;
	const { player, calls } = fake(undefined, async () => {
		if (!failNext) return;
		failNext = false;
		throw new Error("timeout");
	});
	await assert.rejects(player.down("a", "deck", "tap", combo), /Cleanup sent key-up/);
	await player.down("b", "deck", "hold", combo);
	failNext = true;
	await assert.rejects(player.up("b"), /retry sent key-up/);
	assert.deepEqual(calls, [
		["29:1", "42:1", "50:1", "50:0", "42:0", "29:0"], ["50:0", "42:0", "29:0"],
		["29:1", "42:1", "50:1"], ["50:0", "42:0", "29:0"], ["50:0", "42:0", "29:0"],
	]);
});

test("second down ends only that Hold, suppresses repeats until up and allows reuse", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { player, calls } = fake();
	await player.down("a", "deck", "hold", combo);
	await player.down("b", "deck", "hold", shift);
	t.mock.timers.tick(60_000);
	await player.down("a", "deck", "hold", combo);
	assert.deepEqual(calls, [["29:1", "42:1", "50:1"], ["50:0", "29:0"]]);
	await player.down("a", "deck", "hold", combo);
	await player.up("a");
	await player.up("b");
	await player.down("a", "deck", "hold", shift);
	await player.up("a");
	assert.deepEqual(calls.slice(2), [["42:0"], ["42:1"], ["42:0"]]);
});

test("second down cancels a Hold waiting for startup", async () => {
	const ready = Promise.withResolvers();
	const { player, calls } = fake(() => ready.promise);
	const pending = player.down("a", "deck", "hold", shift);
	await player.down("a", "deck", "hold", shift);
	ready.resolve();
	await pending;
	await player.up("a");
	assert.deepEqual(calls, []);
});

test("an available daemon is reused", async () => {
	const service = new PlaybackService(async () => true, async () => assert.fail("unexpected start"));
	await service.prepare();
});

test("buttons share startup and wait for a working socket", async t => {
	const socket = process.env.YDOTOOL_SOCKET;
	delete process.env.YDOTOOL_SOCKET;
	t.after(() => { if (socket !== undefined) process.env.YDOTOOL_SOCKET = socket; });
	let starts = 0;
	let probes = 0;
	const service = new PlaybackService(async () => ++probes === 3, async () => { starts++; });
	const first = service.prepare();
	assert.equal(service.prepare(), first);
	await service.starting;
	await service.prepare();
	assert.equal(starts, 1);
	assert.equal(probes, 3);
});

test("a failed custom socket check allows retry without starting a different daemon", async t => {
	const socket = process.env.YDOTOOL_SOCKET;
	process.env.YDOTOOL_SOCKET = "/custom/socket";
	t.after(() => {
		if (socket === undefined) delete process.env.YDOTOOL_SOCKET;
		else process.env.YDOTOOL_SOCKET = socket;
	});
	let ready = false;
	const service = new PlaybackService(async () => ready, async () => assert.fail("unexpected start"));
	await assert.rejects(service.prepare(), /YDOTOOL_SOCKET/);
	ready = true;
	await service.prepare();
});
