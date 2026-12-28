import { randomUUID } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import {
	app,
	BrowserWindow,
	ipcMain,
	nativeImage,
	Notification,
	shell,
} from "electron";
import type { AuthProvider, Provider } from "@oneglanse/types";
import {
	AUTH_PROVIDER_LIST,
	PROVIDER_LIST,
} from "@oneglanse/types";
import {
	getAuthSessionFile,
	readPersistedAuthStatus,
	readProviderAccountLabel,
	resetProviderAuthData,
	setProviderAccountLabel,
} from "@oneglanse/agent/auth-sessions";
import type { QueryBankItem } from "./oppvera.js";
import {
	checkDevice,
	fetchQueryBank,
	pairDevice,
	uploadCaptures,
} from "./oppvera.js";
import { ensureSupportDirs } from "./paths.js";
import { pythonStatus, setupCamoufoxEnv } from "./python.js";
import { applyDesktopRuntimeEnv } from "./runtimeEnv.js";
import type { DeviceRecord } from "./storage.js";
import {
	clearDevice,
	deviceByCampaign,
	listDevices,
	pendingCaptures,
	deleteCapture,
	readDevice,
	readPrefs,
	removeDevice,
	saveDevice,
	setDeviceTokenStatus,
	updateDeviceLabels,
	setActiveCampaign,
	setLastRunProviders,
	setMaxGroupSize,
	saveRunSchedule,
	removeRunSchedule,
	markRunSchedules,
	assertGroupSize,
	writeCapture,
	saveLastRunManifest,
	type RunScheduleInput,
} from "./storage.js";
import type { StoredCapture } from "./ingest.js";
import {
	handleCaptureStdoutLine,
	sendCaptureLog,
} from "./captureProtocol.js";
import {
	applyWatchDebugEnv,
	shouldOpenWatchDevTools,
} from "./watchDebug.js";
import {
	formatWatchVersionLabel,
	WATCH_VERSION,
} from "./version.js";
import {
	campaignIdsForRunSchedules,
	companyScheduleKey,
	dueRunSchedules,
	formatRunScheduleLine,
	isoWeekKey,
	SCHEDULE_POLL_INTERVAL_MS,
	SCHEDULE_PRIVACY_NOTE,
	type RunSchedule,
} from "./watchSchedule.js";
import {
	buildItemsForProviders,
	buildItemsForSlots,
	countFailedInManifest,
	failedSlotsFromManifest,
	filterBankByQueryIds,
	jobQueriesForProviderSession,
	resetFailedSlotsInManifest,
	type RunItemRecord,
	type RunSlot,
} from "./runPlan.js";

const here = dirname(fileURLToPath(import.meta.url));

type RunItem = RunItemRecord;

type PublicDevice = Omit<DeviceRecord, "device_token">;

type AppState = {
	paired: boolean;
	device: PublicDevice | null;
	campaigns: PublicDevice[];
	maxGroupSize: number;
	queries: QueryBankItem[];
	providers: Array<{
		id: AuthProvider;
		connected: boolean;
		connecting: boolean;
		error: string | null;
		accountLabel: string | null;
	}>;
	runtimeProviders: Array<{ id: Provider; connected: boolean }>;
	runItems: RunItem[];
	running: boolean;
	retryFailedCount: number;
	pendingSync: number;
	pendingCaptures: Array<{
		client_capture_id: string;
		campaign_id: string;
		campaign_name: string;
		question: string;
		provider_id: string;
		provider_label: string;
		captured_at: string;
		sync_status: StoredCapture["sync_status"];
		sync_error: string | null;
		paired: boolean;
	}>;
	lastSyncAt: string | null;
	lastSyncUploaded: number | null;
	lastSyncFailed: number | null;
	lastError: string | null;
	python: { ok: boolean; message: string; needsSetup: boolean };
	appVersion: string;
	appVersionLabel: string;
	scheduleNote: string;
	schedules: RunSchedule[];
	scheduleSummaries: string[];
	schedulePrivacyNote: string;
};

let win: BrowserWindow | null = null;
let queries: QueryBankItem[] = [];
let runItems: RunItem[] = [];
let running = false;
let runCancelled = false;
let activeChild: ChildProcess | null = null;
let lastSyncAt: string | null = null;
let lastSyncUploaded: number | null = null;
let lastSyncFailed: number | null = null;
let lastError: string | null = null;
const connectingProviders = new Set<AuthProvider>();
let python = {
	ok: false,
	message: "Checking Python…",
	pythonBin: null as string | null,
};
let pythonSetupRunning = false;
let pythonCheck: Promise<void> | null = null;

function supportEnv() {
	const dirs = ensureSupportDirs();
	process.env.WATCH_SUPPORT_ROOT = dirs.root;
	applyDesktopRuntimeEnv({
		authRoot: dirs.authRoot,
		pythonBin: process.env.CAMOUFOX_PYTHON_BIN,
	});
	return dirs;
}

function publicDevice(device: DeviceRecord | null) {
	if (!device) return null;
	const { device_token: _token, ...rest } = device;
	return rest;
}

function hydrateRunItemsFromPrefs(): void {
	const device = readDevice();
	const manifest = readPrefs().lastRunManifest;
	if (!device || !manifest || manifest.campaign_id !== device.campaign_id) {
		runItems = [];
		return;
	}
	runItems = structuredClone(manifest.items);
}

function persistActiveRunManifest(): void {
	const device = readDevice();
	if (!device || runItems.length === 0) {
		saveLastRunManifest(null);
		return;
	}
	const items = runItems.filter((row) => row.campaign_id === device.campaign_id);
	if (items.length === 0) {
		saveLastRunManifest(null);
		return;
	}
	saveLastRunManifest({
		campaign_id: device.campaign_id,
		items: structuredClone(items),
	});
}

async function providerCards() {
	supportEnv();
	const cards = [];
	for (const id of AUTH_PROVIDER_LIST) {
		const status = await readPersistedAuthStatus(id).catch(() => null);
		const connected = existsSync(getAuthSessionFile(id));
		const manualLabel = status?.accountLabel?.trim() || null;
		const accountLabel = connected
			? manualLabel ||
				(await readProviderAccountLabel(id).catch(() => null))
			: null;
		cards.push({
			id,
			connected,
			connecting: connectingProviders.has(id),
			error: status?.error ?? null,
			accountLabel,
		});
	}
	return cards;
}

const AUTH_FOR: Record<Provider, AuthProvider> = {
	chatgpt: "chatgpt",
	perplexity: "perplexity",
	gemini: "gemini",
	"ai-overview": "google",
	claude: "claude",
};

async function snapshot(): Promise<AppState> {
	const device = readDevice();
	let providers: AppState["providers"] = AUTH_PROVIDER_LIST.map((id) => ({
		id,
		connected: false,
		connecting: false,
		error: null,
		accountLabel: null,
	}));
	try {
		providers = await providerCards();
	} catch (error) {
		console.error("[watch] provider status failed:", error);
	}
	const prefs = readPrefs();
	const devices = listDevices();
	const waiting = pendingCaptures()
		.slice()
		.sort((a, b) => String(a.captured_at).localeCompare(String(b.captured_at)))
		.map((capture) => {
			const captureDevice = capture.campaign_id
				? deviceByCampaign(capture.campaign_id)
				: null;
			return {
				client_capture_id: capture.client_capture_id,
				campaign_id: capture.campaign_id || "",
				campaign_name:
					capture.campaign_name ||
					captureDevice?.campaign_name ||
					"Unknown campaign",
				question: capture.question,
				provider_id: capture.provider_id,
				provider_label: capture.provider_label,
				captured_at: capture.captured_at,
				sync_status: capture.sync_status,
				sync_error: capture.sync_error || null,
				paired: Boolean(captureDevice),
			};
		});
	const scheduleSummaries = prefs.schedules
		.filter((schedule) => schedule.enabled)
		.map((schedule) =>
			formatRunScheduleLine(
				schedule,
				schedule.companyIds.map((id) => companyLabel(id, devices)),
			),
		);
	return {
		paired: Boolean(device),
		device: publicDevice(device),
		campaigns: devices.map((row) => publicDevice(row)!),
		maxGroupSize: prefs.maxGroupSize,
		queries,
		providers,
		runtimeProviders: PROVIDER_LIST.map((id) => ({
			id,
			connected: existsSync(getAuthSessionFile(AUTH_FOR[id])),
		})),
		runItems,
		running,
		retryFailedCount: device
			? countFailedInManifest(runItems, device.campaign_id)
			: 0,
		pendingSync: waiting.length,
		pendingCaptures: waiting,
		lastSyncAt,
		lastSyncUploaded,
		lastSyncFailed,
		lastError,
		python: {
			ok: python.ok,
			message: python.message,
			needsSetup: !python.ok && Boolean(python.pythonBin),
		},
		appVersion: WATCH_VERSION.version,
		appVersionLabel: formatWatchVersionLabel(),
		scheduleNote: scheduleSummaries.length
			? scheduleSummaries.join(". ")
			: "No scheduled run yet. Open Advanced settings to choose a day.",
		schedules: prefs.schedules,
		scheduleSummaries,
		schedulePrivacyNote: SCHEDULE_PRIVACY_NOTE,
	};
}

function companyLabel(companyId: string, devices: DeviceRecord[]): string {
	const match = devices.find((device) => companyScheduleKey(device) === companyId);
	if (match?.company_name?.trim()) return match.company_name.trim();
	if (companyId.startsWith("name:")) return companyId.slice("name:".length) || "No company";
	if (companyId === "none") return "No company";
	return "Company";
}

function campaignIdsForSchedules(schedules: RunSchedule[]): string[] {
	return campaignIdsForRunSchedules(schedules, listDevices(), readPrefs().schedules);
}

function automaticProviders(): Provider[] {
	const last = readPrefs().lastRunProviders;
	return selectedProviders(last.length > 0 ? last : DEFAULT_AUTO_RUN_PROVIDERS);
}

const DEFAULT_AUTO_RUN_PROVIDERS: Provider[] = ["chatgpt", "claude"];

async function captureCampaignIds(
	ids: string[],
	providers: Provider[],
): Promise<void> {
	for (let index = 0; index < ids.length; index += 1) {
		if (runCancelled) break;
		const campaignId = ids[index]!;
		const device = deviceByCampaign(campaignId);
		if (!device) {
			lastError = `Campaign ${campaignId} is not paired.`;
			continue;
		}
		try {
			await ensureCampaignToken(device);
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
			continue;
		}
		let bank: QueryBankItem[] = [];
		try {
			bank = await fetchQueryBank(device);
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
			continue;
		}
		if (bank.length === 0) {
			lastError = `${device.campaign_name} query bank is empty.`;
			continue;
		}
		try {
			await captureCampaign({
				device,
				bank,
				providers,
				replaceItems: index === 0,
			});
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
	}
}

async function runScheduledBankIfDue(): Promise<void> {
	if (running) return;
	const due = dueRunSchedules(readPrefs().schedules, new Date());
	if (due.length === 0) return;
	const campaignIds = campaignIdsForSchedules(due);
	if (campaignIds.length === 0) return;
	let providers: Provider[];
	try {
		providers = automaticProviders();
	} catch {
		return;
	}
	await refreshPython();
	if (!python.ok) return;
	running = true;
	runCancelled = false;
	lastError = null;
	runItems = [];
	try {
		await captureCampaignIds(campaignIds, providers);
		setLastRunProviders(providers);
		markRunSchedules(
			due.map((schedule) => schedule.id),
			isoWeekKey(new Date()),
		);
	} catch (error) {
		lastError = error instanceof Error ? error.message : String(error);
		markRunSchedules(
			due.map((schedule) => schedule.id),
			isoWeekKey(new Date()),
		);
	} finally {
		activeChild = null;
		running = false;
		runCancelled = false;
		await pushState();
	}
	if (Notification.isSupported()) {
		new Notification({
			title: "Oppvera Watch",
			body: "Scheduled query bank run finished. Open Sync to confirm uploads.",
		}).show();
	}
}

function startScheduleTimer(): void {
	const tick = () => {
		void runScheduledBankIfDue();
	};
	setInterval(tick, SCHEDULE_POLL_INTERVAL_MS);
	setTimeout(tick, 30_000);
}

async function pushState(): Promise<AppState> {
	const state = await snapshot();
	win?.webContents.send("watch:state", state);
	return state;
}

let labelRefresh: Promise<boolean> | null = null;

function revokedTokenMessage(campaignName: string): string {
	return `${campaignName} token was revoked. Pair that campaign again in Settings, or remove it.`;
}

async function refreshPairedLabelsOnce(): Promise<boolean> {
	let changed = false;
	for (const device of listDevices()) {
		const check = await checkDevice(device);
		if (check.kind === "unreachable") {
			console.error(
				`[watch] campaign token check failed for ${device.campaign_id}:`,
				check.message,
			);
			continue;
		}
		if (check.kind === "revoked") {
			if (setDeviceTokenStatus(device.campaign_id, "revoked")) changed = true;
			continue;
		}
		if (setDeviceTokenStatus(device.campaign_id, "ok")) changed = true;
		const identity = check.identity;
		if (!identity || identity.campaign_id !== device.campaign_id) continue;
		if (
			updateDeviceLabels(device.campaign_id, {
				campaign_name: identity.campaign_name,
				company_name: identity.company_name,
			})
		) {
			changed = true;
		}
	}
	return changed;
}

async function ensureCampaignToken(device: DeviceRecord): Promise<void> {
	const latest = deviceByCampaign(device.campaign_id) ?? device;
	const check = await checkDevice(latest);
	if (check.kind === "revoked") {
		setDeviceTokenStatus(latest.campaign_id, "revoked");
		throw new Error(revokedTokenMessage(latest.campaign_name));
	}
	if (check.kind === "ok") {
		setDeviceTokenStatus(latest.campaign_id, "ok");
		return;
	}
	if (latest.token_status === "revoked") {
		throw new Error(revokedTokenMessage(latest.campaign_name));
	}
}

function refreshPairedLabels(): Promise<boolean> {
	if (labelRefresh) return labelRefresh;
	labelRefresh = refreshPairedLabelsOnce().finally(() => {
		labelRefresh = null;
	});
	return labelRefresh;
}

function publishLabelRefresh(): void {
	void refreshPairedLabels().then((changed) => {
		if (changed) return pushState();
	});
}

function isElectronBinary(bin: string): boolean {
	return /electron/i.test(bin) || /Oppvera Watch/i.test(bin);
}

function looksLikeNode(bin: string): boolean {
	const name = basename(bin).replace(/\.exe$/i, "").toLowerCase();
	return name === "node";
}

function packagedRoot(): string {
	return join(process.resourcesPath, "app.asar.unpacked");
}

function childScript(name: string): string {
	if (app.isPackaged) {
		return join(process.resourcesPath, "app.asar", "dist", name);
	}
	return join(here, name);
}

function childNodeBin(): string {
	if (app.isPackaged) return process.execPath;
	const candidates = [
		process.env.npm_node_execpath,
		"/opt/homebrew/bin/node",
		"/usr/local/bin/node",
		"/usr/bin/node",
	].filter((value): value is string => Boolean(value));
	for (const candidate of candidates) {
		if (
			existsSync(candidate) &&
			looksLikeNode(candidate) &&
			!isElectronBinary(candidate)
		) {
			return candidate;
		}
	}
	return process.execPath;
}

function childEnv(bin: string): NodeJS.ProcessEnv {
	const env = { ...process.env };
	// Electron injects these into GUI children. Real Node and Firefox abort
	// immediately (exit 243) if DYLD_INSERT_LIBRARIES still points at Electron.
	delete env.DYLD_INSERT_LIBRARIES;
	delete env.DYLD_LIBRARY_PATH;
	delete env.LD_PRELOAD;
	delete env.LD_LIBRARY_PATH;
	delete env.CHROME_CRASHPAD_PIPE_NAME;
	delete env.ELECTRON_NO_ASAR;
	delete env.ELECTRON_NO_ATTACH_CONSOLE;
	if (app.isPackaged || isElectronBinary(bin)) {
		env.ELECTRON_RUN_AS_NODE = "1";
	} else {
		delete env.ELECTRON_RUN_AS_NODE;
	}
	env.WATCH_SUPPORT_ROOT = supportEnv().root;
	const pathParts = [
		env.PATH,
		"/opt/homebrew/bin",
		"/usr/local/bin",
		"/usr/bin",
		"/bin",
	].filter(Boolean);
	env.PATH = [...new Set(pathParts.join(":").split(":"))].join(":");
	return env;
}

function spawnNode(script: string, args: string[]) {
	const bin = childNodeBin();
	console.log("[watch] spawn", bin, script, args.join(" "));
	return spawn(bin, [script, ...args], {
		cwd: app.isPackaged ? packagedRoot() : join(here, ".."),
		env: childEnv(bin),
		stdio: ["ignore", "pipe", "pipe"],
		detached: process.platform !== "win32",
	});
}

function killProcessTree(child: ChildProcess | null): void {
	if (!child?.pid || child.killed) return;
	const pid = child.pid;
	console.log("[watch] stopping child", pid);
	if (process.platform === "win32") {
		spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
			stdio: "ignore",
		});
		return;
	}
	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		child.kill("SIGTERM");
	}
}

function waitForChild(
	child: ReturnType<typeof spawn>,
	label: string,
): Promise<void> {
	return new Promise((resolve, reject) => {
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (chunk) => {
			const text = String(chunk);
			stdout += text;
			console.log(`[watch ${label}]`, text.trimEnd());
		});
		child.stderr?.on("data", (chunk) => {
			const text = String(chunk);
			stderr += text;
			console.error(`[watch ${label}]`, text.trimEnd());
		});
		child.on("error", (error) => {
			reject(new Error(`Could not start ${label}: ${error.message}`));
		});
		child.on("exit", (code, signal) => {
			if (code === 0) {
				resolve();
				return;
			}
			const detail =
				(stderr.trim() || stdout.trim()) ||
				`${label} exited ${code ?? "null"}${signal ? ` (${signal})` : ""}`;
			reject(new Error(detail));
		});
	});
}

async function refreshPython(): Promise<void> {
	python = await pythonStatus();
	if (python.pythonBin) {
		process.env.CAMOUFOX_PYTHON_BIN = python.pythonBin;
	}
}

function recheckPythonIfNeeded(): void {
	if (running || python.ok || pythonSetupRunning || pythonCheck) return;
	pythonCheck = refreshPython()
		.then(async () => {
			if (win && !win.isDestroyed()) await pushState();
		})
		.catch((error) => {
			console.error("[watch] python recheck failed:", error);
		})
		.finally(() => {
			pythonCheck = null;
		});
}

async function syncPending(campaignId?: string): Promise<void> {
	const pending = pendingCaptures().filter((capture) =>
		campaignId ? capture.campaign_id === campaignId : true,
	);
	const byKey = new Map<string, StoredCapture[]>();
	for (const capture of pending) {
		if (!capture.campaign_id) {
			capture.sync_status = "failed";
			capture.sync_error = "missing campaign";
			writeCapture(capture);
			continue;
		}
		const key = `${capture.campaign_id}:${capture.run_id}`;
		const list = byKey.get(key) ?? [];
		list.push(capture);
		byKey.set(key, list);
	}
	let uploaded = 0;
	let failed = 0;
	const errors: string[] = [];
	for (const [, captures] of byKey) {
		const campaign = captures[0]?.campaign_id;
		const device = campaign ? deviceByCampaign(campaign) : null;
		const chunk = captures.slice(0, 50);
		if (!device) {
			for (const row of chunk) {
				row.sync_status = "failed";
				row.sync_error = "campaign not paired";
				writeCapture(row);
				failed += 1;
			}
			errors.push("campaign not paired");
			continue;
		}
		try {
			const results = await uploadCaptures(device, chunk[0]?.run_id || "", chunk);
			for (const result of results) {
				const match = chunk.find(
					(row) => row.client_capture_id === result.client_capture_id,
				);
				if (!match) continue;
				if (result.status === "created" || result.status === "exists") {
					match.sync_status = "synced";
					match.capture_id = result.capture_id;
					uploaded += 1;
				} else {
					match.sync_status = "failed";
					match.sync_error = result.status;
					failed += 1;
					errors.push(result.status);
				}
				writeCapture(match);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			for (const row of chunk) {
				row.sync_status = "failed";
				row.sync_error = message.slice(0, 500);
				writeCapture(row);
				failed += 1;
			}
			errors.push(message);
		}
	}
	lastSyncAt = new Date().toISOString();
	lastSyncUploaded = pending.length === 0 ? 0 : uploaded;
	lastSyncFailed = pending.length === 0 ? 0 : failed;
	lastError = errors.length ? [...new Set(errors)].join(" · ") : null;
}

async function refreshActiveBank(): Promise<void> {
	const device = readDevice();
	if (!device) {
		queries = [];
		return;
	}
	await ensureCampaignToken(device);
	queries = await fetchQueryBank(device);
}

const createWindow = () => {
	const preloadPath = join(here, "preload.cjs");
	console.log("[watch] preload path", preloadPath, "exists", existsSync(preloadPath));
	win = new BrowserWindow({
		width: 980,
		height: 760,
		title: "Oppvera Watch",
		webPreferences: {
			preload: preloadPath,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
		},
	});
	win.webContents.on("preload-error", (_event, path, error) => {
		console.error("[watch] preload-error", path, error);
	});
	win.webContents.on("console-message", (_event, _level, message) => {
		console.log("[watch renderer]", message);
	});
	win.webContents.on("did-fail-load", (_event, code, desc, url) => {
		console.error("[watch] did-fail-load", code, desc, url);
	});
	if (shouldOpenWatchDevTools(app.isPackaged)) {
		win.webContents.openDevTools({ mode: "bottom" });
	}
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (
			url.startsWith("https://github.com/oppvera/oppvera-watch") ||
			url.startsWith("https://www.python.org/")
		) {
			void shell.openExternal(url);
		}
		return { action: "deny" };
	});
	win.on("focus", () => {
		publishLabelRefresh();
		recheckPythonIfNeeded();
		if (running) return;
		void refreshActiveBank()
			.then(() => pushState())
			.catch(async (error) => {
				lastError = error instanceof Error ? error.message : String(error);
				console.error("[watch] query bank refresh failed:", error);
				await pushState();
			});
	});
	void win.loadFile(join(here, "renderer", "index.html"));
};

app.setName("Oppvera Watch");

app.whenReady().then(async () => {
	app.setAboutPanelOptions({
		applicationName: WATCH_VERSION.productName,
		applicationVersion: WATCH_VERSION.version,
		version: WATCH_VERSION.version,
	});
	const iconPath = join(here, "..", "build", "icon.png");
	if (existsSync(iconPath)) {
		const icon = nativeImage.createFromPath(iconPath);
		if (!icon.isEmpty()) {
			app.dock?.setIcon(icon);
		}
	}
	applyWatchDebugEnv();
	supportEnv();
	await refreshPython();
	const device = readDevice();
	if (device) {
		try {
			await refreshActiveBank();
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
	}
	hydrateRunItemsFromPrefs();
	createWindow();
	publishLabelRefresh();
	startScheduleTimer();
});

ipcMain.handle("watch:getState", () => snapshot());

ipcMain.handle(
	"watch:pair",
	async (_event, payload: { apiBase: string; code: string; label: string }) => {
		console.log("[watch] pair IPC", payload?.apiBase, "code length", payload?.code?.length ?? 0);
		try {
			const device = await pairDevice(payload);
			saveDevice(device);
			try {
				await refreshActiveBank();
				lastError = null;
			} catch (error) {
				queries = [];
				lastError =
					error instanceof Error
						? `Paired, but query bank failed: ${error.message}`
						: String(error);
			}
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
			console.error("[watch] pair failed:", lastError);
		}
		return pushState();
	},
);

ipcMain.handle(
	"watch:unpair",
	async (_event, payload?: { campaignId?: string; all?: boolean }) => {
		if (!payload?.campaignId || payload.all) {
			clearDevice();
		} else {
			removeDevice(payload.campaignId);
		}
		try {
			await refreshActiveBank();
			lastError = null;
		} catch (error) {
			queries = [];
			lastError = error instanceof Error ? error.message : String(error);
		}
		return pushState();
	},
);

ipcMain.handle("watch:setActiveCampaign", async (_event, campaignId: string) => {
	setActiveCampaign(campaignId);
	try {
		await refreshActiveBank();
		lastError = null;
	} catch (error) {
		queries = [];
		lastError = error instanceof Error ? error.message : String(error);
	}
	hydrateRunItemsFromPrefs();
	return pushState();
});

ipcMain.handle("watch:setMaxGroupSize", async (_event, value: number) => {
	setMaxGroupSize(value);
	return pushState();
});

ipcMain.handle("watch:saveRunSchedule", async (_event, payload: RunScheduleInput) => {
	saveRunSchedule(payload);
	return pushState();
});

ipcMain.handle("watch:removeRunSchedule", async (_event, id: string) => {
	removeRunSchedule(id);
	return pushState();
});

ipcMain.handle("watch:refreshLabels", async () => {
	await refreshPairedLabels();
	return pushState();
});

ipcMain.handle("watch:refreshBank", async () => {
	const device = readDevice();
	if (!device) throw new Error("Pair first.");
	try {
		await refreshActiveBank();
		lastError = null;
	} catch (error) {
		lastError = error instanceof Error ? error.message : String(error);
	}
	return pushState();
});

ipcMain.handle("watch:campaignBanks", async (_event, campaignIds: string[]) => {
	const wanted = new Set(
		(Array.isArray(campaignIds) ? campaignIds : []).filter(
			(id): id is string => typeof id === "string" && id.trim().length > 0,
		),
	);
	const banks: Array<{
		campaign_id: string;
		campaign_name: string;
		queries: QueryBankItem[];
		error?: string;
	}> = [];
	for (const device of listDevices()) {
		if (!wanted.has(device.campaign_id)) continue;
		try {
			banks.push({
				campaign_id: device.campaign_id,
				campaign_name: device.campaign_name,
				queries: await fetchQueryBank(device),
			});
		} catch (error) {
			banks.push({
				campaign_id: device.campaign_id,
				campaign_name: device.campaign_name,
				queries: [],
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return banks.sort(
		(a, b) =>
			(campaignIds || []).indexOf(a.campaign_id) -
			(campaignIds || []).indexOf(b.campaign_id),
	);
});

ipcMain.handle("watch:connectProvider", async (_event, provider: AuthProvider) => {
	if (!AUTH_PROVIDER_LIST.includes(provider)) {
		throw new Error("Unknown provider");
	}
	await refreshPython();
	if (!python.ok) {
		throw new Error(python.message);
	}
	const dirs = supportEnv();
	connectingProviders.add(provider);
	await pushState();
	try {
		await waitForChild(
			spawnNode(childScript("auth-child.js"), [
				provider,
				dirs.authRoot,
				python.ok ? process.env.CAMOUFOX_PYTHON_BIN || "" : "",
			]),
			`auth:${provider}`,
		);
		lastError = null;
	} catch (error) {
		lastError = error instanceof Error ? error.message : String(error);
		throw error;
	} finally {
		connectingProviders.delete(provider);
	}
	return pushState();
});

ipcMain.handle("watch:resetProvider", async (_event, provider: AuthProvider) => {
	supportEnv();
	await resetProviderAuthData(provider);
	return pushState();
});

ipcMain.handle(
	"watch:setProviderAccountLabel",
	async (_event, provider: AuthProvider, accountLabel: string) => {
		if (!AUTH_PROVIDER_LIST.includes(provider)) {
			throw new Error("Unknown provider");
		}
		supportEnv();
		await setProviderAccountLabel(provider, String(accountLabel || ""));
		return pushState();
	},
);

ipcMain.handle("watch:setupPython", async (event) => {
	pythonSetupRunning = true;
	try {
		python = await setupCamoufoxEnv((progress) => {
			if (!event.sender.isDestroyed()) {
				event.sender.send("watch:pythonProgress", progress);
			}
		});
		if (python.pythonBin) process.env.CAMOUFOX_PYTHON_BIN = python.pythonBin;
		if (python.ok) lastError = null;
		return pushState();
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		lastError = detail;
		try {
			python = await pythonStatus();
			if (python.pythonBin) {
				process.env.CAMOUFOX_PYTHON_BIN = python.pythonBin;
			}
		} catch (statusError) {
			console.error("[watch] python status after setup failed:", statusError);
		}
		await pushState();
		throw new Error(detail);
	} finally {
		pythonSetupRunning = false;
	}
});

ipcMain.handle("watch:syncNow", async () => {
	try {
		await syncPending();
	} catch (error) {
		lastError = error instanceof Error ? error.message : String(error);
	}
	return pushState();
});

ipcMain.handle("watch:deleteCapture", async (_event, clientCaptureId: string) => {
	deleteCapture(String(clientCaptureId || ""));
	lastError = null;
	return pushState();
});

function selectedProviders(
	payload: { providers: Provider[] } | Provider[],
): Provider[] {
	const providers = Array.isArray(payload) ? payload : payload.providers;
	const selected = providers.filter((id) => PROVIDER_LIST.includes(id));
	if (selected.length === 0) {
		throw new Error("Select at least one provider.");
	}
	const connected = (id: Provider) =>
		existsSync(getAuthSessionFile(AUTH_FOR[id]));
	const missing = selected.filter((id) => !connected(id));
	if (missing.length > 0) {
		throw new Error(
			`Connect ${missing.join(", ")} on the Providers tab before running.`,
		);
	}
	return selected;
}

async function captureCampaign(input: {
	device: DeviceRecord;
	bank: QueryBankItem[];
	providers: Provider[];
	replaceItems: boolean;
	slots?: RunSlot[];
	retryFailed?: boolean;
}): Promise<void> {
	const runId = randomUUID();
	const fullBank = input.bank;
	let activeItems: RunItem[];
	if (input.slots && input.slots.length > 0) {
		if (input.retryFailed) {
			resetFailedSlotsInManifest(
				runItems,
				input.slots,
				input.device.campaign_id,
			);
			activeItems = runItems.filter(
				(row) =>
					row.campaign_id === input.device.campaign_id &&
					input.slots!.some(
						(slot) =>
							slot.query_item_id === row.query_item_id &&
							slot.provider === row.provider &&
							slot.session === row.session,
					),
			);
		} else {
			activeItems = buildItemsForSlots(input.device, fullBank, input.slots);
			runItems = input.replaceItems ? activeItems : [...runItems, ...activeItems];
		}
	} else {
		activeItems = buildItemsForProviders(
			input.device,
			input.bank,
			input.providers,
		);
		runItems = input.replaceItems ? activeItems : [...runItems, ...activeItems];
	}
	await pushState();
	const dirs = supportEnv();
	const jobs = [
		...new Map(
			activeItems.map((item) => [
				`${item.provider}:${item.session}`,
				{ provider: item.provider, session: item.session },
			]),
		).values(),
	];
	for (const job of jobs) {
		if (runCancelled) break;
		const jobQueries = jobQueriesForProviderSession(
			activeItems,
			job.provider,
			job.session,
			fullBank,
		);
		if (jobQueries.length === 0) continue;
		const jobPath = join(
			dirs.root,
			`job-${input.device.campaign_id}-${job.provider}-${job.session}.json`,
		);
		writeFileSync(
			jobPath,
			JSON.stringify({
				run_id: runId,
				provider: job.provider,
				session: job.session,
				campaign_id: input.device.campaign_id,
				campaign_name: input.device.campaign_name,
				queries: jobQueries,
				authRoot: dirs.authRoot,
				pythonBin: process.env.CAMOUFOX_PYTHON_BIN || null,
			}),
		);
		await new Promise<void>((resolve, reject) => {
			const child = spawnNode(childScript("capture.js"), [jobPath]);
			activeChild = child;
			let stdoutBuffer = "";
			let stderr = "";
			const forwardLog = (level: string, message: string) => {
				const line = message.trimEnd();
				if (!line) return;
				if (level === "error") {
					console.error("[watch capture]", line);
				} else {
					console.log("[watch capture]", line);
				}
				sendCaptureLog(win?.webContents, level, line);
			};
			child.stdout?.on("data", (chunk) => {
				stdoutBuffer += String(chunk);
				let newlineAt = stdoutBuffer.indexOf("\n");
				while (newlineAt !== -1) {
					const line = stdoutBuffer.slice(0, newlineAt);
					stdoutBuffer = stdoutBuffer.slice(newlineAt + 1);
					handleCaptureStdoutLine(line, {
						onProgress: (event) => {
							const campaignId = event.campaign_id || input.device.campaign_id;
							const item = runItems.find(
								(row) =>
									row.campaign_id === campaignId &&
									row.query_item_id === event.query_item_id &&
									row.provider === event.provider &&
									row.session === (event.session || job.session),
							);
							if (item && event.status) {
								item.status = event.status;
								item.error = event.error;
								if (event.status === "failed" && event.error) {
									lastError = event.error;
								}
							}
							void pushState();
						},
						onLog: forwardLog,
						onUnparsed: (unparsed) => {
							console.log("[watch capture]", unparsed);
							sendCaptureLog(win?.webContents, "log", unparsed);
						},
					});
					newlineAt = stdoutBuffer.indexOf("\n");
				}
			});
			child.stderr?.on("data", (chunk) => {
				stderr += String(chunk);
			});
			child.on("error", (error) => {
				if (activeChild === child) activeChild = null;
				reject(new Error(`Could not start capture: ${error.message}`));
			});
			child.on("exit", (code) => {
				if (activeChild === child) activeChild = null;
				if (runCancelled || code === 0) {
					resolve();
					return;
				}
				const tail = (stderr.trim() || stdoutBuffer.trim()) || "";
				const detail = tail || `Capture exited ${code}`;
				lastError = detail;
				reject(new Error(detail));
			});
		});
	}
	if (runCancelled) {
		for (const item of runItems) {
			if (item.status === "pending" || item.status === "running") {
				item.status = "failed";
				item.error = "Stopped";
			}
		}
		lastError = "Run stopped.";
		persistActiveRunManifest();
		return;
	}
	persistActiveRunManifest();
	try {
		await syncPending(input.device.campaign_id);
	} catch (error) {
		lastError = error instanceof Error ? error.message : String(error);
	}
}

ipcMain.handle(
	"watch:startRun",
	async (
		_event,
		payload:
			| { providers: Provider[]; queryItemIds?: string[] }
			| Provider[],
	) => {
	const device = readDevice();
	if (!device) throw new Error("Pair first.");
	try {
		await ensureCampaignToken(device);
	} catch (error) {
		lastError = error instanceof Error ? error.message : String(error);
		await pushState();
		throw error;
	}
	if (queries.length === 0) {
		throw new Error("The campaign query bank is empty. Add questions in Oppvera.");
	}
	const body = Array.isArray(payload) ? { providers: payload } : payload;
	const selected = selectedProviders(body);
	const bank = filterBankByQueryIds(queries, body.queryItemIds);
	const slots: RunSlot[] = selected.flatMap((provider) =>
		bank.map((query) => ({
			query_item_id: query.query_item_id,
			provider,
			session: "signed-in" as const,
		})),
	);
	setLastRunProviders(selected);
	await refreshPython();
	if (!python.ok) throw new Error(python.message);
	running = true;
	runCancelled = false;
	lastError = null;
	try {
		await captureCampaign({
			device,
			bank: queries,
			providers: selected,
			replaceItems: true,
			slots,
		});
	} finally {
		activeChild = null;
		running = false;
		runCancelled = false;
		await pushState();
	}
	return snapshot();
});

ipcMain.handle(
	"watch:retryFailedRun",
	async (_event, payload: { providers: Provider[] } | Provider[]) => {
		const device = readDevice();
		if (!device) throw new Error("Pair first.");
		try {
			await ensureCampaignToken(device);
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
			await pushState();
			throw error;
		}
		if (queries.length === 0) {
			throw new Error("The campaign query bank is empty. Add questions in Oppvera.");
		}
		const selected = selectedProviders(payload);
		const failed = failedSlotsFromManifest(runItems, device.campaign_id).filter(
			(slot) => selected.includes(slot.provider),
		);
		if (failed.length === 0) {
			throw new Error("No failed captures to retry for the selected providers.");
		}
		setLastRunProviders(selected);
		await refreshPython();
		if (!python.ok) throw new Error(python.message);
		running = true;
		runCancelled = false;
		lastError = null;
		try {
			await captureCampaign({
				device,
				bank: queries,
				providers: selected,
				replaceItems: false,
				slots: failed,
				retryFailed: true,
			});
		} finally {
			activeChild = null;
			running = false;
			runCancelled = false;
			await pushState();
		}
		return snapshot();
	},
);

ipcMain.handle(
	"watch:startGroupRun",
	async (
		_event,
		payload: { providers?: Provider[]; campaignIds: string[] },
	) => {
		if (running) throw new Error("A run is already in progress.");
		const ids = [...new Set(payload.campaignIds || [])].filter(Boolean);
		assertGroupSize(ids.length);
		const selected =
			payload.providers && payload.providers.length > 0
				? selectedProviders(payload.providers)
				: automaticProviders();
		await refreshPython();
		if (!python.ok) throw new Error(python.message);
		running = true;
		runCancelled = false;
		lastError = null;
		runItems = [];
		try {
			await captureCampaignIds(ids, selected);
			setLastRunProviders(selected);
		} finally {
			activeChild = null;
			running = false;
			runCancelled = false;
			await pushState();
		}
		return snapshot();
	},
);

ipcMain.handle("watch:stopRun", async () => {
	if (!running) return snapshot();
	runCancelled = true;
	killProcessTree(activeChild);
	return pushState();
});
