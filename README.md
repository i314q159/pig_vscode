# PiG Agent for VS Code

Integrates the [PiG](https://github.com/MichaelKinsy/PiG) coding agent into VS Code, with a chat experience modeled after Claude Code in VS Code:

- Sidebar chat: streaming replies, Markdown rendering, syntax highlighting, and one-click copy
- Tool cards: expandable calls for read / edit / write / Bash / search and more; edits show red/green diffs and can be opened directly in the editor
- Interactive confirmations: select / confirm / input / editor dialogs requested by PiG extensions via `ctx.ui` are shown inline
- Context: reference workspace files with `@`, add files with `+`, add editor selections to the chat, and right-click `Explain / Fix with PiG`
- Sessions: new chat, resume history (from `~/.pig/agent/sessions`), `/compact`, message queueing and stopping
- Models: switch model and thinking level from the bottom dropdowns
- Shortcuts: `Ctrl+Esc` (`Cmd+Esc` on macOS) opens the chat, `Esc` stops the current run

This extension communicates with PiG over the JSON Lines protocol of `pig --mode rpc` and does not modify PiG itself.

## Usage

1. Make sure `pig` is installed and on your `PATH` (or set `pig.executablePath`).
2. Install the extension (`pig-agent-0.1.0.vsix`), or press `F5` in this directory to launch the Extension Development Host.
3. Click the PiG icon in the activity bar, or press `Ctrl+Esc`.
4. Type a question; `Enter` sends and `Shift+Enter` inserts a newline. Type `@` to select a file and `/` to see commands.

## Commands

| Command | Description |
| --- | --- |
| `PiG: Focus Chat` | Open/focus the chat |
| `PiG: New Chat` | Start a new session |
| `PiG: Resume Session...` | Resume a previous session |
| `PiG: Add Selection to PiG Chat` | Add the current selection to the chat |
| `PiG: Explain Selection with PiG` | Explain the selected code |
| `PiG: Fix Selection with PiG` | Fix the selected code |
| `PiG: Restart PiG Process` | Restart the pig process |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `pig.executablePath` | `pig` | Path to the pig executable |
| `pig.extraArgs` | `[]` | Extra arguments passed to `pig --mode rpc` |
| `pig.agentDir` | `""` | PiG configuration directory (passed as `--agent-dir`) |
| `pig.model` | `""` | Default model, e.g. `provider/model-id` |
| `pig.thinkingLevel` | `""` | Initial thinking level for new sessions |
| `pig.projectTrust` | `ask` | Trust policy for project-local `.pig` configuration: `ask` / `always` / `never` |
| `pig.showThinking` | `true` | Whether to show thinking blocks |
| `pig.autoScroll` | `true` | Auto-scroll to the latest message while replying |

## Development

```bash
npm install
npm run compile      # Build dist/extension.js and media/chat.*
npm run watch        # Watch and rebuild
npm run package      # Package the .vsix
```

Pressing `F5` launches the Extension Development Host (`.vscode/launch.json`).

## Notes and limitations

- `pig --mode rpc` cannot show PiG's own project-trust prompt, so the extension asks once when opening a workspace that contains `.pig` configuration and remembers the decision in workspace state.
- The RPC protocol has no pre-tool-approval interface: tool calls are executed by PiG according to its trust and configuration; the extension displays them and can abort the run.
- Image attachments are not supported yet (the image field of the RPC prompt is not publicly documented).
