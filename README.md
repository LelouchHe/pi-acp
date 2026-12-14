# Changes in this fork

Synced with upstream 0.0.36. Features that upstream now provides (multiple live sessions, context usage and cost updates, extension/skill command listing, extension errors and dialogs, session history replay) were dropped from this list.

This fork adds behavior needed by multi-session ACP clients such as WebAgent:

- Advertises the standard ACP `sessionCapabilities.resume` capability and implements `session/resume`: it reconnects to a stored Pi session and returns the same `configOptions`, `models`, `modes`, and `_meta` as `session/load`, but never replays the stored transcript as synthetic `session/update` messages. `session/load` is unchanged and still replays history. Resuming a session that is already live is idempotent: the existing Pi subprocess is reused and its current configuration is returned instead of being torn down and rebuilt.
- Reports Pi's cumulative session token totals (`tokens.input/output/total` plus cache read/write) in the `session/prompt` response's `usage` field. That field is marked **UNSTABLE** by ACP, so it is omitted whenever pi cannot supply every required total.
- Includes current context usage in the built-in `/session` output when Pi reports it, and reuses the stats it already read for the resulting `usage_update` instead of querying Pi twice.
- Applies the global pi `enabledModels` order to advertised models and model config options, both on session creation/load and when models or config options are regenerated. Patterns follow pi's case-insensitive glob syntax (`*`, `?`, `[abc]`, no slash crossing) against both the full `provider/model` id and the bare model id, and invalid patterns are ignored instead of failing the session.
- Emits Bash output as standard textual ACP tool content while retaining the terminal reference in the tool call's content and the existing terminal metadata for clients that support it, and uses Pi's Bash tool name as the ACP title while exposing the full command through `rawInput.command`, allowing clients to render it as collapsible detail instead of an oversized title (for live tool calls and replayed history).
- Supports `pi-acp --approve` to pass Pi's per-process `--approve` project-trust override into every RPC session.
- Keeps Pi extension slash commands opt-in with `pi-acp --extension-commands`. Upstream lists every command pi reports; this fork hides extension-source commands unless the flag is set. Execution is delegated to pi, which expands templates and skills and runs extension commands itself.
- Maps Pi turn outcomes to standard ACP semantics without model-specific rules: `stop` and Pi's asynchronous `deferred` completion become `end_turn`, `length` becomes `max_tokens`, an explicit ACP cancellation becomes `cancelled`, and final Pi `error` or non-client `aborted` outcomes reject `session/prompt` with a standard JSON-RPC error. Error messages go through the upstream provider-error normalization and carry `{ provider, model, stopReason }` in the error data unless it is an authentication failure. Intermediate `pending` and `toolUse` outcomes do not end the ACP turn.
- Forwards the standard ACP `session/new`, `session/load`, and cold `session/resume` MCP server definitions (a reused live session keeps its existing servers) (`stdio` and streamable HTTP) to Pi's built-in MCP support through `pi.registerMcpServer()`, so they connect at session start and appear in `/mcp` as session-scoped servers. This requires Pi 0.99 or later. It does not write MCP configuration files or replace the user's existing Pi MCP configuration. The note further down about MCP servers not being wired through to pi describes upstream only.
- The agent advertises `mcpCapabilities: { http: true, sse: false }`: Pi's built-in MCP support has no legacy SSE transport, so `sse` definitions are rejected, as are server names Pi cannot use (anything beyond letters, digits, `_`, and `-`). ACP header and environment values are escaped so Pi keeps them literal instead of expanding `$NAME` references or running a leading `!command`.
- The optional per-server `_meta.directTools` hint maps to Pi's exposure settings: `true` sets `exposure: "direct"`, declaring every tool of the server to the model, and a list of tool names declares only those tools (`toolExposure`) while the rest keep Pi's default exposure. Tools are named `mcp__<server>__<tool>`.
- Attachment is best effort and never fails the session. A server Pi does not accept, a Pi without built-in MCP support, or definitions too large for the process environment is reported as a logged warning (prefix `pi-acp MCP bridge:`) on stderr at session start, whatever did attach stays attached, and the session proceeds either way. On Windows payloads above 8,000 encoded characters are skipped up front because `cmd.exe` silently drops longer variables; on POSIX the first spawn is attempted and an `E2BIG` retries without the session servers. An installed extension that replaces Pi's built-in MCP support, such as `pi-mcp-adapter`, or disabling `builtin:mcp` also leaves these registrations unconnected; Pi reports that as a `register_mcp_server` extension error, which pi-acp logs the same way. A valid server in Pi's global `mcp.json`, or in a trusted project's `.pi/mcp.json`, with the same name as a session server replaces it, even when disabled, so the bridge reports that collision too.
- `PI_ACP_REAL_PI=$(command -v pi) npm test` additionally runs an integration test against a real Pi with a real stdio and HTTP MCP server, checking the exposure mapping and that escaped values arrive literally.
- The ACP smoke runner reports JSON-RPC error responses, malformed session responses, startup failures, and premature child exits instead of waiting indefinitely for a successful session/prompt sequence.
- Renders non-text prompt blocks (resource links, embedded context, audio markers) as their own lines, so text that follows one no longer runs into the marker (e.g. `[Context] file:///…` + the user's prompt); consecutive non-empty text blocks still concatenate unchanged, and empty text blocks or inline images do not insert newlines.
- Adds retryable, bounded teardown to `session/delete`: settles the session's local turns, terminates the Pi process on POSIX (SIGTERM, then SIGKILL after a bounded wait, falling back to `dispose()` for lightweight processes) or the process tree on Windows (`taskkill /T`, with bounded timeout and signal fallback), drains an in-flight restore within a bound, stops any process it spawns afterwards, and only unlinks the stored session file once stopping and restore draining succeed. On Windows the tree termination (`taskkill /T /F`) must itself confirm success; a wrapper-only kill does not count. If cleanup cannot complete, the delete still returns success but keeps the captured session file path and stays retryable instead of reporting completion.

### Installing this fork

The `pi-acp` package on npm is upstream's release and does not include the behavior listed above. Install the fork from a checkout:

```bash
git clone https://github.com/LelouchHe/pi-acp.git
cd pi-acp
npm install
npm run build
```

Point your ACP client at the built entry point _inside that checkout_. `dist/` is not self-contained — tsup leaves `@agentclientprotocol/sdk` external — so `node_modules` has to stay next to it and a copy of `dist/` alone will not run. WebAgent users set:

```toml
agent_cmd = "/absolute/path/to/pi-acp/dist/index.js --approve --extension-commands"
```

To run the fork on another machine without publishing to npm, pack and install the tarball (`npm pack` runs the build first):

```bash
npm pack                          # writes pi-acp-<version>.tgz
npm i -g ./pi-acp-<version>.tgz   # installs the built dist plus its dependencies
```

Installing straight from git (`npm i -g github:LelouchHe/pi-acp`) runs the package's `prepare` build, which needs its dev dependencies; the prebuilt tarball above avoids that. The `Install` section below documents upstream's package.

---

# pi-acp

ACP ([Agent Client Protocol](https://agentclientprotocol.com/overview/introduction)) adapter for [`pi`](https://github.com/earendil-works/pi) coding agent (fka shitty coding agent).

`pi-acp` communicates **ACP JSON-RPC 2.0 over stdio** to an ACP client (e.g. Zed editor) and spawns `pi --mode rpc`, bridging requests/events between the two.

## Status

This is an MVP-style adapter intended to be useful today and easy to iterate on. Some ACP features may be not implemented or are not supported (see [Limitations](#limitations)). Development is centered around [Zed](https://zed.dev) editor support, other clients may have varying levels of compatibility.

Expect some minor breaking changes.

## Features

- Streams assistant output as ACP `agent_message_chunk`
- Maps pi tool execution to ACP `tool_call` / `tool_call_update`
  - Tool call locations are surfaced when available for ACP clients that support opening the referenced file/context
  - Relative file paths from pi are resolved against the session cwd before being emitted as ACP tool locations, which enables follow-along features in clients like Zed
  - For `edit`, `pi-acp` attempts to infer a 1-based line number from a unique `oldText` match in the pre-edit file snapshot and includes it in the emitted tool location when possible
  - For `edit`, `pi-acp` snapshots the file before the tool runs and emits an ACP **structured diff** (`oldText`/`newText`) on completion when possible
- Concurrent sessions keep independent pi subprocesses alive within one ACP connection
  - N open sessions keep N pi processes resident until the sessions close or the client disconnects
  - `session/close` cancels pending turns and frees only that session, preserving its history
  - Reloading the same session replaces its process and cancels its pending turns; disconnecting frees all active sessions
  - An unexpected pi process exit rejects pending prompts instead of leaving them waiting
- Failed prompts use the client's native ACP error presentation, including the provider's error reason
  - Automatic retries show each attempt's error reason when available. They can recover before the prompt fails; cancellation remains a cancellation.
  - A final failure clears queued prompts and allows a new prompt in the same session when pi is still running
  - Zed displays these failures in its styled error callout, separate from assistant output
- Session persistence
  - pi stores its own sessions in `~/.pi/agent/sessions/...`
  - `pi-acp` stores a small mapping file at `~/.pi/pi-acp/session-map.json` so `session/load` can reattach to a previous pi session file
  - `session/resume` reattaches to the same stored pi session file and returns the session configuration without replaying the conversation history; `session/load` keeps its history replay
- Slash commands
  - Lists pi's prompt templates, skill commands and extension commands, and passes them to pi, which expands or runs them
  - Adds a small set of built-in commands for headless/editor usage
- Context window usage
  - Reports pi's real context occupancy (`get_session_stats` → `contextUsage`) to the client as ACP `usage_update` after each turn, on `session/new` and `session/load`, and after a model switch
  - Also reports pi's cumulative session token totals (`tokens.input/output/total` plus cache read/write) in the `session/prompt` response's `usage` field. That field is marked **UNSTABLE** by ACP, so it is omitted whenever pi cannot supply every required total
  - Requires a pi version whose `get_session_stats` response includes `contextUsage`; otherwise no usage is reported
  - Right after compaction pi may not have a trustworthy token count yet, so the client keeps the previous value until the next model response
  - Includes pi's cumulative session cost (`get_session_stats` → `cost`) as `cost` in USD, the currency pi prices its models in (omitted while it is zero, as in pi's footer)
- Skills are loaded by pi directly and are available in ACP sessions
- (Zed) `pi-acp` emits “startup info” block into the session (pi version, context, skills, prompts, extensions - similar to `pi` in the terminal). You can disable it by setting `quietStartup: true` in pi settings (`~/.pi/agent/settings.json` or `<project>/.pi/settings.json`). When `quietStartup` is enabled, `pi-acp` will still emit a 'New version available' message if the installed pi version is outdated, unless the update check is disabled (see [Environment variables](#environment-variables)).
- (Zed) Session history is supported in Zed starting with [`v0.225.0`](https://zed.dev/releases/preview/0.225.0). Session loading / history maps to pi's session files. Sessions can be resumed both in `pi` and in the ACP client, and `pi-acp` advertises `session/resume` for clients that reconnect without replaying history.

## Prerequisites

Make sure pi is installed

```bash
npm install -g @earendil-works/pi-coding-agent
```

- Node.js 22+
- `pi` v0.99.0+ installed and available on your `PATH` (the adapter runs the `pi` executable)
- Configure `pi` separately for your model providers/API keys

## Install

### Add pi-acp to your ACP client, e.g. [Zed](https://zed.dev/docs/agents/external-agents/)

#### Using ACP Registry in Zed or other clients that support it:

In Zed launch the registry with `zed: acp registry` command and select `pi ACP` adapter from the list. This will automatically add the agent server configuration to your `settings.json` and keep it up to date:

```json
  "agent_servers": {
    "pi-acp": {
      "type": "registry",
    },
  }
```

#### Using with `npx` (no global install needed, always loads the latest version):

Add the following to your Zed `settings.json`:

```json
  "agent_servers": {
    "pi": {
      "type": "custom",
      "command": "npx",
      "args": ["-y", "pi-acp"],
      "env": {}
    }
  }
```

#### Global install

```bash
npm install -g pi-acp
```

```json
  "agent_servers": {
    "pi": {
      "type": "custom",
      "command": "pi-acp",
      "args": [],
      "env": {}
    }
  }
```

#### From source

```bash
npm install
npm run build
```

Point your ACP client to the built `dist/index.js`:

```json
  "agent_servers": {
    "pi": {
      "type": "custom",
      "command": "node",
      "args": ["/path/to/pi-acp/dist/index.js"],
      "env": {}
    }
  }
```

### Project trust

Pass `--approve` to trust project-local Pi settings and resources for every RPC subprocess started by this adapter invocation:

```bash
pi-acp --approve
```

This maps to Pi's per-process `--approve` flag; it does not write a persistent trust decision. Only enable it for projects whose `.pi` resources, skills, packages, and extensions you trust.

### Extension slash commands

Extension-provided slash commands are hidden by default because some depend on Pi's interactive TUI. Enable advertising and invocation for commands that support headless/RPC execution with:

```bash
pi-acp --extension-commands
```

Unsupported extension UI methods may still be cancelled by the adapter. This option does not make TUI-only dashboards render in ACP clients.

### Environment variables

- `PI_ACP_ENABLE_EMBEDDED_CONTEXT=true` advertises ACP `promptCapabilities.embeddedContext` support to the client.
  - Default: unset/any other value means `false`.
  - When disabled, compliant ACP clients should avoid sending embedded `resource` blocks. If they send them anyway, `pi-acp` still degrades gracefully by converting them into plain-text prompt context.
- `PI_ACP_THINK_HOLD_MS` (default `200`): some providers send reasoning after the answer has begun. To keep it in the same thinking block, pi-acp holds the start of the answer until no reasoning has arrived for this many milliseconds (at most 5× this long). `0` turns the hold off.
- `PI_SKIP_VERSION_CHECK=1` (any value) skips the check for a newer pi on npm that runs on every `session/new` (up to ~1 s). `PI_OFFLINE=1` (`true`/`yes`) skips it too. Both are pi's own variables and are passed on to pi, which treats them the same way.

You can add the environment variable in the Zed settings with:

```json
  "agent_servers": {
    "pi": {
      "type": "custom",
      "command": "node",
      "args": ["/path/to/pi-acp/dist/index.js"],
      "env": {
          "PI_ACP_ENABLE_EMBEDDED_CONTEXT": "true",
      }
    }
  }
```

### Slash commands

`pi-acp` supports slash commands:

#### 1) pi commands

`pi-acp` lists the commands pi reports and sends them to pi unchanged; pi expands or runs them exactly as it does in the terminal:

- Prompt templates (`~/.pi/agent/prompts`, `<project>/.pi/prompts`, packages)
- Skill commands as `/skill:skill-name` (hidden from the list when `enableSkillCommands` is `false` in pi settings)
- Extension commands (see [Extensions](#extensions) for what they can show in the ACP client)

The startup info likewise lists the skills and prompt templates pi actually loaded, so project trust and pi settings apply. `PI_CODING_AGENT_DIR` selects the user extensions listed there.

#### 2) Built-in commands

- `/compact [instructions...]` – run pi compaction (optionally with custom instructions)
- `/autocompact on|off|toggle` – toggle automatic compaction
- `/export` – export the current session to HTML in the session `cwd`
- `/session` – show session stats (tokens/messages/cost/session file)
- `/name <name>` – set session display name
- `/queue all|one-at-a-time` – set pi queue mode (unstable feature)
- `/changelog` – print the installed pi changelog (best-effort)
- `/steering` - maps to `pi` Steering Mode, get/set
- `/follow-up` - pats to `pi` Follow-up Mode, get/set

## Mid-turn steering

pi-acp implements the pre-standard `_session/steering` extension method (see
[agent-client-protocol#1261](https://github.com/agentclientprotocol/agent-client-protocol/pull/1261))
and advertises it as `_meta.steering.supported` on `initialize`. While a turn is running, the
message is forwarded to pi's `steer` RPC command and delivered after the current tool calls finish
(`outcome: "injected"`). When idle, it starts an ordinary turn (`startedNewTurn`), or returns
`promptRequired` if the request sets `_meta.steering.idleBehavior: "promptRequired"`.

Other built-in commands:

- `/model` - not implemented (use the model selector UI in Zed)
- `/thinking` - maps to 'mode' selector in Zed
- `/clear` - not implemented (use ACP client 'new' command)

### Extensions

`pi-acp` runs pi in RPC mode, so pi loads the same extensions as in the terminal (from pi settings, `.pi/extensions` and packages) and runs their hooks, tools and commands itself. What the ACP client can show is limited to what pi's RPC mode passes on:

**Note**: This fork keeps extension commands opt-in: they appear in the slash command menu only when `pi-acp` starts with `--extension-commands`. Whatever the client sends is handed to pi, which runs extension commands and expands templates and skills itself.

- **Commands** appear in the slash command menu with an optional arguments field.
- **Tools** an extension registers show as tool calls, like pi's own tools.
- **Messages** an extension sends with `display: true` appear in the chat, including ones sent at session start. `ctx.ui.notify` messages and extension errors appear in the chat too.
- **Dialogs**: `ctx.ui.select` and `ctx.ui.confirm` open a permission-style prompt. `ctx.ui.input` and `ctx.ui.editor` are not supported yet and are cancelled with a message in the chat.
- **Custom UI** (`ctx.ui.custom`, e.g. an interactive picker) is terminal-only: pi's RPC mode returns nothing, so the extension sees it as cancelled. Pass arguments instead when the command accepts them, e.g. `/review uncommitted` rather than `/review`.
- **Status line, widgets, header, footer, terminal title and editor text** are ignored.
- **Runs an extension starts itself** (e.g. `pi.sendUserMessage`) stream into the chat, and prompts you send meanwhile wait for them.
- **Session switches**: after a command that starts, forks or switches sessions (`ctx.newSession`, `ctx.fork`, `ctx.switchSession`), the open thread keeps talking to the session pi moved to. Reloading the thread shows the original conversation again; the new one appears in the session history. Likewise, after `ctx.navigateTree` (moving to another branch of the conversation), the thread shows everything so far, but a reload shows only the current branch.

## Authentication (ACP Registry support)

This agent supports **Terminal Auth** for the [ACP Registry](https://agentclientprotocol.com/get-started/registry).
In Zed, this will show an **Authenticate** banner that launches pi in a terminal.
Launch pi in a terminal for interactive login/setup:

```bash
pi-acp --terminal-login
```

Your ACP client can also invoke this automatically based on the agent's advertised `authMethods`.

## Development

```bash
npm install
npm run dev        # run from src via tsx
npm run build
npm run lint
npm run test
```

Project layout:

- `src/acp/*` – ACP server + translation layer
- `src/pi-rpc/*` – pi subprocess wrapper (RPC protocol)

## Limitations

- No ACP filesystem delegation (`fs/*`) and no ACP terminal delegation (`terminal/*`). pi reads/writes and executes locally.
- Upstream only: MCP servers are accepted in ACP params and stored in session state, but not wired through to pi. This fork hands them to Pi's built-in MCP support instead (see [Changes in this fork](#changes-in-this-fork)); do not install `pi-mcp-adapter` alongside it, since that extension disables the built-in support.
- No ACP `session/close`: pi-acp implements `session/delete` (which also stops the Pi subprocess — see [Changes in this fork](#changes-in-this-fork)) but has no non-destructive way to stop a subprocess while keeping the session. Clients should treat both `session/close` and `session/delete` as optional capabilities.
- Assistant streaming is currently sent as `agent_message_chunk` (no separate thought stream).
- Queue is implemented client-side and should work like pi's `one-at-a-time`
- ~~ACP clients don't yet suport session history, but ACP sessions from `pi-acp` can be `/resume`d in pi directly~~

## License

MIT (see [LICENSE](LICENSE)).
