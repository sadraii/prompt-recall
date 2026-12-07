import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, OverlayHandle, OverlayOptions, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { createRail, type RailFrame, type RailRow } from "./rail.ts";
import { mountTranscript, type PromptAnchor, type TranscriptAdapter, type TranscriptSnapshot } from "./transcript.ts";

const widget = "prompt-recall";

export default function promptRecall(pi: ExtensionAPI): void {
  let active: RecallWidget | undefined;
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget(widget, (tui, theme) => {
      active = attach(tui, theme, () => {
        ctx.ui.notify("Prompt Recall could not attach to this fullscreen layout. Use Pi 1.8.0 without another transcript layout extension.", "warning");
      });
      return active;
    });
  });
  pi.on("message_end", ({ message }) => {
    if (!active || message.role !== "user") return;
    const hasText = typeof message.content === "string"
      ? message.content.length > 0
      : message.content.some(block => block.type === "text" && block.text.length > 0);
    if (hasText) active.recordPrompt(new Date(message.timestamp).toISOString());
  });
  pi.on("session_shutdown", (_event, ctx) => {
    if (ctx.mode === "tui") ctx.ui.setWidget(widget, undefined);
    active = undefined;
  });
}

interface RecallWidget extends Component {
  recordPrompt(timestamp: string): void;
  dispose(): void;
}

interface OverlaySlot {
  row: RailRow;
  visible: boolean;
  lines: readonly string[];
  options: OverlayOptions;
  handle: OverlayHandle;
}

function attach(tui: TUI, theme: Theme, onUnsupported: () => void): RecallWidget {
  const rail = createRail(theme, process.env.PROMPT_RECALL_REDUCED_MOTION === "1");
  const slots: OverlaySlot[] = [];
  let adapter: TranscriptAdapter | undefined;
  let snapshot: TranscriptSnapshot | undefined;
  let timer: NodeJS.Timeout | undefined;
  let deadline: number | undefined;
  let queued = false;
  let disposed = false;
  let attempted = false;
  let pointerChanged = false;
  let suppressed = false;
  let repaint = false;

  function queue(): void {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!disposed) sync();
    });
  }

  function pointer(event: TuiMouseEvent): void {
    rail.point(event.screenX, event.screenY, performance.now());
    pointerChanged = true;
    queue();
  }

  function sync(): void {
    if (tui.mode !== "fullscreen") {
      attempted = false;
      detach();
      return;
    }
    if (adapter && !adapter.isMounted()) detach();
    if (!adapter && !attempted) {
      attempted = true;
      adapter = mountTranscript(tui, queue, pointer);
      if (!adapter) onUnsupported();
    }
    if (!adapter) return;

    const now = performance.now();
    const next = adapter.snapshot();
    const changed = viewportChanged(snapshot, next);
    if (changed) {
      snapshot = next;
      if (next) rail.update(next, now);
      else rail.reset();
    }
    const blocked = adapter.hasFocusedOverlay() || (slots.length === 0 && tui.hasOverlay());
    if (blocked) {
      if (!suppressed) draw(undefined);
      suppressed = true;
      wake(undefined, now);
      return;
    }
    const timed = deadline !== undefined && (timer === undefined || now >= deadline);
    if (!changed && !timed && !pointerChanged && !suppressed && !repaint) return;
    pointerChanged = false;
    suppressed = false;
    const changedPaint = draw(rail.frame(now));
    if (changedPaint || repaint) adapter.requestPaint();
    repaint = false;
    wake(rail.nextWake(now), now);
  }

  function wake(next: number | undefined, now: number): void {
    if (deadline === next && timer !== undefined) return;
    clearTimeout(timer);
    timer = undefined;
    deadline = next;
    if (next === undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      queue();
    }, Math.max(1, Math.ceil(next - now)));
    timer.unref();
  }

  function draw(frame: RailFrame | undefined): boolean {
    if (!frame) {
      if (slots.length === 0) return false;
      for (const slot of slots) slot.handle.hide();
      slots.length = 0;
      return true;
    }
    let changed = false;
    // Reposition rows without remounting them: Pi invalidates transcript output when overlays mount or unmount.
    for (const [i, row] of frame.rows.entries()) {
      const slot = slots[i];
      if (!slot) {
        slots.push(mountRow(row));
        changed = true;
        continue;
      }
      changed ||= !slot.visible || slot.row.text !== row.text || slot.row.x !== row.x ||
        slot.row.y !== row.y || slot.row.width !== row.width;
      slot.visible = true;
      if (slot.row.text !== row.text) slot.lines = [row.text];
      slot.row = row;
      slot.options.row = row.y;
      slot.options.col = row.x;
      slot.options.width = row.width;
    }
    for (let i = frame.rows.length; i < slots.length; i++) {
      const slot = slots[i]!;
      changed ||= slot.visible;
      slot.visible = false;
    }
    return changed;
  }

  function mountRow(row: RailRow): OverlaySlot {
    const options: OverlayOptions = {
      row: row.y, col: row.x, width: row.width, nonCapturing: true, visible: () => slot.visible,
    };
    let pressed: PromptAnchor | undefined;
    const component: Component = {
      render: () => slot.lines,
      invalidate() {},
      handleMouse(event) {
        pointer(event);
        if (event.type === "press" && event.button === "left") {
          pressed = slot.row.prompt;
          if (pressed) return { handled: true };
        }
        if (event.type === "click" && event.button === "left" && pressed) {
          const target = pressed;
          pressed = undefined;
          adapter?.jump(target);
          return { handled: true };
        }
        return undefined;
      },
    };
    // Pi schedules the paint after showOverlay returns; the component then sees the first row.
    const slot: OverlaySlot = { row, visible: true, lines: [row.text], options, handle: tui.showOverlay(component, options) };
    return slot;
  }

  function detach(): void {
    wake(undefined, 0);
    draw(undefined);
    adapter?.dispose();
    adapter = undefined;
    snapshot = undefined;
    suppressed = false;
    rail.reset();
  }

  queue();
  return {
    recordPrompt(timestamp) {
      adapter?.recordPrompt(timestamp);
      queue();
    },
    render() {
      queue();
      return [];
    },
    invalidate() {
      repaint = true;
      queue();
    },
    dispose() {
      disposed = true;
      detach();
    },
  };
}

function viewportChanged(a: TranscriptSnapshot | undefined, b: TranscriptSnapshot | undefined): boolean {
  if (!a || !b) return a !== b;
  return a.view !== b.view || a.top !== b.top || a.following !== b.following || a.prompts !== b.prompts ||
    a.rect.x !== b.rect.x || a.rect.y !== b.rect.y || a.rect.width !== b.rect.width || a.rect.height !== b.rect.height;
}
