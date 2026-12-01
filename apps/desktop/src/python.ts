import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ensureSupportDirs } from "./paths.js";

const execFileAsync = promisify(execFile);
const UNIX_PYTHON_NAMES = [
	"python3.12",
	"python3.13",
	"python3.14",
	"python3.11",
	"python3.10",
	"python3",
];
const FRAMEWORK_VERSIONS = ["3.12", "3.13", "3.14", "3.11", "3.10"];
const WINDOWS_PY_VERSIONS = ["3.14", "3.13", "3.12", "3.11", "3.10"];
const WINDOWS_FOLDER_VERSIONS = ["314", "313", "312", "311", "310"];
const WINDOWS_PYTHON_NAMES = [
	"python3.14",
	"python3.13",
	"python3.12",
	"python3.11",
	"python3.10",
	"python3",
	"python",
];

type PythonProbe = {
	bin: string;
	prefix: string[];
};

export type PythonStatus = {
	ok: boolean;
	pythonBin: string | null;
	message: string;
};

export type PythonSetupProgress = {
	step: number;
	total: number;
	label: string;
	detail?: string;
};

const SETUP_STEP_TOTAL = 4;
const RELAUNCH_SETUP_HINT =
	"Quit Oppvera Watch and open it again, then click Set up Camoufox Python.";

/** The first setup step uses the system Python. A new install is often invisible until relaunch. */
export function formatPythonSetupError(stepLabel: string, detail: string): string {
	const clean = detail.trim();
	if (stepLabel !== "Creating the Python environment") return clean;
	return clean ? `${RELAUNCH_SETUP_HINT}\n\n${clean}` : RELAUNCH_SETUP_HINT;
}

/** PyPI release we test against; pairs with a specific Firefox build via browser-pin.json. */
export const CAMOUFOX_PIP_SPEC = "camoufox==0.5.9";

/**
 * Newest CPython minor with prebuilt wheels for this Camoufox pin.
 * zstandard (required by fpgen) publishes wheels through 3.14 and not 3.15,
 * so a newer interpreter falls back to a source build and asks for Xcode.
 */
export const MIN_PYTHON_MINOR = 10;
export const MAX_PYTHON_MINOR = 14;

export function pythonReleaseSupported(major: number, minor: number): boolean {
	return major === 3 && minor >= MIN_PYTHON_MINOR && minor <= MAX_PYTHON_MINOR;
}

export function pythonSetupBlockMessage(tooNew: string | null): string {
	if (tooNew) {
		return `Python ${tooNew} is installed. Oppvera Watch uses Python 3.12, 3.13, or 3.14 from python.org. Install Python 3.12, then quit and reopen Oppvera Watch.`;
	}
	return "Install Python 3.12 from python.org, then relaunch Oppvera Watch. Docker is not required.";
}

const CAMOUFOX_BINARY_INSTALL_MESSAGE =
	"Camoufox could not install a prebuilt package for this Python. Install Python 3.12 from python.org, quit and reopen Oppvera Watch, then run Set up Camoufox Python again.";

function camoufoxInstallNeedsDifferentPython(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /only-binary|from source|build wheel|xcode-select|Failed to build|No matching distribution found/i.test(
		message,
	);
}

function absoluteCandidates(): string[] {
	const home = homedir();
	const paths: string[] = [];
	for (const version of FRAMEWORK_VERSIONS) {
		paths.push(
			`/Library/Frameworks/Python.framework/Versions/${version}/bin/python3`,
		);
	}
	for (const name of UNIX_PYTHON_NAMES) {
		paths.push(`/usr/local/bin/${name}`, `/opt/homebrew/bin/${name}`);
	}
	paths.push(join(home, ".local/bin/python3"));
	return paths;
}

function windowsCandidates(): PythonProbe[] {
	const local =
		process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
	const programFiles = process.env.ProgramFiles || "C:\\Program Files";
	const programFilesX86 =
		process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
	const probes: PythonProbe[] = [];
	for (const version of WINDOWS_PY_VERSIONS) {
		probes.push({ bin: "py", prefix: [`-${version}`] });
	}
	for (const version of WINDOWS_FOLDER_VERSIONS) {
		const folder = `Python${version}`;
		probes.push(
			{
				bin: join(local, "Programs", "Python", folder, "python.exe"),
				prefix: [],
			},
			{ bin: join(programFiles, folder, "python.exe"), prefix: [] },
			{ bin: join(programFilesX86, folder, "python.exe"), prefix: [] },
		);
	}
	for (const name of WINDOWS_PYTHON_NAMES) {
		probes.push({ bin: name, prefix: [] });
	}
	return probes;
}

type PythonProbeHit = {
	bin: string | null;
	tooNew: string | null;
};

function parseVersion(stdout: string): { major: number; minor: number } | null {
	const match = stdout.match(/(\d+)[,\s]+(\d+)/);
	if (!match?.[1] || !match[2]) return null;
	return { major: Number(match[1]), minor: Number(match[2]) };
}

async function probePython(probe: PythonProbe): Promise<PythonProbeHit> {
	try {
		const { stdout } = await execFileAsync(
			probe.bin,
			[
				...probe.prefix,
				"-c",
				"import sys; print(sys.version_info[:2]); print(sys.executable)",
			],
			{ timeout: 5_000, windowsHide: true },
		);
		const version = parseVersion(stdout);
		if (!version || !pythonReleaseSupported(version.major, version.minor)) {
			const tooNew =
				version && version.major === 3 && version.minor > MAX_PYTHON_MINOR
					? `${version.major}.${version.minor}`
					: null;
			return { bin: null, tooNew };
		}
		if (probe.prefix.length === 0) return { bin: probe.bin, tooNew: null };
		const executable = stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
		return {
			bin: executable && existsSync(executable) ? executable : null,
			tooNew: null,
		};
	} catch {
		return { bin: null, tooNew: null };
	}
}

async function canUse(candidate: string): Promise<boolean> {
	const hit = await probePython({ bin: candidate, prefix: [] });
	return hit.bin !== null;
}

async function scanSystemPython(): Promise<{
	bin: string | null;
	tooNew: string | null;
}> {
	const candidates =
		process.platform === "win32"
			? windowsCandidates()
			: [
					...absoluteCandidates().map((bin) => ({ bin, prefix: [] })),
					...UNIX_PYTHON_NAMES.map((bin) => ({ bin, prefix: [] })),
				];
	let tooNew: string | null = null;
	for (const candidate of candidates) {
		const hit = await probePython(candidate);
		if (hit.bin) return { bin: hit.bin, tooNew: null };
		if (!tooNew && hit.tooNew) tooNew = hit.tooNew;
	}
	return { bin: null, tooNew };
}

export async function findSystemPython(): Promise<string | null> {
	return (await scanSystemPython()).bin;
}

/** Venv interpreter: `Scripts/python.exe` on Windows, `bin/python` on macOS and Linux. */
export function venvInterpreterPath(
	pythonVenv: string,
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform === "win32") {
		return join(pythonVenv, "Scripts", "python.exe");
	}
	return join(pythonVenv, "bin", "python");
}

export function venvPython(): string {
	const { pythonVenv } = ensureSupportDirs();
	return venvInterpreterPath(pythonVenv);
}

/** Fetch the Firefox build stamped for this installed camoufox wheel (ignores shared cache channel). */
async function camoufoxPackageFetchSpecifier(
	pythonBin: string,
): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync(
			pythonBin,
			[
				"-c",
				`from camoufox.browser_pin import load_pin
pin = load_pin()
if pin is None:
    raise SystemExit(1)
print(f"{pin.repo_name.lower()}/{pin.spec}")`,
			],
			{ timeout: 15_000, windowsHide: true },
		);
		const spec = stdout.trim().split("\n").pop()?.trim() ?? "";
		return spec.includes("/") ? spec : null;
	} catch {
		return null;
	}
}

async function camoufoxBrowserReady(pythonBin: string): Promise<boolean> {
	try {
		const { stdout } = await execFileAsync(
			pythonBin,
			[
				"-c",
				"from camoufox.pkgman import camoufox_path; print(camoufox_path(download_if_missing=False))",
			],
			{ timeout: 20_000, windowsHide: true },
		);
		const path = stdout.trim().split("\n").pop()?.trim() ?? "";
		return path.length > 0 && existsSync(path);
	} catch {
		return false;
	}
}

export async function pythonStatus(): Promise<PythonStatus> {
	const venv = venvPython();
	if (
		existsSync(venv) &&
		(await canUse(venv)) &&
		(await camoufoxBrowserReady(venv))
	) {
		return {
			ok: true,
			pythonBin: venv,
			message: "Camoufox Python environment is ready.",
		};
	}
	const system = await scanSystemPython();
	if (!system.bin) {
		return {
			ok: false,
			pythonBin: null,
			message: pythonSetupBlockMessage(system.tooNew),
		};
	}
	return {
		ok: false,
		pythonBin: system.bin,
		message:
			"Python is installed. Use Set up Camoufox Python before connecting a provider.",
	};
}

/**
 * Camoufox prints download failures on stdout. Keep the error text, not the
 * progress bar that filled the pipe just before the process exited.
 */
export function formatStepFailure(
	code: number | null,
	output: string,
): string {
	const lines = output
		.replace(/\u001b\[[0-9;]*m/g, "")
		.replace(/\r/g, "\n")
		.split("\n")
		.map((line) => line.replace(/\s+/g, " ").trim())
		.filter((line) => line.length > 0 && /[A-Za-z]/.test(line));
	const failures = lines.filter((line) =>
		/error|fail|checksum|no space|denied|timed out|not found|exception|errno/i.test(
			line,
		),
	);
	const kept = (failures.length > 0 ? failures : lines.slice(-6)).slice(-8);
	const body = kept.join("\n").slice(-1500);
	const exit = `exit ${code ?? "unknown"}`;
	return body ? `${body}\n${exit}` : exit;
}

/** Keep a short readable line from pip or camoufox. Progress bars with no words are dropped. */
export function pythonActivityLine(line: string): string | null {
	const clean = line
		.replace(/\u001b\[[0-9;]*m/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!clean || !/[A-Za-z]/.test(clean)) return null;
	return clean.slice(0, 180);
}

function runStep(
	bin: string,
	args: string[],
	timeout: number,
	onLine?: (line: string) => void,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, { windowsHide: true });
		let output = "";
		let buffer = "";
		let settled = false;
		let timedOut = false;
		const finish = (error?: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (error) reject(error);
			else resolve();
		};
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill();
		}, timeout);
		const consume = (chunk: Buffer | string, _isErr: boolean) => {
			const text = String(chunk);
			output = (output + text).slice(-8000);
			buffer += text;
			const parts = buffer.split(/\r?\n|\r/);
			buffer = parts.pop() ?? "";
			for (const part of parts) onLine?.(part);
		};
		child.stdout?.on("data", (chunk) => consume(chunk, false));
		child.stderr?.on("data", (chunk) => consume(chunk, true));
		child.on("error", (error) => finish(error));
		child.on("close", (code) => {
			if (buffer.trim()) onLine?.(buffer);
			if (timedOut) {
				finish(
					new Error(`Timed out after ${Math.round(timeout / 1000)} seconds`),
				);
				return;
			}
			if (code === 0) {
				finish();
				return;
			}
			finish(new Error(formatStepFailure(code, output)));
		});
	});
}

export async function setupCamoufoxEnv(
	onProgress?: (progress: PythonSetupProgress) => void,
): Promise<PythonStatus> {
	onProgress?.({
		step: 0,
		total: SETUP_STEP_TOTAL,
		label: "Looking for Python",
	});
	const system = await findSystemPython();
	if (!system) {
		return pythonStatus();
	}
	const { pythonVenv } = ensureSupportDirs();
	let lastDetail = "";
	let lastDetailAt = 0;
	const report = (step: number, label: string, detail?: string) => {
		onProgress?.({
			step,
			total: SETUP_STEP_TOTAL,
			label,
			detail,
		});
	};
	const steps: Array<{
		label: string;
		timeout: number;
		bin: string;
		args: string[];
	}> = [
		{
			label: "Creating the Python environment",
			timeout: 60_000,
			bin: system,
			args: ["-m", "venv", "--clear", pythonVenv],
		},
		{
			label: "Updating pip",
			timeout: 120_000,
			bin: "",
			args: ["-m", "pip", "install", "--upgrade", "pip"],
		},
		{
			label: "Installing Camoufox",
			timeout: 180_000,
			bin: "",
			args: ["-m", "pip", "install", "--only-binary=:all:", CAMOUFOX_PIP_SPEC],
		},
		{
			label: "Downloading the Camoufox browser",
			timeout: 300_000,
			bin: "",
			args: ["-m", "camoufox", "fetch"],
		},
	];
	for (let index = 0; index < steps.length; index += 1) {
		const step = steps[index];
		if (!step) continue;
		const stepNumber = index + 1;
		const bin = step.bin || venvPython();
		let args = step.args;
		if (step.label === "Downloading the Camoufox browser") {
			const specifier = await camoufoxPackageFetchSpecifier(bin);
			args = specifier
				? ["-m", "camoufox", "fetch", specifier]
				: ["-m", "camoufox", "fetch"];
		}
		lastDetail = "";
		lastDetailAt = 0;
		report(stepNumber, step.label);
		try {
			await runStep(bin, args, step.timeout, (line) => {
				const detail = pythonActivityLine(line);
				if (!detail || detail === lastDetail) return;
				const failure =
					/error|fail|checksum|no space|denied|timed out|exception|errno/i.test(
						detail,
					);
				const now = Date.now();
				if (!failure && now - lastDetailAt < 300) return;
				lastDetail = detail;
				lastDetailAt = now;
				report(stepNumber, step.label, detail);
			});
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			if (
				step.label === "Installing Camoufox" &&
				camoufoxInstallNeedsDifferentPython(error)
			) {
				throw new Error(CAMOUFOX_BINARY_INSTALL_MESSAGE);
			}
			throw new Error(formatPythonSetupError(step.label, detail));
		}
	}
	return pythonStatus();
}
