import { NotFoundError } from "@oneglanse/errors";
import type { Provider } from "@oneglanse/types";
import { PROVIDER_EDITOR_SELECTORS } from "@oneglanse/utils";
import type { Locator, Page } from "playwright";

export type EditorCandidate = {
	locator: Locator;
	selector: string;
};

export async function findActiveEditorCandidateFromSelectors(
	page: Page,
	selectors: string[],
): Promise<EditorCandidate> {
	for (const selector of selectors) {
		const nodes = page.locator(selector);

		const count = await nodes.count();
		for (let i = 0; i < count; i++) {
			const el = nodes.nth(i);

			try {
				const visible = await el.isVisible().catch(() => false);
				if (!visible) {
					continue;
				}

				const box = await el.boundingBox().catch(() => null);
				if (!box || box.width < 8 || box.height < 8) {
					continue;
				}

				await el.scrollIntoViewIfNeeded().catch(() => {});
				await el.focus().catch(() => {});

				const state = await el.getEditableState().catch(() => null);
				if (
					!(
						state?.connected &&
						state.visible &&
						state.editable &&
						state.enabled
					)
				) {
					continue;
				}

				return { locator: el, selector };
			} catch (_error) {}
		}
	}

	throw new NotFoundError("active prompt editor");
}

async function findActiveEditorFromSelectors(
	page: Page,
	selectors: string[],
): Promise<Locator> {
	const candidate = await findActiveEditorCandidateFromSelectors(
		page,
		selectors,
	);
	return candidate.locator;
}

async function findActiveEditor(
	page: Page,
	provider?: Provider,
): Promise<Locator> {
	const candidate = await findActiveEditorCandidate(page, provider);
	return candidate.locator;
}

const GEMINI_EDITOR_MARK = "data-watch-gemini-editor";

/** Gemini keeps the composer inside rich-textarea's shadow root, and the label changes. */
async function findGeminiComposer(page: Page): Promise<EditorCandidate | null> {
	const found = await page.evaluate((attr) => {
		const clear = (root: ParentNode) => {
			for (const node of root.querySelectorAll(`[${attr}]`)) {
				node.removeAttribute(attr);
			}
			for (const node of root.querySelectorAll("*")) {
				if (node instanceof HTMLElement && node.shadowRoot) clear(node.shadowRoot);
			}
		};
		clear(document);

		const candidates: HTMLElement[] = [];
		const consider = (el: Element) => {
			if (!(el instanceof HTMLElement)) return;
			const textInput =
				el.isContentEditable ||
				el instanceof HTMLTextAreaElement ||
				(el instanceof HTMLInputElement &&
					el.type !== "hidden" &&
					el.type !== "button" &&
					el.type !== "checkbox" &&
					el.type !== "radio");
			if (!textInput) return;
			const style = window.getComputedStyle(el);
			if (
				style.display === "none" ||
				style.visibility === "hidden" ||
				style.opacity === "0"
			) {
				return;
			}
			const rect = el.getBoundingClientRect();
			if (rect.width < 160 || rect.height < 16) return;
			candidates.push(el);
		};
		const walk = (root: ParentNode) => {
			for (const el of root.querySelectorAll(
				"textarea, input, [contenteditable], .ql-editor, [role='textbox']",
			)) {
				consider(el);
			}
			for (const el of root.querySelectorAll("*")) {
				if (el instanceof HTMLElement && el.shadowRoot) walk(el.shadowRoot);
			}
		};
		walk(document);

		const score = (el: HTMLElement) => {
			const label = [
				el.getAttribute("aria-label"),
				el.getAttribute("data-placeholder"),
				el.getAttribute("placeholder"),
			]
				.filter(Boolean)
				.join(" ")
				.toLowerCase();
			const rect = el.getBoundingClientRect();
			let value = rect.width * rect.height;
			if (label.includes("gemini") || label.includes("prompt")) value += 1_000_000;
			if (el.classList.contains("ql-editor")) value += 500_000;
			const root = el.getRootNode();
			if (
				root instanceof ShadowRoot &&
				root.host instanceof HTMLElement &&
				root.host.tagName.toLowerCase() === "rich-textarea"
			) {
				value += 250_000;
			}
			return value;
		};
		candidates.sort((a, b) => score(b) - score(a));
		const best = candidates[0];
		if (!best) return false;
		best.setAttribute(attr, "1");
		return true;
	}, GEMINI_EDITOR_MARK);
	if (!found) return null;
	try {
		return await findActiveEditorCandidateFromSelectors(page, [
			`[${GEMINI_EDITOR_MARK}="1"]`,
		]);
	} catch {
		return null;
	}
}

export async function findActiveEditorCandidate(
	page: Page,
	provider?: Provider,
): Promise<EditorCandidate> {
	const fallbackSelectors = [
		...new Set(Object.values(PROVIDER_EDITOR_SELECTORS).flat()),
	];
	const selectors = provider
		? PROVIDER_EDITOR_SELECTORS[provider] || fallbackSelectors
		: fallbackSelectors;

	try {
		return await findActiveEditorCandidateFromSelectors(page, selectors);
	} catch (error) {
		if (provider !== "gemini") throw error;
		const marked = await findGeminiComposer(page);
		if (marked) return marked;
		throw error;
	}
}
