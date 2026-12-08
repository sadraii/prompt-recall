import { statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionUIContext, getAgentDir, type Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { createRailOverlays } from "./overlay.ts";
import { createRail } from "./rail.ts";
import { createLivePromptTracker, type LivePromptTracker, mountTranscript, type TranscriptAdapter, type TranscriptSnapshot } from "./transcript.ts";

const widget = "prompt-recall";

export default function promptRecall(pi: ExtensionAPI): void {
  let active: RecallWidget | undefined;
  let statusTimer: NodeJS.Timeout | undefined;
  const disabledPath = join(getAgentDir(), "prompt-recall.disabled");

  function showToggleStatus(ui: ExtensionUIContext, text: string): void {
    // Pi notifications are in the transcript and can be out of view while scrolled back.
    clearTimeout(statusTimer);
    ui.setStatus(widget, text);
    statusTimer = setTimeout(() => ui.setStatus(widget, undefined), 2500);
    statusTimer.unref();
  }

  pi.registerCommand(widget, {
    description: "Enable or disable Prompt Recall for this Pi profile",
    handler: async (_args, ctx) => {
      let enabled: boolean;
      try {
        enabled = statSync(disabledPath, { throwIfNoEntry: false }) !== undefined;
        if (enabled) unlinkSync(disabledPath);
        else writeFileSync(disabledPath, "", { flag: "wx", mode: 0o600 });
      } catch (error) {
        if (ctx.mode === "tui") showToggleStatus(ctx.ui, "Could not save the Prompt Recall setting.");
        ctx.ui.notify(`Could not save the Prompt Recall setting: ${error}`, "error");
        return;
      }
      active?.setEnabled(enabled);
      const text = `Prompt Recall ${enabled ? "enabled" : "disabled"}.`;
      if (ctx.mode === "tui") showToggleStatus(ctx.ui, text);
      else ctx.ui.notify(text, "info");
    },
  });
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    let enabled = false;
    try {
      enabled = statSync(disabledPath, { throwIfNoEntry: false }) === undefined;
    } catch (error) {
      ctx.ui.notify(`Could not read the Prompt Recall setting: ${error}`, "error");
    }
    ctx.ui.setWidget(widget, (tui, theme) => {
      active = attach(tui, theme, enabled, () => {
        ctx.ui.notify("Prompt Recall could not attach to this fullscreen layout. Use Pi 1.8.0 without another transcript layout extension.", "warning");
      });
      return active;
    });
  });
  pi.on("message_start", ({ message }) => {
    if (!active || message.role !== "user") return;
    const text = typeof message.content === "string" ? message.content
      : message.content.filter(block => block.type === "text").map(block => block.text).join("");
    if (text) active.livePrompts.begin(text, new Date(message.timestamp).toISOString());
  });
  pi.on("message_end", ({ message }) => {
    if (message.role === "user") active?.livePrompts.end();
  });
  pi.on("session_shutdown", (_event, ctx) => {
    clearTimeout(statusTimer);
    if (ctx.mode === "tui") {
      ctx.ui.setStatus(widget, undefined);
      ctx.ui.setWidget(widget, undefined);
    }
    active = undefined;
  });
}

interface RecallWidget extends Component {
  readonly livePrompts: LivePromptTracker;
  setEnabled(enabled: boolean): void;
  dispose(): void;
}

function attach(tui: TUI, theme: Theme, enabled: boolean, onUnsupported: () => void): RecallWidget {
  const reducedMotion = process.env.PROMPT_RECALL_REDUCED_MOTION === "1";
  const rail = createRail(theme, reducedMotion);
  const livePrompts = createLivePromptTracker(tui);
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
  const overlays = createRailOverlays(tui, () => {
    if (adapter?.isMounted()) return true;
    // A competing layout can replace our root with no widget or timer left to wake us.
    queue();
    return false;
  }, pointer, prompt => adapter?.jump(prompt));

  function queue(): void {
    if (queued || disposed || !enabled) return;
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
    if (!enabled) return;
    if (tui.mode !== "fullscreen") {
      attempted = false;
      detach();
      return;
    }
    if (adapter && !adapter.isMounted()) detach();
    if (!adapter && !attempted) {
      attempted = true;
      adapter = mountTranscript(tui, queue, pointer, livePrompts, { reducedMotion });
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
    const blocked = adapter.hasFocusedOverlay() || (!overlays.active && tui.hasOverlay());
    if (blocked) {
      if (!suppressed) overlays.draw(undefined);
      suppressed = true;
      wake(undefined, now);
      return;
    }
    const timed = deadline !== undefined && (timer === undefined || now >= deadline);
    if (!changed && !timed && !pointerChanged && !suppressed && !repaint) return;
    pointerChanged = false;
    suppressed = false;
    const changedPaint = overlays.draw(rail.frame(now));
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

  function detach(): void {
    wake(undefined, 0);
    overlays.draw(undefined);
    adapter?.dispose();
    adapter = undefined;
    snapshot = undefined;
    suppressed = false;
    rail.reset();
  }

  queue();
  return {
    livePrompts,
    setEnabled(next) {
      if (enabled === next) return;
      enabled = next;
      if (enabled) queue();
      else {
        attempted = false;
        detach();
      }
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
    a.selectedPrompt !== b.selectedPrompt ||
    a.jump?.startedAt !== b.jump?.startedAt || a.jump?.progress !== b.jump?.progress ||
    a.rect.x !== b.rect.x || a.rect.y !== b.rect.y || a.rect.width !== b.rect.width || a.rect.height !== b.rect.height;
}
