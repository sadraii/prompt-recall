import type { Component, OverlayHandle, OverlayOptions, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import type { RailFrame, RailRow } from "./rail.ts";
import type { PromptAnchor } from "./transcript.ts";

interface OverlaySlot {
  queuedRow: RailRow;
  visible: boolean;
  queuedLines: readonly string[];
  options: OverlayOptions;
  handle: OverlayHandle;
  clearHitTarget(): void;
}

export function createRailOverlays(
  tui: TUI,
  ownsLayout: () => boolean,
  onPointer: (event: TuiMouseEvent) => void,
  onJump: (prompt: PromptAnchor) => void,
) {
  const slots: OverlaySlot[] = [];

  function draw(frame: RailFrame | undefined): boolean {
    if (!frame) {
      if (slots.length === 0) return false;
      for (const slot of slots) {
        slot.visible = false;
        slot.clearHitTarget();
        slot.handle.hide();
      }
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
      const previous = slot.queuedRow;
      changed ||= !slot.visible || previous.text !== row.text || previous.x !== row.x ||
        previous.y !== row.y || previous.width !== row.width || previous.prompt !== row.prompt;
      slot.visible = true;
      if (previous.text !== row.text) slot.queuedLines = [row.text];
      slot.queuedRow = row;
      slot.options.row = row.y;
      slot.options.col = row.x;
      slot.options.width = row.width;
    }
    for (let i = frame.rows.length; i < slots.length; i++) {
      const slot = slots[i]!;
      if (!slot.visible) continue;
      changed = true;
      slot.visible = false;
      slot.clearHitTarget();
    }
    return changed;
  }

  function mountRow(row: RailRow): OverlaySlot {
    const options: OverlayOptions = {
      row: row.y, col: row.x, width: row.width, nonCapturing: true, visible: () => slot.visible && ownsLayout(),
    };
    let paintedPrompt: PromptAnchor | undefined;
    let pressedPrompt: PromptAnchor | undefined;
    const component: Component = {
      render() {
        // Pi hit-tests the last paint. Only render can make a queued prompt clickable.
        paintedPrompt = slot.queuedRow.prompt;
        return slot.queuedLines;
      },
      invalidate() {},
      handleMouse(event) {
        if (!slot.visible || !ownsLayout()) {
          pressedPrompt = undefined;
          return undefined;
        }
        onPointer(event);
        if (event.type === "press" && event.button === "left") {
          pressedPrompt = paintedPrompt;
          if (pressedPrompt) return { handled: true };
        }
        if (event.type === "click" && event.button === "left" && pressedPrompt) {
          const target = pressedPrompt;
          pressedPrompt = undefined;
          onJump(target);
          return { handled: true };
        }
        return undefined;
      },
    };
    // Non-capturing overlays are first evaluated and rendered after showOverlay returns.
    const slot: OverlaySlot = {
      queuedRow: row, visible: true, queuedLines: [row.text], options, handle: tui.showOverlay(component, options),
      clearHitTarget() {
        paintedPrompt = pressedPrompt = undefined;
      },
    };
    return slot;
  }

  return { draw, get active() { return slots.length > 0; } };
}
