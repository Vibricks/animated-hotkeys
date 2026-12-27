# Animated Hotkeys

A Linux-first OpenDeck plugin based on [GifDeck](https://github.com/GitFlowLink/gifdeck) by Vladimir (GitFlowLink), under the original [MIT license](LICENSE).

Each keypad button can store a GIF, a shortcut, both or neither. The inspector saves **Press mode** per button. Existing buttons default to **Tap**, which plays the shortcut once per press. **Hold** keeps the shortcut pressed until you release the deck button. If the deck misses a release, press and release the same button again to end the Hold. The fallback applies to Tacto and physical decks. A duplicate down event can end a Hold early. A button without a shortcut sends no keys.

## Install in OpenDeck

1. Extract the release ZIP.
2. In OpenDeck Settings, open the configuration directory. Copy the extracted `dev.animatedhotkeys.sdPlugin` folder into its `plugins` folder.
3. Fully quit OpenDeck from the tray and reopen it. Add **Animated Hotkeys** to a spare button.

For a source build, use Node.js 20+ and npm. Run `npm ci` and `npm run build`, then copy the resulting `dev.animatedhotkeys.sdPlugin` folder as described above.

Browse with KDialog or Zenity, or paste an absolute GIF path and press Enter. Adjust speed from 0.25× to 4×. Click Record Shortcut and press one key, optionally holding Ctrl, Alt, Shift or Super. To record Shift alone, press and release Shift while recording. Moving focus cancels recording. Desktop shortcuts may be intercepted and labels can vary by layout. Arbitrary chords are unsupported.

## Linux shortcut playback

Playback uses /usr/bin/ydotool and requires a running ydotoold with a socket accessible to OpenDeck. Keep the socket private. Any client with access can inject desktop input. Run OpenDeck as your ordinary user. Recording and GIFs work without the daemon.

When a button with a shortcut appears or you record one, Animated Hotkeys checks the daemon connection. If needed, it runs `systemctl --user start ydotool.service` and waits for the socket. Buttons share startup. The service can continue running after OpenDeck exits. Login startup is a separate system setting.

On CachyOS the packaged user service requires existing uinput access. Check `systemctl --user status ydotool.service` for failures. If you use a custom YDOTOOL_SOCKET or your distribution lacks this user service, start your daemon separately. To stop the user service use `systemctl --user stop ydotool`. Loading a configured button can start it again.

Test K, then Shift + K, in a blank disposable editor before trying application shortcuts. Expect k then K with Caps Lock off on a US layout. Playback maps physical positions, so layout and desktop bindings matter. Unsupported codes and client errors trigger an alert and a plugin log entry. If ydotool fails, the plugin attempts key-up for keys that may have gone down, preserving keys owned by another button. If the daemon or socket remains unavailable, release cannot be confirmed. Pending releases are retried before further output and at normal shutdown. Forced process termination can bypass cleanup. A Tap whose primary key is already held by another button is skipped.

On niri Wayland with OpenDeck 2.14.3, real browser Tacto traces showed matching events for short taps and a 2.15-second press. Another press on the same button arrived about 1.28 seconds after an earlier press, with no intervening key-up, disappearance, or disconnect event. The gesture that caused the missing release is unconfirmed. There is no time limit. If a release goes missing and no cleanup event reaches the plugin, the key can stay down until you press that button again. Tap, Hold, disconnect cleanup while Shift was held, and mode persistence after an OpenDeck restart were verified with Tacto on niri Wayland. Page switching, physical decks, and X11 were skipped.

## Verify with OpenDeck and Tacto

1. In OpenDeck, use its tray menu to quit fully, then reopen it from your app menu. Connect your browser Tacto deck as usual and add Animated Hotkeys to two spare slots.
2. In the first slot's inspector, choose **Tap** and record K. In the second, choose **Hold** and record Shift by pressing and releasing it. Switch inspectors and restart OpenDeck to check both modes persisted. Add a GIF to one slot to check it still plays.
3. In a disposable editor, turn Caps Lock off and focus the text field. A held Tap should type one lowercase k. Use Tacto on a second device if possible. On the same computer, clicking Tacto can move focus into the browser, so verify where the text lands before interpreting the result.
4. Hold Shift in Tacto, type K, release Shift, then type K again. Expect `Kk`. Use your physical keyboard for K if Tacto handles only one press at a time. The fake-backend tests cover simultaneous virtual buttons.

To collect Tacto evidence, fully quit from the OpenDeck tray first, then launch from a terminal with `ANIMATED_HOTKEYS_TRACE=1 opendeck`. In this session Animated Hotkeys sends no input. The plugin logs event names, timestamps in milliseconds and action context IDs. Look for `Tacto probe` in the Animated Hotkeys `logs` folder. Try a brief tap, then a three-second press and release over the same button. Try a press dragged off the button before release, closing the browser tab while still pressed, and disconnecting Tacto while still pressed after reconnecting. A normal release must send a matching `keyUp`. Losing the button or device must send a matching `keyUp`, `willDisappear`, or `deviceDidDisconnect` so the plugin can clean up. Quit and relaunch normally to end the diagnostic session.

Run `node --experimental-strip-types tests/tap.mjs` with Node 22.6+ for mock playback tests.
