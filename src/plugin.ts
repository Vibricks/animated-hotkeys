import streamDeck, { LogLevel } from "@elgato/streamdeck";

import { AnimatedHotkey } from "./actions/gif-action";

streamDeck.logger.setLevel(LogLevel.INFO);

const hotkey = new AnimatedHotkey();
streamDeck.actions.registerAction(hotkey);
streamDeck.devices.onDeviceDidDisconnect(ev => hotkey.disconnect(ev.device.id));

let shutdown: Promise<void> | undefined;
function releaseKeys(): Promise<void> {
	return shutdown ??= hotkey.shutdown();
}

for (const [signal, exitCode] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
	process.on(signal, () => {
		void releaseKeys().finally(() => process.exit(exitCode));
	});
}
process.once("beforeExit", () => void releaseKeys());

streamDeck.connect();
