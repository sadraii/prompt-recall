# Prompt Recall

Prompt Recall shows your earlier prompts as you scroll up in Pi's main fullscreen chat. It does not open a separate history view or change the active session branch.

From a `pi-playground` checkout next to this repository, load it for one session:

```sh
./pi-test.sh --tui-mode fullscreen -e ../prompt-recall
```

For stock Pi 1.8.0, use `pi --tui-mode fullscreen -e /path/to/prompt-recall`. To keep it enabled, run `pi install /path/to/prompt-recall`. The interactive browser mock is at [`mock-design/index.html`](mock-design/index.html).

- Scroll up from the latest reply to reveal the rail. It highlights the prompt nearest the current scroll position immediately.
- Prompt cards use the active Pi theme for text and borders, with no tinted background fill.
- Click a prompt to jump to its message without sending anything or changing the draft. Keep scrolling over the rail to move the main transcript.
- The rail fades after one second without scrolling unless the pointer is inside it. It hides when you return to the latest reply.
- Type `/prompt-recall` to turn the rail off or on. Pi shows the new status. The setting applies to all sessions under the same Pi profile and persists after restart.
- Set `PROMPT_RECALL_REDUCED_MOTION=1` before starting Pi to turn off animation.

This version targets **Pi 1.8.0 in fullscreen mode**. It uses Pi's internal transcript layout to locate rendered prompt rows, so future Pi versions and extensions that replace the chat layout may not be compatible. Regular mode uses terminal scrollback and does not show the rail. Pi may limit mouse motion reports inside multiplexers such as tmux; hover requires those reports. The stock scrollbar does not accept clicks while a Pi overlay is visible; mouse-wheel and keyboard scrolling still work.

## Development

```sh
npm ci --ignore-scripts
npm run check
node --test test/*.test.ts
npm pack --dry-run --ignore-scripts
```
