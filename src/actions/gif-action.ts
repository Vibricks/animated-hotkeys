import {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	KeyUpEvent,
	SendToPluginEvent,
	JsonValue,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
	streamDeck,
} from "@elgato/streamdeck";
import { exec } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { PlaybackService } from "../playback";
import { ShortcutPlayback, pressMode, type PressMode, type Shortcut } from "../tap";
import { decodeGifToFrames, Frame } from "../gif";

/** Логирование через штатный логгер SDK (пишет в logs/ плагина). */
async function dbg(msg: string): Promise<void> {
	streamDeck.logger.info(msg);
}

/**
 * Открывает системный диалог выбора файла и возвращает абсолютный путь.
 * Сначала пробует kdialog (KDE), затем zenity (GTK). Если оба отсутствуют
 * или пользователь отменил — возвращает null.
 */
function pickGifFile(): Promise<string | null> {
	return new Promise((resolve) => {
		const tryKdialog = (): void => {
			exec(
				`kdialog --getopenfilename "$HOME" "image/gif"`,
				(err, stdout) => {
					if (!err && stdout.trim()) {
						resolve(stdout.trim());
					} else {
						tryZenity();
					}
				},
			);
		};

		const tryZenity = (): void => {
			exec(
				`zenity --file-selection --file-filter='GIF | *.gif'`,
				(err, stdout) => {
					if (!err && stdout.trim()) {
						resolve(stdout.trim());
					} else {
						resolve(null);
					}
				},
			);
		};

		tryKdialog();
	});
}

/**
 * Настройки, которые пользователь задаёт в Property Inspector.
 */
type GifSettings = {
	/** Абсолютный путь к .gif файлу. */
	gifPath?: string;
	shortcut?: Shortcut | null;
	mode?: PressMode;
	/** Множитель скорости (1 = как в самом GIF). */
	speed?: number;
};

/**
 * Состояние анимации для конкретного экземпляра кнопки.
 * У каждой кнопки на деке свой context (id), поэтому храним по нему.
 */
type AnimationState = {
	frames: Frame[];
	index: number;
	timer: NodeJS.Timeout | null;
	/** Идентификатор поколения. tick останавливается, если оно устарело. */
	generation: number;
	/** Какой путь сейчас играет — для отсева дублирующих/устаревших запросов. */
	path: string;
	speed: number;
};

const tracePresses = process.env.ANIMATED_HOTKEYS_TRACE === "1";

function traceEvent(event: string, context?: string): void {
	if (tracePresses) streamDeck.logger.info(
		["Tacto probe", event, Date.now(), context].filter(value => value !== undefined).join(" "),
	);
}

@action({ UUID: "dev.animatedhotkeys.hotkey" })
export class AnimatedHotkey extends SingletonAction<GifSettings> {
	/** Карта: context кнопки -> состояние её анимации. */
	private readonly animations = new Map<string, AnimationState>();

	/** Монотонный счётчик поколений анимаций (для борьбы с гонкой при смене GIF). */
	private generationCounter = 0;

	private readonly playback = new PlaybackService();
	private readonly shortcuts = new ShortcutPlayback(
		() => this.playback.prepare(), undefined, () => this.playback.invalidate(),
	);
	private readonly visible = new Map<string, { device: string; settings: GifSettings }>();

	private async showPlaybackMessage(context: string, message: string): Promise<void> {
		const inspector = streamDeck.ui.current;
		if (inspector?.action.id === context) {
			await inspector.sendToPropertyInspector({ event: "playback", message });
		}
	}

	private async preparePlayback(context: string): Promise<void> {
		let message = "Shortcut playback ready";
		try {
			await this.playback.prepare();
		} catch (error) {
			message = error instanceof Error ? error.message : "Check ydotoold setup.";
			streamDeck.logger.error(message);
		}
		await this.showPlaybackMessage(context, message);
	}

	private async reportFailure(
		error: unknown, actionApi?: DidReceiveSettingsEvent<GifSettings>["action"],
	): Promise<void> {
		const message = error instanceof Error ? error.message : "Check ydotoold and its socket.";
		streamDeck.logger.error(message);
		if (actionApi) {
			await Promise.allSettled([actionApi.showAlert(), this.showPlaybackMessage(actionApi.id, message)]);
		} else {
			const inspector = streamDeck.ui.current;
			if (inspector) await this.showPlaybackMessage(inspector.action.id, message).catch(() => {});
		}
	}

	override async onKeyDown(ev: KeyDownEvent<GifSettings>): Promise<void> {
		traceEvent("keyDown", ev.action.id);
		if (tracePresses) return;
		const context = this.visible.get(ev.action.id);
		if (!context) return;
		const { device, settings } = context;
		const report = (error: unknown) => this.reportFailure(error, ev.action);
		await this.shortcuts.down(ev.action.id, device, pressMode(settings.mode), settings.shortcut)
			.catch(report);
	}

	override async onKeyUp(ev: KeyUpEvent<GifSettings>): Promise<void> {
		traceEvent("keyUp", ev.action.id);
		await this.shortcuts.up(ev.action.id).catch(error => this.reportFailure(error, ev.action));
	}

	async disconnect(device: string): Promise<void> {
		traceEvent("deviceDidDisconnect");
		for (const [id, context] of this.visible) {
			if (context.device === device) {
				traceEvent("deviceDidDisconnect", id);
				this.visible.delete(id);
				this.stopAnimation(id);
			}
		}
		await this.shortcuts.disconnect(device).catch(error => this.reportFailure(error));
	}

	async shutdown(): Promise<void> {
		for (const id of this.animations.keys()) this.stopAnimation(id);
		this.visible.clear();
		await this.shortcuts.shutdown().catch(error => this.reportFailure(error));
	}

	/**
	 * Кнопка появилась на экране (запуск дека / переход на страницу).
	 * Здесь стартуем анимацию.
	 */
	override async onWillAppear(ev: WillAppearEvent<GifSettings>): Promise<void> {
		traceEvent("willAppear", ev.action.id);
		this.visible.set(ev.action.id, { device: ev.action.device.id, settings: ev.payload.settings });
		if (ev.payload.settings.shortcut) void this.preparePlayback(ev.action.id).catch(error => streamDeck.logger.error(String(error)));
		await this.startAnimation(ev.action.id, ev.payload.settings, ev.action);
	}

	/**
	 * Кнопка скрылась — обязательно гасим таймер, иначе утечка.
	 */
	override async onWillDisappear(ev: WillDisappearEvent<GifSettings>): Promise<void> {
		traceEvent("willDisappear", ev.action.id);
		this.visible.delete(ev.action.id);
		this.stopAnimation(ev.action.id);
		await this.shortcuts.up(ev.action.id).catch(error => this.reportFailure(error));
	}

	/**
	 * Пользователь поменял настройки в Property Inspector — перезапускаем.
	 */
	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<GifSettings>): Promise<void> {
		const context = this.visible.get(ev.action.id);
		if (!context) return;
		const settings = ev.payload.settings;
		const changed = pressMode(context.settings.mode) !== pressMode(settings.mode)
			|| JSON.stringify(context.settings.shortcut) !== JSON.stringify(settings.shortcut);
		context.settings = settings;
		const cleanup = this.shortcuts.settingsChanged(ev.action.id, pressMode(settings.mode), settings.shortcut)
			.catch(error => this.reportFailure(error, ev.action));
		if (changed && settings.shortcut) void this.preparePlayback(ev.action.id).catch(error => streamDeck.logger.error(String(error)));
		await Promise.all([cleanup, this.startAnimation(ev.action.id, settings, ev.action)]);
	}

	/**
	 * Сообщение от Property Inspector. Используем для кнопки "Browse":
	 * запускаем системный диалог выбора файла (kdialog/zenity) и сохраняем путь.
	 */
	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, GifSettings>): Promise<void> {
		await dbg(`onSendToPlugin payload: ${JSON.stringify(ev.payload)}`);
		const payload = ev.payload as { event?: string } | undefined;
		if (payload?.event === "playback") {
			await this.preparePlayback(ev.action.id);
			return;
		}
		if (payload?.event !== "browse") {
			return;
		}

		await dbg("Browse requested, opening file dialog");

		const path = await pickGifFile();
		if (!path) {
			await dbg("Dialog cancelled or returned empty");
			return;
		}

		await dbg(`Dialog returned: "${path}"`);

		const current = await ev.action.getSettings();
		const newSettings: GifSettings = {
			...current,
			gifPath: path,
		};

		// Пишем в настройки (чтобы поле в PI обновилось и значение сохранилось).
		await ev.action.setSettings(newSettings);

		// И СРАЗУ запускаем анимацию с гарантированно правильным путём.
		// На onDidReceiveSettings не полагаемся — он приходит с задержкой и
		// иногда с устаревшим gifPath (off-by-one, который мы и ловили).
		if (this.visible.has(ev.action.id)) await this.startAnimation(ev.action.id, newSettings, ev.action as never);
	}

	/**
	 * Декодирует GIF и запускает цикл смены кадров через setImage.
	 */
	private async startAnimation(
		context: string,
		settings: GifSettings,
		actionApi: WillAppearEvent<GifSettings>["action"],
	): Promise<void> {
		const rawPath = settings.gifPath?.trim();
		if (!rawPath) {
			this.stopAnimation(context);
			await Promise.all([actionApi.setImage(), actionApi.setTitle("")]);
			return;
		}

		// Раскрываем ~ в домашнюю директорию.
		const path = rawPath.startsWith("~")
			? join(homedir(), rawPath.slice(1))
			: rawPath;

		// Защита от устаревшего onDidReceiveSettings: если эта же гифка уже
		// играет (живой таймер на тот же путь), повторный запуск игнорируем.
		// Именно это отсекает лагающее событие со старым gifPath.
		const speed = settings.speed && settings.speed > 0 ? settings.speed : 1;
		const existing = this.animations.get(context);
		if (existing && existing.path === path && existing.speed === speed && existing.frames.length > 0) {
			await dbg(`Already playing "${path}", ignoring duplicate start`);
			return;
		}

		// Новое поколение присваиваем СРАЗУ и пишем в map — это мгновенно
		// "убивает" предыдущий цикл анимации ещё до того, как мы начнём
		// долгое декодирование нового GIF. Иначе старый цикл успевает
		// показать свои кадры, пока новый декодится (off-by-one мигание).
		this.stopAnimation(context);
		const generation = ++this.generationCounter;
		this.animations.set(context, { frames: [], index: 0, timer: null, generation, path, speed });

		await actionApi.setTitle("");
		await dbg(`Loading GIF from path: "${path}" (gen ${generation})`);

		let frames: Frame[];
		try {
			const buffer = await readFile(path);
			await dbg(`File read OK, ${buffer.length} bytes. Decoding...`);
			frames = await decodeGifToFrames(buffer);
			await dbg(`Decoded ${frames.length} frames`);
		} catch (err) {
			await dbg(`ERROR: ${String(err)}\n${err instanceof Error ? err.stack : ""}`);
			await actionApi.setTitle("GIF error");
			return;
		}

		// Пока декодировали, мог прийти ещё более новый запрос — проверяем.
		const afterDecode = this.animations.get(context);
		if (!afterDecode || afterDecode.generation !== generation) {
			await dbg(`gen ${generation} superseded during decode, aborting`);
			return;
		}

		if (frames.length === 0) {
			await actionApi.setTitle("Empty GIF");
			return;
		}

		// Один кадр — это просто статичная картинка, таймер не нужен.
		if (frames.length === 1) {
			this.animations.set(context, { frames, index: 0, timer: null, generation, path, speed });
			await actionApi.setImage(frames[0].dataUrl);
			return;
		}

		const state: AnimationState = { frames, index: 0, timer: null, generation, path, speed };
		this.animations.set(context, state);

		const tick = async (): Promise<void> => {
			// Если для этой кнопки уже стартовало другое поколение — выходим.
			// Это убивает гонку при быстрой смене GIF (два цикла на одну кнопку).
			const live = this.animations.get(context);
			if (!live || live.generation !== generation) {
				return;
			}

			const current = state.frames[state.index];
			await actionApi.setImage(current.dataUrl);

			// Ещё одна проверка после await — настройки могли смениться, пока ждали.
			const stillLive = this.animations.get(context);
			if (!stillLive || stillLive.generation !== generation) {
				return;
			}

			// Длительность кадра из самого GIF (мс), c защитой от слишком быстрых.
			const delay = Math.max(20, current.delayMs / speed);
			state.index = (state.index + 1) % state.frames.length;
			state.timer = setTimeout(tick, delay);
		};

		await tick();
	}

	/**
	 * Останавливает анимацию и чистит состояние.
	 */
	private stopAnimation(context: string): void {
		const state = this.animations.get(context);
		if (state?.timer) {
			clearTimeout(state.timer);
		}
		this.animations.delete(context);
	}
}
