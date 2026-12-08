import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { initTheme, SkillInvocationMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, ProcessTerminal, ScrollView, Spacer, Text, type TUI, TuiAltScreen, TuiMainScreen, VStack } from "@earendil-works/pi-tui";
import { createLivePromptTracker, mountTranscript, type TranscriptAdapter } from "../src/transcript.ts";

class MemoryTerminal extends ProcessTerminal {
	override get columns() { return 24; }
	override get rows() { return 8; }
	override start() {}
	override stop() {}
	override write() {}
	override hideCursor() {}
	override showCursor() {}
}

function makeLayout() {
	initTheme("dark");
	const chat = new Container();
	const document = new Container();
	const header = new Container();
	header.addChild(new Spacer(2));
	document.addChild(header);
	document.addChild(new Container());
	document.addChild(chat);
	const view = new ScrollView(document, { primary: true, follow: "end", scrollbar: "always" });
	const root = new VStack([
		{ component: view, basis: 0, grow: 1 },
		new Spacer(1),
	]);
	return { chat, document, root, view };
}

async function render(tui: TuiAltScreen, adapter: TranscriptAdapter, afterPaint?: () => void) {
	tui.renderNow();
	afterPaint?.();
	await Promise.resolve();
	const snapshot = adapter.snapshot();
	assert.ok(snapshot);
	return snapshot;
}

function openTranscript(t: TestContext, options = { reducedMotion: true }) {
	const { chat, document, root, view } = makeLayout();
	const tui = new TuiAltScreen(new MemoryTerminal());
	tui.addChild(document);
	tui.setLayoutRoot(root);
	const tracker = createLivePromptTracker(tui);
	const adapter = mountTranscript(tui, () => {}, () => {}, tracker, options);
	assert.ok(adapter);
	tui.start();
	t.after(() => {
		adapter.dispose();
		tui.stop({ preserveScreen: true });
	});
	return {
		adapter,
		chat,
		tracker,
		view,
		render: (afterPaint?: () => void) => render(tui, adapter, afterPaint),
	};
}

test("uses rendered offsets and records a split skill invocation only once", async (t) => {
	const { chat, render, tracker, view } = openTranscript(t);
	const restoredAt = "2025-01-15T10:30:00.000Z";
	const liveAt = "2025-01-15T10:35:00.000Z";
	const text = "abcdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuvwxyz";
	const first = new UserMessageComponent(text, undefined, 1, [], "saved", restoredAt);
	const block = {
		name: "lookup",
		location: "/skills/lookup/SKILL.md",
		content: "Instructions not entered by the user.",
		userMessage: text,
	};
	const skill = new SkillInvocationMessageComponent(block);
	const args = new UserMessageComponent(text);
	chat.addChild(first);
	tracker.begin(`<skill name="${block.name}" location="${block.location}">\n${block.content}\n</skill>\n\n${text}`, liveAt);
	chat.addChild(new Spacer(1));
	chat.addChild(skill);
	chat.addChild(new Spacer(1));
	chat.addChild(args);
	chat.addChild(new Spacer(1));
	chat.addChild(new Text("Status", 0, 0));
	tracker.end();
	chat.addChild(new Spacer(1));
	chat.addChild(new UserMessageComponent(text));

	view.scrollTo(0, { disableFollow: true });
	const { prompts } = await render();
	const skillRow = 2 + first.render(23).length + 1;
	assert.deepEqual(prompts, [
		{ row: 2, text, id: "saved", timestamp: restoredAt },
		{ row: skillRow, text: `/skill:lookup ${text}`, timestamp: liveAt },
		{ row: skillRow + skill.render(23).length + args.render(23).length + 4, text },
	]);
});

test("binds only the new native prompt between matching boundaries", async (t) => {
	const { chat, render, tracker, view } = openTranscript(t);
	const text = "Same prompt";
	const liveAt = "2025-01-15T10:35:00.000Z";
	chat.addChild(new UserMessageComponent(text));
	tracker.begin(text, "2025-01-15T10:31:00.000Z");
	chat.addChild(new Spacer(1));
	chat.addChild(new UserMessageComponent("Unrelated prompt"));
	tracker.end();
	tracker.begin(text, liveAt);
	chat.addChild(new Spacer(1));
	chat.addChild(new UserMessageComponent(text));
	chat.addChild(new Text("Status", 0, 0));
	view.scrollTo(0, { disableFollow: true });
	assert.equal((await render()).prompts.at(-1)?.timestamp, undefined);
	tracker.end();
	const { prompts } = await render();
	assert.deepEqual(prompts.map(({ text, timestamp }) => [text, timestamp]), [
		[text, undefined],
		["Unrelated prompt", undefined],
		[text, liveAt],
	]);
});

test("keeps live timestamps across regular mode and a fresh fullscreen mount", async (t) => {
	const { chat, document, root, view } = makeLayout();
	const terminal = new MemoryTerminal();
	const regular = new TuiMainScreen(terminal);
	const first = new TuiAltScreen(terminal);
	const next = new TuiAltScreen(terminal);
	let renderer: TUI = first;
	const facade = new Proxy({} as TUI, {
		get(_target, key) {
			const value: unknown = Reflect.get(renderer, key);
			return typeof value === "function" ? value.bind(renderer) : value;
		},
		has(_target, key) {
			return key in renderer;
		},
	});
	const tracker = createLivePromptTracker(facade);
	const firstAt = "2025-01-15T10:35:00.000Z";
	const regularAt = "2025-01-15T10:36:00.000Z";

	first.addChild(document);
	first.setLayoutRoot(root);
	const oldAdapter = mountTranscript(facade, () => {}, () => {}, tracker, { reducedMotion: false });
	assert.ok(oldAdapter);
	tracker.begin("Fullscreen prompt", firstAt);
	chat.addChild(new UserMessageComponent("Fullscreen prompt"));
	tracker.end();
	oldAdapter.dispose();
	first.clear();
	first.setLayoutRoot(undefined);

	renderer = regular;
	regular.addChild(document);
	tracker.begin("Regular prompt", regularAt);
	chat.addChild(new UserMessageComponent("Regular prompt"));
	tracker.end();
	regular.clear();

	renderer = next;
	next.addChild(document);
	next.setLayoutRoot(root);
	const adapter = mountTranscript(facade, () => {}, () => {}, tracker, { reducedMotion: false });
	assert.ok(adapter);
	next.start();
	t.after(() => {
		adapter.dispose();
		next.stop({ preserveScreen: true });
	});
	view.scrollTo(0, { disableFollow: true });
	const { prompts } = await render(next, adapter);
	assert.deepEqual(prompts.map(({ text, timestamp }) => [text, timestamp]), [
		["Fullscreen prompt", firstAt],
		["Regular prompt", regularAt],
	]);
});

test("rejects an unsupported fullscreen document without changing the root", (t) => {
	const { document } = makeLayout();
	const tui = new TuiAltScreen(new MemoryTerminal());
	const setLayoutRoot = t.mock.method(tui, "setLayoutRoot");
	const incomplete = new Container();
	const tracker = createLivePromptTracker(tui);
	for (const [mounted, content] of [
		[document, new Spacer(1)],
		[incomplete, incomplete],
		[document, makeLayout().document],
	] as const) {
		tui.clear();
		tui.addChild(mounted);
		const root = new VStack([new ScrollView(content, { primary: true })]);
		tui.setLayoutRoot(root);
		setLayoutRoot.mock.resetCalls();
		assert.equal(mountTranscript(tui, () => {}, () => {}, tracker, { reducedMotion: false }), undefined);
		assert.equal(setLayoutRoot.mock.callCount(), 0);
	}
});

test("does not access the prompt index at the live tail and rebuilds it on leaving", async (t) => {
	const { chat, render, view } = openTranscript(t);
	let cache: unknown;
	let cacheReads = 0;
	Object.defineProperty(chat, "childLines", {
		get() {
			cacheReads++;
			return cache;
		},
		set(value: unknown) { cache = value; },
	});
	const frame = () => render(() => { cacheReads = 0; });
	chat.addChild(new UserMessageComponent("First"));
	chat.addChild(new Spacer(16));
	const tail = await frame();
	assert.equal(tail.following, true);
	assert.deepEqual(tail.prompts, []);
	assert.equal(cacheReads, 0);

	view.scrollTo(0, { disableFollow: true });
	assert.deepEqual((await frame()).prompts.map(({ text }) => text), ["First"]);
	assert.ok(cacheReads > 0);

	view.scrollToEnd();
	assert.equal((await frame()).prompts, tail.prompts);
	assert.equal(cacheReads, 0);
	chat.addChild(new UserMessageComponent("Second"));
	assert.equal((await frame()).prompts, tail.prompts);
	assert.equal(cacheReads, 0);

	view.scrollTo(0, { disableFollow: true });
	assert.deepEqual((await frame()).prompts.map(({ text }) => text), ["First", "Second"]);
	assert.ok(cacheReads > 0);
});

test("ignores stale selections replaced by equal rendered text and resolves surviving IDs after layout", async (t) => {
	const { adapter, chat, render, view } = openTranscript(t);
	function populate(id: string, before: number, after: number) {
		chat.clear();
		chat.addChild(new Spacer(before));
		chat.addChild(new UserMessageComponent("Same prompt text", undefined, 1, [], id));
		chat.addChild(new Spacer(after));
	}

	populate("removed", 20, 10);
	view.scrollTo(0, { disableFollow: true });
	const removed = (await render()).prompts[0]!;
	view.scrollToEnd();
	populate("retained", 20, 10);
	adapter.jump(removed);
	await render();
	assert.equal((await render()).following, true);
	assert.equal((await render()).selectedPrompt, undefined);
	view.scrollTo(0, { disableFollow: true });
	const rebuilt = await render();
	assert.equal(rebuilt.prompts[0]?.id, "retained");
	view.scrollToEnd();
	assert.equal((await render()).following, true);

	populate("retained", 8, 20);
	adapter.jump(rebuilt.prompts[0]!);
	await render();
	const jumped = await render();
	assert.equal(jumped.top, 10);
	assert.equal(jumped.following, false);
	assert.equal(jumped.selectedPrompt, jumped.prompts[0]);
	assert.equal((await render()).selectedPrompt, jumped.selectedPrompt);

	populate("retained", 20, 0);
	adapter.jump(jumped.prompts[0]!);
	await render();
	const clamped = await render();
	assert.ok(clamped.top < clamped.prompts[0]!.row);
	assert.equal(clamped.following, false);
	assert.equal(clamped.selectedPrompt, clamped.prompts[0]);
	view.scrollTo(clamped.top - 1, { disableFollow: true });
	assert.equal((await render()).selectedPrompt, undefined);
});

test("animates the transcript through intermediate rows and lets manual scrolling take over", async (t) => {
	let now = 0;
	t.mock.method(performance, "now", () => now);
	const { adapter, chat, render, view } = openTranscript(t, { reducedMotion: false });
	chat.addChild(new UserMessageComponent("Start", undefined, 1, [], "start"));
	chat.addChild(new Spacer(80));
	chat.addChild(new UserMessageComponent("Destination", undefined, 1, [], "destination"));
	chat.addChild(new Spacer(20));
	view.scrollTo(0, { disableFollow: true });
	const { prompts: [start, destination] } = await render();
	assert.ok(start && destination);

	adapter.jump(destination);
	assert.equal((await render()).top, 0);
	now = 90;
	await render();
	const midway = await render();
	assert.ok(midway.top > 0 && midway.top < destination.row);
	assert.equal(midway.jump?.progress, 0.5);
	now = 200;
	await render();
	const settled = await render();
	assert.equal(settled.top, destination.row);
	assert.equal(settled.selectedPrompt?.id, destination.id);
	assert.equal(settled.jump, undefined);

	adapter.jump(start);
	await render();
	now += 90;
	await render();
	view.scrollBy(-3);
	const manualTop = view.scrollTop;
	const interrupted = await render();
	assert.equal(interrupted.jump, undefined);
	assert.equal(interrupted.selectedPrompt, undefined);
	now += 200;
	assert.equal((await render()).top, manualTop);
});
