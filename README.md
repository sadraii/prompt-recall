# Prompt Recall

Prompt Recall shows your earlier prompts as you scroll up in Pi's main fullscreen chat. It does not open a separate history view or change the active session branch.

![Prompt Recall rail with the selected prompt highlighted](https://raw.githubusercontent.com/sadraii/prompt-recall/main/assets/prompt-recall.png)

## Install

Install Prompt Recall from npm:

```sh
pi install npm:pi-prompt-recall
```

Prompt Recall requires fullscreen mode, which is Pi's default. If you changed Pi to regular mode, start it with `pi --tui-mode fullscreen`.

## Use Prompt Recall

- The rail appears when you scroll up from the latest reply and the chat history contains at least three of your prompts. It highlights the prompt nearest the current scroll position.
- Prompt cards use the active Pi theme for text and borders, with no tinted background fill.
- Click a prompt to scroll quickly to its message without sending anything or changing the draft. Scroll during the jump to take over, or scroll over the rail to move the main transcript.
- The rail fades after one second without scrolling unless the pointer is inside it. It hides when you return to the latest reply.
- Type `/prompt-recall` to turn the rail off or on. Pi shows the new status. The setting applies to all sessions under the same Pi profile and persists after restart.
- Set `PROMPT_RECALL_REDUCED_MOTION=1` before starting Pi to turn off animation.

This version targets **Pi 1.8.0 in fullscreen mode**. It uses Pi's internal transcript layout to locate rendered prompt rows, so future Pi versions and extensions that replace the chat layout may not be compatible. Regular mode uses terminal scrollback and does not show the rail. Pi may limit mouse motion reports inside multiplexers such as tmux; hover requires those reports. The stock scrollbar does not accept clicks while a Pi overlay is visible; mouse-wheel and keyboard scrolling still work.

## Development

From a `pi-playground` checkout next to this repository, load the local extension for one session:

```sh
./pi-test.sh --tui-mode fullscreen -ne -e ../prompt-recall
```

`-ne` disables automatic extension loading so an installed npm copy cannot replace the local one. Pi still loads the explicit `-e` path.

```sh
npm ci --ignore-scripts
npm run check
node --test test/*.test.ts
npm pack --dry-run --ignore-scripts
```
