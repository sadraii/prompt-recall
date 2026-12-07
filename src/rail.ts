import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Color, mixColors, replaceControlCharacters, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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
const revealDuration = 150;
const revealLookback = 3;
const motionTime = 100;
const frameInterval = 16;
const settleDistance = 0.004;
const rowPitch = 4;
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
  const height = Math.min(viewport.height, neighborCount * rowPitch * 2 + 3);
  if (width < 14 || height < 1) return undefined;
  return {
    x: viewport.x + viewport.width - width - 1,
    y: viewport.y + Math.floor((viewport.height - height) / 2),
    width,
    height,
  };
}

function anchorIndex({ prompts, top, rect }: TranscriptSnapshot): number {
  const anchor = top + rect.height * anchorFraction;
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
  const lineEnd = prompt.text.search(/[\r\n\u2028\u2029]/);
  const firstLine = lineEnd < 0 ? prompt.text : prompt.text.slice(0, lineEnd);
  const line = replaceControlCharacters(stripTerminalSequences(firstLine)).trim();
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
  let reveal: { from: number; start: number } | undefined;
  let cursor = 0;
  let target = 0;
  let motionAt = 0;
  let paintedOffset: number | undefined;
  let paintedAt = 0;

  function held(): boolean {
    return rect !== undefined && pointerX >= rect.x && pointerX < rect.x + rect.width &&
      pointerY >= rect.y && pointerY < rect.y + rect.height;
  }

  function hide(): void {
    idleAt = undefined;
    fadeAt = undefined;
    reveal = undefined;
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

    if (reveal) {
      const t = Math.min(1, (now - reveal.start) / revealDuration);
      cursor = reveal.from + (target - reveal.from) * t * t * (3 - 2 * t);
      if (t === 1) reveal = undefined;
    } else if (cursor !== target) {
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
    if (next.following || next.prompts.length === 0) {
      hide();
      return;
    }

    const retreated = !changedView && previous?.following === true;
    const moved = changedView || retreated || previous?.top !== next.top || previous?.prompts.length === 0;
    if (!moved && idleAt === undefined) return;
    target = anchorIndex(next);
    if (moved) {
      if (idleAt === undefined || fadeAt !== undefined || reducedMotion) {
        cursor = target;
        paintedOffset = undefined;
        if (retreated && !reducedMotion) {
          const from = Math.max(0, Math.round(target) - revealLookback);
          if (from !== target) {
            cursor = from;
            reveal = { from, start: now };
          }
        }
      }
      idleAt = now + idleDelay;
      fadeAt = undefined;
    }
    if (reducedMotion || !rect) {
      cursor = target;
      reveal = undefined;
    } else {
      const latest = next.prompts.length - 1;
      cursor = Math.min(cursor, latest);
      if (reveal && reveal.from > latest) reveal = undefined;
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

  function style(text: string, fg: Color, bg: Color | undefined, fade: number, bold = false): string {
    const surface = theme.colors.customMessageBg;
    return theme.style(text, {
      fg: blend(fg, surface, fade),
      bg: bg === undefined ? undefined : blend(bg, surface, fade),
      bold,
    });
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
    const spinning = reveal !== undefined;
    advance(now);
    if (idleAt === undefined || !rect || !snapshot) return undefined;
    const fade = fadeAt === undefined ? 0 : (now - fadeAt) / fadeDuration;
    const { prompts } = snapshot;
    const colors = theme.colors;
    const rows: RailRow[] = [];
    const right = rect.x + rect.width;
    const center = rect.y + Math.floor(rect.height / 2);
    const desiredOffset = Math.round(cursor * rowPitch);
    const maximum = (prompts.length - 1) * rowPitch;
    let offset = desiredOffset;
    if (!spinning && !reducedMotion && paintedOffset !== undefined) {
      const step = now - paintedAt >= frameInterval ? 1 : 0;
      offset = Math.min(maximum, Math.max(paintedOffset - step, Math.min(paintedOffset + step, desiredOffset)));
    }
    if (offset !== paintedOffset) paintedAt = now;
    paintedOffset = offset;
    const displayed = offset === desiredOffset ? cursor : offset / rowPitch;
    const focus = Math.round(displayed);
    const single = rect.height < rowPitch + 1;
    const padding = rect.height >= 3 ? 1 : 0;
    const bottom = rect.y + rect.height - 1;
    // Include clipped borders so a bubble enters or leaves one terminal row at a time.
    const first = single ? focus : Math.max(0, Math.ceil((rect.y - padding - center + offset) / rowPitch));
    const last = single ? focus : Math.min(prompts.length - 1, Math.floor((bottom + padding - center + offset) / rowPitch));
    let priorTime: Preview["time"];
    for (let i = first; i <= last; i++) {
      const prompt = prompts[i]!;
      const { line, time } = preview(prompt);
      const y = single ? center : center + i * rowPitch - offset;
      const gapY = y - 2;
      if (i > first && gapY >= rect.y && gapY <= bottom) {
        const dayChanged = time && priorTime && time.day !== priorTime.day;
        const label = dayChanged ? ` ${time.label} ┤` : "│";
        const width = visibleWidth(label);
        const text = dayChanged ? style(label, colors.accent, colors.customMessageBg, fade)
          : style(label, colors.borderMuted, undefined, fade);
        rows.push({ x: right - width, y: gapY, width, text });
      }
      priorTime = time;

      const current = i === focus;
      const distance = Math.abs(i - displayed);
      const width = rect.width - Math.round(2 * (1 - Math.exp(-0.8 * distance * distance)));
      const emphasis = 1 - distance * distance;
      const bg = blend(colors.customMessageBg, colors.selectedBg, emphasis);
      const fg = blend(blend(colors.dim, colors.muted, 2.5 - distance), colors.accent, emphasis);
      const border = blend(bg, colors.borderMuted, 0.7);
      const hit = fadeAt === undefined ? { prompt } : {};
      const x = right - width;
      if (padding && y - 1 >= rect.y && y - 1 <= bottom) {
        const text = style("╭", border, undefined, fade) + style(`${"─".repeat(width - 2)}┤`, border, bg, fade);
        rows.push({ x, y: y - 1, width, text, ...hit });
      }
      if (y >= rect.y && y <= bottom) {
        const stamp = time ? ` ${time.stamp}` : "";
        const inset = padding ? 4 : 3;
        // Pi may emit a reset around the ellipsis; remove it before applying the panel style.
        const snippet = stripTerminalSequences(truncateToWidth(line, width - inset - stamp.length, "…", true));
        const edge = padding ? style("│", border, bg, fade) : "";
        const text = edge + style(` ${snippet}${stamp} ●`, fg, bg, fade, current);
        rows.push({ x, y, width, text, ...hit });
      }
      if (padding && y + 1 >= rect.y && y + 1 <= bottom) {
        const text = style("╰", border, undefined, fade) + style(`${"─".repeat(width - 2)}┤`, border, bg, fade);
        rows.push({ x, y: y + 1, width, text, ...hit });
      }
    }
    return { rect, rows };
  }

  function nextWake(now: number): number | undefined {
    if (idleAt === undefined) return undefined;
    if (fadeAt !== undefined) return Math.max(now, Math.min(rect ? now + frameInterval : Infinity, fadeAt + fadeDuration));
    const idleWake = held() ? undefined : Math.max(now, idleAt);
    if (reveal) return Math.min(idleWake ?? Infinity, now + frameInterval, Math.max(now, reveal.start + revealDuration));
    if (cursor !== target || (rect && paintedOffset !== Math.round(target * rowPitch))) {
      return Math.min(idleWake ?? Infinity, now + frameInterval);
    }
    return idleWake;
  }

  return { update, point, frame, nextWake, reset };
}
