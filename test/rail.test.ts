import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme, ThemeStyle } from "@earendil-works/pi-coding-agent";
import { rgbColor, stripTerminalSequences, styleText, visibleWidth } from "@earendil-works/pi-tui";
import { createRail, type RailFrame } from "../src/rail.ts";
import type { PromptAnchor, TranscriptSnapshot } from "../src/transcript.ts";

const colors = {
  accent: rgbColor(244, 196, 130),
  muted: rgbColor(165, 173, 182),
  dim: rgbColor(114, 120, 131),
  borderMuted: rgbColor(126, 106, 85),
  selectedBg: rgbColor(62, 50, 35),
  customMessageBg: rgbColor(39, 43, 51),
};
const theme = {
  colors,
  style(text: string, { fg, bg, ...attributes }: ThemeStyle): string {
    return styleText(text, {
      ...attributes,
      fg: typeof fg === "string" ? colors[fg as keyof typeof colors] : fg,
      bg: typeof bg === "string" ? colors[bg as keyof typeof colors] : bg,
    }, "truecolor");
  },
} as Theme;

const viewport = { x: 4, y: 6, width: 120, height: 21 };
const prompts = Array.from({ length: 9 }, (_, i) => ({ row: i * 100, text: `Prompt ${i}`, id: `${i}` }));

function at(view: object, i: number, following = false): TranscriptSnapshot {
  return { view, rect: viewport, prompts, top: prompts[i]!.row - viewport.height * 0.37, following };
}

function focused(frame: RailFrame | undefined): string | undefined {
  assert.ok(frame);
  return frame.rows.find(row => row.text.includes("\x1b[1m"))?.prompt?.id;
}

function body(frame: RailFrame | undefined, id: string) {
  return frame?.rows.find(row => row.prompt?.id === id && stripTerminalSequences(row.text).endsWith("●"));
}

test("the rail stays hidden until the displayed history has three user prompts", () => {
  const rail = createRail(theme, false);
  const snapshot = at({}, 0);
  for (const count of [0, 1, 2, 3, 2]) {
    rail.update({ ...snapshot, prompts: prompts.slice(0, count) }, 10);
    assert.equal(Boolean(rail.frame(10)), count === 3);
    if (count < 3) assert.equal(rail.nextWake(10), undefined);
  }
});

test("leaving the live tail shows the latest prompt immediately without animation", () => {
  const view = {};
  const rail = createRail(theme, false);
  rail.update(at(view, 8, true), 100);
  assert.equal(rail.frame(100), undefined);
  assert.equal(rail.nextWake(100), undefined);

  rail.update(at(view, 8), 110);
  const first = rail.frame(110);
  assert.equal(focused(first), "8");
  assert.equal(rail.nextWake(110), 1110);
  assert.deepEqual(rail.frame(260), first);
});

test("a jump from live opens at the scrolled-to prompt, and following hides the rail immediately", () => {
  const view = {};
  const rail = createRail(theme, false);
  rail.update(at(view, 8, true), 0);
  rail.update(at(view, 1), 10);
  assert.equal(focused(rail.frame(10)), "1");
  rail.update(at(view, 8, true), 20);
  assert.equal(rail.frame(20), undefined);
  assert.equal(rail.nextWake(20), undefined);

  rail.update(at(view, 0), 25);
  assert.equal(focused(rail.frame(25)), "0");
  assert.equal(rail.nextWake(25), 1025);
});

test("a clicked prompt stays magnified above a nearby prompt until scrolling resumes", () => {
  const rail = createRail(theme, false);
  const nearby = [prompts[0]!, prompts[1]!, { ...prompts[2]!, row: 103 }, prompts[3]!];
  const snapshot = { ...at({}, 0), top: 100, prompts: nearby };
  rail.update(snapshot, 0);
  assert.equal(focused(rail.frame(0)), "2");

  rail.update({ ...snapshot, selectedPrompt: nearby[1] }, 10);
  assert.equal(focused(rail.frame(10)), "1");
  assert.equal(focused(rail.frame(400)), "1");

  rail.update({ ...snapshot, top: 104 }, 410);
  for (const now of [426, 442, 458, 474, 650]) rail.frame(now);
  assert.equal(focused(rail.frame(700)), "2");
});

test("the clicked card is magnified only after the transcript jump settles", () => {
  const rail = createRail(theme, false);
  const snapshot = at({}, 6);
  rail.update(snapshot, 0);
  assert.equal(focused(rail.frame(0)), "6");

  const selectedPrompt = prompts[3]!;
  const jump = { startedAt: 20, progress: 0 };
  rail.update({ ...snapshot, selectedPrompt, jump }, 20);
  const beginning = rail.frame(20);
  assert.equal(focused(beginning), "6");
  assert.ok(body(beginning, "3")!.width < body(beginning, "6")!.width);
  rail.update({ ...snapshot, top: 400, selectedPrompt, jump: { ...jump, progress: 0.5 } }, 110);
  const halfway = rail.frame(110);
  assert.equal(focused(halfway), "6");
  assert.ok(body(halfway, "3")!.y > body(beginning, "3")!.y);
  rail.update({ ...snapshot, top: selectedPrompt.row, selectedPrompt }, 200);
  assert.equal(focused(rail.frame(200)), "3");
});

test("ordinary scroll eases and preserves the fractional anchor between prompt rows", () => {
  const view = {};
  const rail = createRail(theme, false);
  const before = at(view, 1);
  rail.update(before, 0);
  const first = rail.frame(0);
  assert.equal(focused(first), "1");
  const oldestPosition = body(first, "3")?.y;
  assert.notEqual(oldestPosition, undefined);

  const after = at(view, 6);
  rail.update({ ...after, top: after.top + 70 }, 20);
  assert.equal(focused(rail.frame(20)), "1");
  const moving = rail.frame(80);
  assert.equal(body(moving, "3")!.y, oldestPosition! - 1);
  assert.equal(body(moving, "1")?.width, first!.rect.width - 2);
  assert.equal(body(moving, "2")?.width, first?.rect.width);
  assert.equal(body(rail.frame(81), "3")!.y, oldestPosition! - 1);
  const snapped = rail.frame(96);
  assert.equal(body(snapped, "3")!.y, oldestPosition! - 2);
  assert.equal(body(snapped, "1")?.width, first!.rect.width - 2);
  assert.equal(body(snapped, "2")?.width, first?.rect.width);
  for (let now = 112; now < 500; now += 16) rail.frame(now);
  assert.equal(focused(rail.frame(500)), "7");
});

test("scrolling toward older prompts keeps focus until the painted offset changes", () => {
  const view = {};
  const rail = createRail(theme, false);
  rail.update(at(view, 6), 0);
  const initial = rail.frame(0);
  const next = at(view, 5);
  const older = { ...next, top: next.top + 30 };
  rail.update(older, 20);

  const before = rail.frame(132);
  const card = body(before, "6");
  assert.ok(before && card);
  assert.equal(card.y, body(initial, "6")!.y + 1);
  assert.equal(focused(before), "6");
  rail.point(before.rect.x, card.y, 146);

  const after = rail.frame(147);
  assert.equal(body(after, "6")?.y, card.y);
  assert.equal(focused(after), "6");
  assert.equal(body(after, "6")?.width, card.width);
  assert.notEqual(body(after, "6")?.text, card.text);

  rail.update({ ...older, rect: { ...viewport, height: 1 } }, 148);
  const compact = rail.frame(148);
  assert.ok(compact);
  assert.equal(compact.rows.length, 1);
  assert.equal(focused(compact), "6");
});

test("idle starts at one second despite viewport updates; scrolling reveals the rail immediately", () => {
  const view = {};
  const rail = createRail(theme, false);
  const snapshot = at(view, 3);
  rail.update(snapshot, 0);
  rail.update({ ...snapshot, rect: { ...viewport, x: viewport.x + 1 }, prompts: [...prompts] }, 900);
  const before = rail.frame(999);
  assert.equal(focused(before), "3");
  assert.equal(rail.nextWake(999), 1000);
  const onset = rail.frame(1000);
  const middle = rail.frame(1120);
  assert.ok(onset && middle);
  assert.ok(onset.rows.every(row => row.prompt === undefined));
  assert.notEqual(middle.rows[0]?.text, before?.rows[0]?.text);
  assert.equal(rail.nextWake(1239), 1240);
  assert.equal(rail.frame(1240), undefined);
  assert.equal(rail.nextWake(1240), undefined);

  rail.update(at(view, 7), 1300);
  assert.equal(focused(rail.frame(1300)), "7");
  assert.equal(rail.nextWake(1300), 2300);
});

test("a large scroll during a visible fade resumes from the last painted position", () => {
  const view = {};
  const rail = createRail(theme, false);
  rail.update(at(view, 7), 0);
  rail.frame(0);
  rail.update(at(view, 0), 10);

  const fading = rail.frame(1120);
  const card = fading?.rows.find(row => stripTerminalSequences(row.text).includes("Prompt 7 "));
  assert.ok(card);
  assert.equal(card.prompt, undefined);

  rail.update(at(view, 8), 1130);
  const revealed = rail.frame(1130);
  assert.equal(focused(revealed), "7");
  assert.equal(body(revealed, "7")?.y, card.y);
  assert.equal(body(rail.frame(1162), "7")?.y, card.y - 1);
});

test("pointer over the unpainted gutter holds through the deadline and leaving starts a fade", () => {
  const rail = createRail(theme, false);
  rail.update(at({}, 4), 0);
  const initial = rail.frame(0);
  assert.ok(initial);
  const gap = body(initial, "3");
  assert.ok(gap && gap.x > initial.rect.x);
  rail.point(initial.rect.x, gap.y, 50);
  assert.equal(focused(rail.frame(1400)), "4");
  assert.equal(rail.nextWake(1400), undefined);

  rail.point(initial.rect.x + initial.rect.width, gap.y, 1500);
  assert.ok(rail.frame(1500)?.rows.every(row => row.prompt === undefined));
  assert.equal(rail.nextWake(1500), 1516);
  rail.point(initial.rect.x, gap.y, 1550);
  assert.ok(rail.frame(1739));
  assert.equal(rail.frame(1740), undefined);
});

test("a replacement transcript drops old animation and hover; reset drops pending wakeups", () => {
  const firstView = {};
  const rail = createRail(theme, false);
  rail.update(at(firstView, 8, true), 0);
  rail.update(at(firstView, 6), 5);
  const initial = rail.frame(5);
  assert.ok(initial);
  rail.point(initial.rect.x, initial.rect.y, 10);

  rail.update(at({}, 8), 15);
  assert.equal(focused(rail.frame(15)), "8");
  assert.equal(rail.nextWake(15), 1015);
  assert.ok(rail.frame(1200));
  assert.equal(rail.frame(1255), undefined);
  rail.update(at({}, 2), 1300);
  assert.equal(focused(rail.frame(1300)), "2");
  rail.reset();
  assert.equal(rail.frame(1301), undefined);
  assert.equal(rail.nextWake(1301), undefined);
});

test("reduced motion makes ordinary scroll and post-idle dismissal immediate", () => {
  const view = {};
  const rail = createRail(theme, true);
  rail.update(at(view, 8, true), 0);
  rail.update(at(view, 7), 10);
  assert.equal(focused(rail.frame(10)), "7");
  assert.equal(rail.nextWake(10), 1010);
  rail.update(at(view, 0), 20);
  const frame = rail.frame(20);
  assert.ok(frame);
  assert.equal(focused(frame), "0");
  rail.point(frame.rect.x, frame.rect.y, 100);
  assert.equal(focused(rail.frame(1020)), "0");
  rail.point(frame.rect.x - 1, frame.rect.y, 1100);
  assert.equal(rail.frame(1100), undefined);
  assert.equal(rail.nextWake(1100), undefined);
});

test("time and day rail confines control-safe grapheme previews to right-aligned cell segments", () => {
  const view = {};
  const rail = createRail(theme, true);
  const rect = { x: 9, y: 10, width: 100, height: 15 };
  const date = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).toISOString();
  const anchors: PromptAnchor[] = [
    { row: 50, timestamp: date(1, 21, 12), text: "Yesterday", id: "old" },
    { row: 100, timestamp: date(2, 8, 4), text: `\x1b[2J\x1b]52;c;bm90ZQ==\x07task ${"👩🏽‍💻".repeat(20)}\nsecond line`, id: "current" },
    { row: 150, text: "New live prompt", id: "live" },
  ];
  rail.update({ view, top: 100 - rect.height * 0.37, following: false, prompts: anchors, rect }, 0);
  const frame = rail.frame(0);
  assert.ok(frame);
  assert.deepEqual(frame.rect, { x: 68, y: 10, width: 40, height: 14 });
  assert.equal(focused(frame), "current");
  const current = body(frame, "current");
  const old = body(frame, "old");
  const live = body(frame, "live");
  assert.ok(current && old && live);
  assert.equal(current.y, 17);
  assert.ok(old.width < current.width);
  assert.match(stripTerminalSequences(old.text), /21:12 ●$/u);
  assert.match(stripTerminalSequences(current.text), /^│ task (?:👩🏽‍💻)+… *08:04 ●$/u);
  assert.doesNotMatch(current.text, /\x1b\[(?:0m|2J)|\x1b\]52/u);
  assert.match(stripTerminalSequences(live.text), /^│ New live prompt +●$/u);
  const upper = frame.rows.find(row => row.y === current.y - 1);
  assert.ok(upper);
  assert.match(stripTerminalSequences(upper.text), /^╭─+ WED 02 DEC ┤$/u);
  assert.equal(upper.prompt, current.prompt);
  assert.equal(current.y - old.y, 2);
  assert.equal(live.y - current.y, 2);
  assert.equal(new Set(frame.rows.map(row => row.y)).size, frame.rows.length);
  for (const row of frame.rows) {
    assert.ok(row.x >= frame.rect.x);
    assert.equal(row.x + row.width, rect.x + rect.width - 1);
    assert.equal(visibleWidth(row.text), row.width);
    assert.doesNotMatch(row.text, /\x1b\[(?:48;|4[0-7]m|10[0-7]m)/u);
  }
  rail.update({ view, top: 100 - rect.height * 0.37, following: false, prompts: anchors, rect: { ...rect, width: 35 } }, 10);
  assert.ok(rail.frame(10)?.rows.some(row => /╭─+ 02 DEC ┤/u.test(stripTerminalSequences(row.text))));
});

test("previews show the first visible nonblank line and no later text", () => {
  const rail = createRail(theme, true);
  const snapshot = at({}, 1);
  const anchors = [
    { ...prompts[0]!, text: " \t\r\n  \u2028 " },
    { ...prompts[1]!, text: "\r\n  \u2028\x1b[1m\x1b[0m\u2029  Find my prompt  \r\nIgnore this line" },
    { ...prompts[2]!, text: "Starts on the first line\nIgnore this too" },
  ];
  rail.update({ ...snapshot, prompts: anchors }, 0);
  const frame = rail.frame(0);
  assert.match(stripTerminalSequences(body(frame, "0")!.text), /^│ +●$/u);
  assert.match(stripTerminalSequences(body(frame, "1")!.text), /^│ Find my prompt +●$/u);
  assert.match(stripTerminalSequences(body(frame, "2")!.text), /^│ Starts on the first line +●$/u);
});

test("narrow viewports stay clear and a single-row viewport still shows the focused prompt", () => {
  const rail = createRail(theme, true);
  const snapshot = at({}, 2);
  rail.update({ ...snapshot, rect: { ...viewport, width: 34 } }, 0);
  assert.equal(rail.frame(0), undefined);
  rail.update({ ...snapshot, rect: { ...viewport, width: 35, height: 1 } }, 10);
  const frame = rail.frame(10);
  assert.ok(frame);
  assert.equal(frame.rows.length, 1);
  assert.equal(focused(frame), "2");
  assert.equal(frame.rows[0]?.width, 14);
});
