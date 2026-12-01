import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
	CAMOUFOX_PIP_SPEC,
	formatPythonSetupError,
	formatStepFailure,
	pythonActivityLine,
	pythonReleaseSupported,
	pythonSetupBlockMessage,
	venvInterpreterPath,
} from "./python.ts";

describe("venvInterpreterPath", () => {
	it("uses Scripts/python.exe on Windows", () => {
		const root = join("Oppvera Watch", "python-venv");
		assert.equal(
			venvInterpreterPath(root, "win32"),
			join(root, "Scripts", "python.exe"),
		);
	});

	it("uses bin/python on macOS and Linux", () => {
		const root = join("Oppvera Watch", "python-venv");
		assert.equal(
			venvInterpreterPath(root, "darwin"),
			join(root, "bin", "python"),
		);
		assert.equal(
			venvInterpreterPath(root, "linux"),
			join(root, "bin", "python"),
		);
	});
});

describe("pythonReleaseSupported", () => {
	it("accepts 3.10 through 3.14", () => {
		assert.equal(pythonReleaseSupported(3, 9), false);
		assert.equal(pythonReleaseSupported(3, 10), true);
		assert.equal(pythonReleaseSupported(3, 12), true);
		assert.equal(pythonReleaseSupported(3, 14), true);
		assert.equal(pythonReleaseSupported(3, 15), false);
		assert.equal(pythonReleaseSupported(4, 0), false);
	});
});

describe("pythonSetupBlockMessage", () => {
	it("names a too-new interpreter", () => {
		assert.match(pythonSetupBlockMessage("3.15"), /Python 3\.15 is installed/);
		assert.match(pythonSetupBlockMessage("3.15"), /Python 3\.12/);
	});

	it("asks for Python 3.12 when nothing usable is installed", () => {
		assert.match(pythonSetupBlockMessage(null), /Install Python 3\.12/);
	});
});

describe("CAMOUFOX_PIP_SPEC", () => {
	it("pins an exact camoufox release", () => {
		assert.match(CAMOUFOX_PIP_SPEC, /^camoufox==\d+\.\d+\.\d+$/);
	});
});

describe("pythonActivityLine", () => {
	it("keeps pip and download lines", () => {
		assert.equal(
			pythonActivityLine("Collecting camoufox"),
			"Collecting camoufox",
		);
		assert.equal(
			pythonActivityLine(
				"Downloading camoufox-1.0.whl (20.1 MB)  5.2/20.1 MB eta 0:00:07",
			),
			"Downloading camoufox-1.0.whl (20.1 MB) 5.2/20.1 MB eta 0:00:07",
		);
	});

	it("drops progress bars that have no words", () => {
		assert.equal(pythonActivityLine("##########"), null);
		assert.equal(pythonActivityLine("   "), null);
	});
});

describe("formatStepFailure", () => {
	it("keeps Camoufox's error line and drops the progress bar", () => {
		const message = formatStepFailure(
			1,
			"\rDownloading 0.9/1.3 GB\rDownloading 0.9/1.3 GB\nError: Connection broken: IncompleteRead\n",
		);
		assert.match(message, /^Error: Connection broken: IncompleteRead/);
		assert.match(message, /exit 1$/);
		assert.equal(message.includes("Downloading"), false);
	});

	it("falls back to the exit code when the process prints nothing", () => {
		assert.equal(formatStepFailure(1, "\r###\r"), "exit 1");
	});
});

describe("formatPythonSetupError", () => {
	it("tells the user to relaunch when the Python environment cannot be created", () => {
		const message = formatPythonSetupError(
			"Creating the Python environment",
			"exit 1",
		);
		assert.match(message, /^Quit Oppvera Watch and open it again/);
		assert.match(message, /exit 1/);
	});

	it("leaves later setup failures unchanged", () => {
		assert.equal(
			formatPythonSetupError("Installing Camoufox", "exit 1"),
			"exit 1",
		);
	});
});
