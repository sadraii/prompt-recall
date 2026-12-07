import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ProcessTerminal, Spacer, TuiAltScreen } from "@earendil-works/pi-tui";
import { createRailOverlays } from "../src/overlay.ts";
import type { PromptAnchor } from "../src/transcript.ts";

class MemoryTerminal extends ProcessTerminal {
  #onInput?: (data: string) => void;
  override get columns() { return 40; }
  override get rows() { return 12; }
  override start(onInput: (data: string) => void) { this.#onInput = onInput; }
  override stop() { this.#onInput = undefined; }
  override write() {}
  override hideCursor() {}
  override showCursor() {}

  mouse(button: "press" | "release") {
    this.#onInput?.(`\x1b[<0;21;3${button === "press" ? "M" : "m"}`);
  }
}

function fixture(t: TestContext) {
  const terminal = new MemoryTerminal();
  const tui = new TuiAltScreen(terminal);
  const initialRoot = new Spacer(1);
  let root = initialRoot;
  tui.setLayoutRoot(root);
  const jumps: PromptAnchor[] = [];
  const overlay = createRailOverlays(tui, () => root === initialRoot, () => {}, prompt => jumps.push(prompt));
  tui.start();
  t.after(() => {
    overlay.draw(undefined);
    tui.stop({ preserveScreen: true });
  });
  return {
    terminal, tui, overlay, jumps,
    prepare(prompt: PromptAnchor) {
      overlay.draw({ rect: { x: 20, y: 2, width: 16, height: 1 }, rows: [
        { x: 20, y: 2, width: 16, text: prompt.text, prompt },
      ] });
    },
    replaceRoot() {
      root = new Spacer(1);
      tui.setLayoutRoot(root);
    },
  };
}

const first = { row: 10, text: "Painted prompt", id: "first" };
const second = { row: 20, text: "Pending prompt", id: "second" };

test("a press before the next paint selects the painted prompt, even if the row repaints before release", t => {
  const { terminal, tui, jumps, prepare } = fixture(t);
  prepare(first);
  tui.renderNow();
  prepare(second);
  assert.match(tui.getScreenLines()[2]!, /Painted prompt/);
  terminal.mouse("press");
  tui.renderNow();
  assert.match(tui.getScreenLines()[2]!, /Pending prompt/);
  terminal.mouse("release");
  assert.deepEqual(jumps, [first]);
  terminal.mouse("press");
  terminal.mouse("release");
  assert.deepEqual(jumps, [first, second]);
});

test("removing the rail cancels a held press, even if the rail reopens before release", t => {
  const { terminal, tui, overlay, jumps, prepare } = fixture(t);
  prepare(first);
  tui.renderNow();
  terminal.mouse("press");
  overlay.draw(undefined);
  prepare(second);
  tui.renderNow();
  terminal.mouse("release");
  assert.deepEqual(jumps, []);
});

test("a competing layout hides the rail at paint time and rejects the old gesture", t => {
  const { terminal, tui, jumps, prepare, replaceRoot } = fixture(t);
  prepare(first);
  tui.renderNow();
  terminal.mouse("press");
  replaceRoot();
  // No draw call or idle callback runs before the renderer paints the new layout.
  tui.renderNow();
  assert.doesNotMatch(tui.getScreenLines()[2]!, /Painted prompt/);
  terminal.mouse("release");
  assert.deepEqual(jumps, []);
});
