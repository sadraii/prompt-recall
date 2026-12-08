import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Color, mixColors, replaceControlCharacters, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import type { PromptAnchor, TranscriptSnapshot } from "./transcript.ts";

type Rect = TranscriptSnapshot["rect"];

export interface RailRow {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly text: string;
  readonly prompt?: PromptAnchor;
}

export interface RailFrame {
  readonly rect: Rect;
  readonly rows: readonly RailRow[];
}

export interface Rail {
  update(snapshot: TranscriptSnapshot, now: number): void;
  point(x: number, y: number, now: number): void;
  frame(now: number): RailFrame | undefined;
  nextWake(now: number): number | undefined;
  reset(): void;
}

const idleDelay = 1000;
const fadeDuration = 240;
const minimumPrompts = 3;
const motionTime = 100;
const frameInterval = 16;
const settleDistance = 0.004;
const rowPitch = 2;
const neighborCount = 3;
const anchorFraction = 0.37;
const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "2-digit", month: "short" });

interface Preview {
  readonly line: string;
  readonly time?: { readonly stamp: string; readonly day: string; readonly label: string };
}

function railRect(viewport: Rect): Rect | undefined {
  const width = Math.min(40, Math.floor(viewport.width * 0.4));
  const height = Math.min(viewport.height, neighborCount * rowPitch * 2 + 2);
  if (width < 14 || height < 1) return undefined;
  return {
    x: viewport.x + viewport.width - width - 1,
    y: viewport.y + Math.floor((viewport.height - height) / 2),
    width,
    height,
  };
}

function anchorIndex({ prompts, top, rect, selectedPrompt }: TranscriptSnapshot): number {
  const anchor = selectedPrompt?.row ?? top + rect.height * anchorFraction;
  let low = 0;
  let high = prompts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (prompts[middle]!.row <= anchor) low = middle + 1;
    else high = middle;
  }
  if (low === 0) return 0;
  const before = prompts[low - 1]!.row;
  const after = prompts[low]?.row;
  return low - 1 + (after === undefined ? 0 : (anchor - before) / (after - before));
}

function blend(from: Color, to: Color, amount: number): Color {
  if (amount <= 0) return from;
  if (amount >= 1) return to;
  return mixColors(from, to, amount, "srgb");
}

function promptPreview(prompt: PromptAnchor): Preview {
  let line = "";
  for (const [candidate] of prompt.text.matchAll(/[^\r\n\u2028\u2029]+/g)) {
    line = replaceControlCharacters(stripTerminalSequences(candidate)).trim();
    if (line) break;
  }
  if (prompt.timestamp !== undefined) {
    const date = new Date(prompt.timestamp);
    if (!Number.isNaN(date.getTime())) {
      return {
        line,
        time: {
          stamp: timeFormat.format(date),
          day: date.toDateString(),
          label: dayFormat.format(date).replace(",", "").toUpperCase(),
        },
      };
    }
  }
  return { line };
}

export function createRail(theme: Theme, reducedMotion: boolean): Rail {
  const previews = new WeakMap<PromptAnchor, Preview>();
  let snapshot: TranscriptSnapshot | undefined;
  let rect: Rect | undefined;
  let pointerX = -1;
  let pointerY = -1;
  let idleAt: number | undefined;
  let fadeAt: number | undefined;
  let cursor = 0;
  let target = 0;
  let motionAt = 0;
  let paintedOffset: number | undefined;
  let paintedAt = 0;
  let jumpFrom = 0;

  function held(): boolean {
    return rect !== undefined && pointerX >= rect.x && pointerX < rect.x + rect.width &&
      pointerY >= rect.y && pointerY < rect.y + rect.height;
  }

  function hide(): void {
    idleAt = undefined;
    fadeAt = undefined;
    paintedOffset = undefined;
  }

  function startFade(now: number): void {
    if (reducedMotion || !rect) hide();
    else fadeAt = now;
  }

  function advance(now: number): void {
    if (idleAt === undefined) return;
    if (fadeAt === undefined && now >= idleAt && !held()) startFade(idleAt);
    if (fadeAt !== undefined && now >= fadeAt + fadeDuration) hide();
    if (idleAt === undefined) return;

    if (!snapshot?.jump && cursor !== target) {
      const remaining = (target - cursor) * Math.exp((motionAt - now) / motionTime);
      cursor = Math.abs(remaining) < settleDistance ? target : target - remaining;
    }
    motionAt = now;
  }

  function reset(): void {
    hide();
    snapshot = undefined;
    rect = undefined;
    pointerX = pointerY = -1;
  }

  function update(next: TranscriptSnapshot, now: number): void {
    const previous = snapshot;
    const changedView = previous?.view !== next.view;
    if (changedView) reset();
    else advance(now);
    const wasHeld = held();
    snapshot = next;
    rect = railRect(next.rect);
    if (next.following || next.prompts.length < minimumPrompts) {
      hide();
      return;
    }

    const retreated = !changedView && previous?.following === true;
    const moved = changedView || retreated || previous?.top !== next.top || (previous?.prompts.length ?? 0) < minimumPrompts;
    const jumped = next.selectedPrompt !== undefined &&
      (moved || previous?.selectedPrompt?.row !== next.selectedPrompt.row || previous?.jump !== undefined);
    if (!moved && !jumped && !next.jump && idleAt === undefined) return;
    target = anchorIndex(next);
    if (next.jump) {
      if (previous?.jump?.startedAt !== next.jump.startedAt || previous?.selectedPrompt?.row !== next.selectedPrompt?.row) {
        jumpFrom = paintedOffset === undefined ? target : paintedOffset / rowPitch;
      }
      cursor = jumpFrom + (target - jumpFrom) * next.jump.progress;
      paintedOffset = undefined;
      idleAt = now + idleDelay;
      fadeAt = undefined;
    } else if (moved || jumped) {
      if (jumped || idleAt === undefined || reducedMotion) {
        cursor = target;
        paintedOffset = undefined;
      } else if (fadeAt !== undefined) {
        cursor = paintedOffset === undefined ? target : paintedOffset / rowPitch;
      }
      idleAt = now + idleDelay;
      fadeAt = undefined;
    }
    if (reducedMotion || !rect) {
      cursor = target;
    } else {
      const latest = next.prompts.length - 1;
      cursor = Math.min(cursor, latest);
    }
    if (wasHeld && !held() && fadeAt === undefined && idleAt !== undefined && now >= idleAt) startFade(now);
    motionAt = now;
  }

  function point(x: number, y: number, now: number): void {
    advance(now);
    const wasHeld = held();
    pointerX = x;
    pointerY = y;
    if (wasHeld && !held() && fadeAt === undefined && idleAt !== undefined && now >= idleAt) startFade(now);
  }

  function style(text: string, fg: Color, fade: number, bold = false): string {
    return theme.style(text, { fg: blend(fg, theme.colors.customMessageBg, fade), bold });
  }

  function preview(prompt: PromptAnchor): Preview {
    let result = previews.get(prompt);
    if (!result) {
      result = promptPreview(prompt);
      previews.set(prompt, result);
    }
    return result;
  }

  function frame(now: number): RailFrame | undefined {
    advance(now);
    if (idleAt === undefined || !rect || !snapshot) return undefined;
    const fade = fadeAt === undefined ? 0 : (now - fadeAt) / fadeDuration;
    const { prompts } = snapshot;
    const colors = theme.colors;
    const rows: RailRow[] = [];
    const right = rect.x + rect.width;
    const center = rect.y + Math.floor(rect.height / 2);
    const desired = cursor * rowPitch;
    const desiredOffset = Math.round(desired);
    const maximum = (prompts.length - 1) * rowPitch;
    let offset = desiredOffset;
    if (!reducedMotion && paintedOffset !== undefined) {
      const step = now - paintedAt >= frameInterval ? 1 : 0;
      offset = Math.min(maximum, Math.max(paintedOffset - step, Math.min(paintedOffset + step, desiredOffset)));
    }
    if (offset !== paintedOffset) paintedAt = now;
    paintedOffset = offset;
    // Keep the previous card magnified until the clicked card reaches its destination.
    const focus = Math.round(snapshot.jump ? jumpFrom : offset / rowPitch);
    const colorAnchor = Math.max(offset - 0.5, Math.min(offset + 0.5, desired)) / rowPitch;
    const single = rect.height < rowPitch + 1;
    const padding = rect.height >= 2 ? 1 : 0;
    const bottom = rect.y + rect.height - 1;
    // Include clipped borders so a bubble enters or leaves one terminal row at a time.
    const first = single ? focus : Math.max(0, Math.ceil((rect.y - center + offset) / rowPitch));
    const last = single ? focus : Math.min(prompts.length - 1, Math.floor((bottom + padding - center + offset) / rowPitch));
    let priorTime = first > 0 ? preview(prompts[first - 1]!).time : undefined;
    for (let i = first; i <= last; i++) {
      const prompt = prompts[i]!;
      const { line, time } = preview(prompt);
      const y = single ? center : center + i * rowPitch - offset;
      const dayChanged = time && priorTime && time.day !== priorTime.day;
      priorTime = time;

      const current = i === focus;
      const distance = Math.abs(i - colorAnchor);
      const width = current ? rect.width : rect.width - 2;
      const emphasis = 1 - distance * distance;
      const fg = blend(blend(colors.dim, colors.muted, 2.5 - distance), colors.accent, emphasis);
      const border = blend(colors.borderMuted, colors.accent, Math.max(0, emphasis) * 0.4);
      const hit = fadeAt === undefined ? { prompt } : {};
      const x = right - width;
      if (padding && y - 1 >= rect.y && y - 1 <= bottom) {
        let date = "";
        if (dayChanged) {
          const label = time.label.length + 5 <= width ? time.label : time.label.slice(time.label.indexOf(" ") + 1);
          date = ` ${label} `;
        }
        const rule = style(`╭${"─".repeat(width - 2 - date.length)}`, border, fade);
        const text = rule + (date ? style(date, colors.accent, fade) : "") + style("┤", border, fade);
        rows.push({ x, y: y - 1, width, text, ...hit });
      }
      if (y >= rect.y && y <= bottom) {
        const stamp = time ? ` ${time.stamp}` : "";
        const inset = padding ? 4 : 3;
        // Pi may emit a reset around the ellipsis; remove it before applying the panel style.
        const snippet = stripTerminalSequences(truncateToWidth(line, width - inset - stamp.length, "…", true));
        const edge = padding ? style("│", border, fade) : "";
        const text = edge + style(` ${snippet}${stamp} ●`, fg, fade, current);
        rows.push({ x, y, width, text, ...hit });
      }
    }
    return { rect, rows };
  }

  function nextWake(now: number): number | undefined {
    if (idleAt === undefined) return undefined;
    if (fadeAt !== undefined) return Math.max(now, Math.min(rect ? now + frameInterval : Infinity, fadeAt + fadeDuration));
    const idleWake = held() ? undefined : Math.max(now, idleAt);
    if (!snapshot?.jump && (cursor !== target || (rect && paintedOffset !== Math.round(target * rowPitch)))) {
      return Math.min(idleWake ?? Infinity, now + frameInterval);
    }
    return idleWake;
  }

  return { update, point, frame, nextWake, reset };
}
