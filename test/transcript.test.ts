import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { initTheme, SkillInvocationMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, ProcessTerminal, ScrollView, Spacer, TuiAltScreen, VStack } from "@earendil-works/pi-tui";
import { mountTranscript } from "../src/transcript.ts";

class MemoryTerminal extends ProcessTerminal {
	override get columns() { return 24; }
	override get rows() { return 8; }
	override start() {}
	override stop() {}
	override write() {}
	override hideCursor() {}
	override showCursor() {}
}

function openTranscript(t: TestContext) {
	initTheme("dark");
	const chat = new Container();
	const document = new Container();
	document.addChild(new Spacer(2));
	document.addChild(chat);
	const view = new ScrollView(document, { primary: true, follow: "end", scrollbar: "always" });
	const tui = new TuiAltScreen(new MemoryTerminal());
	tui.setLayoutRoot(new VStack([
		{ component: view, basis: 0, grow: 1 },
		new Spacer(1),
	]));
	const adapter = mountTranscript(tui, () => {}, () => {});
	assert.ok(adapter);
	tui.start();
	t.after(() => {
		adapter.dispose();
		tui.stop({ preserveScreen: true });
	});
	return {
		adapter,
		chat,
		async render() {
			tui.renderNow();
			await Promise.resolve();
			const snapshot = adapter.snapshot();
			assert.ok(snapshot);
			return snapshot;
		},
	};
}

test("uses rendered offsets and records a split skill invocation only once", async (t) => {
	const { adapter, chat, render } = openTranscript(t);
	const restoredAt = "2025-01-15T10:30:00.000Z";
	const liveAt = "2025-01-15T10:35:00.000Z";
	const text = "abcdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuvwxyz";
	const first = new UserMessageComponent(text, undefined, 1, [], "saved", restoredAt);
	const skill = new SkillInvocationMessageComponent({
		name: "lookup",
		location: "/skills/lookup/SKILL.md",
		content: "Instructions not entered by the user.",
		userMessage: text,
	});
	const args = new UserMessageComponent(text);
	chat.addChild(first);
	chat.addChild(new Spacer(1));
	chat.addChild(skill);
	chat.addChild(new Spacer(1));
	chat.addChild(args);
	adapter.recordPrompt(liveAt);
	chat.addChild(new Spacer(1));
	chat.addChild(new UserMessageComponent(text));

	const { prompts } = await render();
	const skillRow = 2 + first.render(23).length + 1;
	assert.deepEqual(prompts, [
		{ row: 2, text, id: "saved", timestamp: restoredAt },
		{ row: skillRow, text: `/skill:lookup ${text}`, timestamp: liveAt },
		{ row: skillRow + skill.render(23).length + args.render(23).length + 2, text },
	]);
});

test("ignores stale selections replaced by equal rendered text and resolves surviving IDs after layout", async (t) => {
	const { adapter, chat, render } = openTranscript(t);
	function populate(id: string, before: number, after: number) {
		chat.clear();
		chat.addChild(new Spacer(before));
		chat.addChild(new UserMessageComponent("Same prompt text", undefined, 1, [], id));
		chat.addChild(new Spacer(after));
	}

	populate("removed", 20, 10);
	const removed = (await render()).prompts[0]!;
	populate("retained", 20, 10);
	adapter.jump(removed);
	const rebuilt = await render();
	assert.equal(rebuilt.prompts[0]?.id, "retained");
	assert.equal((await render()).following, true);

	populate("retained", 8, 20);
	adapter.jump(rebuilt.prompts[0]!);
	await render();
	const jumped = await render();
	assert.equal(jumped.top, 10);
	assert.equal(jumped.following, false);

	populate("retained", 20, 0);
	adapter.jump(jumped.prompts[0]!);
	await render();
	const clamped = await render();
	assert.ok(clamped.top < clamped.prompts[0]!.row);
	assert.equal(clamped.following, false);
});
