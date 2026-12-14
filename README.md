<div align="center">

# bonfire

<img src="./docs/banner.jpg" alt="bonfire — a local-first AI coding assistant for the terminal" width="820" />

# Your code. Your model. Your machine.

**A terminal coding assistant that runs against any local model.**

No keys. No meters. No data leaks. Just you and the box you trust.

</div>

---

## What makes bonfire different

There's no shortage of terminal coding assistants. Here's what bonfire does that the others don't.

### Local-first, by default

The model lives on a machine **you control** — your laptop, your homelab, a friend's GPU rig. bonfire is just the CLI that talks to it.

- No API keys to leak.
- No tokens to budget.
- No "we may use your data to improve our models."

### Bring your own model

[Ollama](https://ollama.com), [llama.cpp](https://github.com/ggml-org/llama.cpp), or **any OpenAI-compatible API** (Google Gemini, NVIDIA NIM, OpenAI, custom endpoints). `qwen3.6:latest`, `llama3.3`, `deepseek-coder-v2`, `gpt-4o-mini` — whatever fits your hardware and your taste.

### Codemap — your repo as a tree of summaries

Other assistants either grep blindly (and choke on a big monorepo) or stand up a vector DB you have to babysit.

bonfire takes a third path: it walks your repo **once**, asks the model for a one-line summary of every file and directory, and stores the result as JSON in `.bonfire/codemap.json`. The model then navigates that tree like a filesystem — reading **summaries**, not source — until it finds what it's looking for.

```
> /codemap
codemap · 247 files · 38 dirs · 285/285 summarized · 142 KB indexed

> where do we handle session deletion?
[bonfire] navigate(".")
  ↳ src/         — TypeScript source for the bonfire CLI
[bonfire] navigate("src")
  ↳ session/     — JSON session persistence in .bonfire/sessions
[bonfire] read_file("src/session/storage.ts")
  ↳ deleteSession(root, id) at line 41

  Sessions are deleted via deleteSession() in src/session/storage.ts:41,
  which unlinks .bonfire/sessions/<id>.json after verifying it exists.
```

**Three tool calls. Zero greps.** The cache invalidates per-file on `mtime` so it stays current as you edit. Directory summaries auto-invalidate when any descendant file is modified after the summary was written. No embeddings, no vector DB, no daemon, no cloud round-trips.

`.gitignore` is honoured with full glob semantics (`*.log`, `**/generated/**`, `!keep.log`, anchored `/root-only`). Symlinks are skipped to avoid cycles and out-of-repo escapes.

The first build does read every file — but you only run it once per repo, the result is cached on disk, and `/codemap rebuild` is the only way to redo it. The build checkpoints to disk every 25 summaries, so a crash mid-pass picks up where it left off. A failed summary leaves the node un-summarized so the next build retries it instead of caching a fake. Works comfortably on repos with thousands of files; very large monorepos (tens of thousands) will benefit from running `/codemap build` over a coffee break or bumping `codemap.concurrency` if you're driving a remote API.

### Sessions — pick up tomorrow where you left off

Every conversation auto-saves to `.bonfire/sessions/<id>.json` after each turn. List them, share them, diff them, resume them.

```
> /sessions list
Sessions (3):
▸ a3f1c8d92b4e  2 hours ago   12 turns · ollama    · "refactor the auth flow"
  4d8e2f1a7b9c  yesterday     8 turns  · ollama    · "fix the failing test"
  92c1f0e8a4b7  2 days ago    24 turns · llama.cpp · "build codemap navigation"

> /sessions load 4d8e
Loaded session 4d8e2f1a7b9c · 8 messages · cwd: /work/api
```

No SaaS account. No "your history will be cleared in 30 days." Just JSON files on your disk, gitignored by default.

---

## Three ways to run it

bonfire is just a CLI. The model lives wherever you put it. Pick the topology that fits your hardware:

### 1. Self-contained on your laptop

```
[ laptop ]  bonfire  ──  ollama  ──  qwen3.6:latest (local GPU)
```

Works offline. Take it on a plane. Best for M-series Macs, gaming laptops, anything with ≥ 8 GB VRAM.

### 2. Laptop + your homelab

```
[ laptop ]  bonfire  ───→  homelab.local:11434  ──  qwen3.6:latest (24 GB box)
```

Type on the machine you like. Run the **model** on whichever box has the GPU. Set `OLLAMA_BASE_URL=http://homelab.local:11434/api` and you're done.

Best for: Mac mini cluster, the 4090 in the closet, the old gaming PC you stopped using.

### 3. Remote APIs (cloud / edge)

```
[ laptop ]  bonfire  ──→  Google Gemini / OpenAI / NVIDIA NIM / any OpenAI-compatible API
```

Connect to any OpenAI-compatible API endpoint. Great for when you're traveling, don't have a GPU, or want to use a specific cloud model.

### 4. Shared rig with friends

```
laptop A   bonfire ─┐
laptop B   bonfire ─┼──→  llama-server (shared, API-key gated)
laptop C   bonfire ─┘
```

One person hosts a serious model. Everyone else points their bonfire at it. Same shape works for any OpenAI-compatible cloud endpoint when you're traveling.

Best for: small teams, study groups, family GPU.

**Cross-platform.** macOS, Linux, Windows (Terminal / PowerShell). Git Bash / MSYS users prefix with `winpty bonfire`.

---

## Quick start

```bash
npm install -g @praneethtss/bonfire
bonfire
```

On first run, bonfire will guide you through a quick setup. Choose your provider (ollama, llama.cpp, or remote), and you're ready to go.

### Run the latest local checkout from any directory

After cloning the repo, run these once **inside the checkout**:

```bash
npm install
npm run link:local
```

Then run `bonfire` from any terminal directory. The global command points to
this checkout and loads its current source, so restarting Bonfire picks up
saved source changes without rebuilding or changing directories. An already
running session is not hot-reloaded. Keep the checkout and its dependencies
installed; run `npm install` again when dependencies change.

The launcher preserves your working directory for coding operations,
`bonfire.config.json`, and `.bonfire/llama.cpp/`. Model weights are shared:
put them in `<Bonfire checkout>/local-models/`, regardless of where you run
`bonfire`.

Published npm installs still run the compiled build. Installing the published
package globally again replaces the local link; rerun `npm run link:local`
inside the checkout to restore it. No automatic Git pulls or package updates
are performed.

### Using Ollama (recommended for Mac/Linux)

```bash
ollama pull qwen3.6:latest
bonfire
```

### Using llama.cpp (full control)

```bash
.\llama-server.exe --jinja -m .\qwen3.6.gguf -c 8192 -ngl 99
bonfire
```

> The `--jinja` flag is **mandatory** for tool calling. Without it, bonfire's tool calls won't reach the model.

### Using an OpenAI-compatible API (Google Gemini, OpenAI, NVIDIA NIM, etc.)

```bash
bonfire
# Select "remote" when prompted
# Enter your API endpoint and key
```

Or configure manually in your config file (see below).

### Scrolling while a reply streams

Long replies use a bounded live preview of the latest lines to avoid clearing
the terminal's scrollback on every update. Scroll normally using your terminal.
The complete Markdown-formatted reply is written to scrollback when it finishes
(or reaches a tool boundary or is canceled); no generated text is discarded.
See [the terminal scrolling spec](docs/terminal-streaming-scroll-spec.md).

### Try these first

- `list the files in src` — feel for navigation
- `/codemap build` — kick off the first summarization pass (slow once; it reads every file)
- `read README.md and summarize what this project does`
- `/help` — every slash command at a glance

### Choose a local GGUF model

Bonfire discovers GGUF files placed directly in `<Bonfire installation>/local-models/`,
not the terminal's current directory. For a cloned repo, use the folder beside
Bonfire's `package.json`. Run `/models`, use **Up/Down** to choose a
model, and press **Enter** to load it (**Esc** cancels).

Bonfire automatically finds llama-server using your configured path, PATH,
the project-local installation, the model folder, or direct `llama-*` folders
in your Downloads directory. A discovered executable is saved in the project's
config. You can also set it explicitly in `bonfire.config.json`:

```json
{
  "provider": {
    "llama.cpp": {
      "serverPath": "C:\\path\\to\\llama-server.exe",
      "baseURL": "http://127.0.0.1:8081/v1"
    }
  }
}
```

If no executable is available, guided setup asks whether to continue without
configuration, configure an existing executable, or install an official
llama.cpp release into `<project>/.bonfire/llama.cpp/`. This prompt also appears
at startup when the active provider is llama.cpp, and after switching to that
provider in `/reconfigure`. Ollama and remote-provider startup is unaffected.

Installation recommends a CUDA build when the NVIDIA driver reports a
compatible CUDA version, otherwise CPU (or native Metal on Apple Silicon).
You can choose CPU instead of CUDA. CUDA runtime libraries are included.
Setup prefers compatible stable binaries. If only official prerelease
binaries are available, it clearly labels them **PRERELEASE** before asking
for confirmation. Downloads are SHA-256 checked, the executable is tested with
`--version`, and the selected version is pinned rather than silently updated.
Unsupported platforms can configure an existing executable. Linux prebuilt
binaries target Ubuntu and may not work on every distribution.

No models are downloaded. Your GGUF files remain in the shared installation
`local-models/` folder. Project config and server installations remain project-local.
You can still bypass the keyboard picker with:
`/models 1` (or `/models <model-id>`).
Bonfire starts its own llama.cpp server with `--jinja`, waits for readiness, and
uses the chosen model for later requests. It stops only servers it started;
if the configured port is already in use, stop that server yourself or choose
another port in `baseURL`. Managed servers are stopped when Bonfire exits.
Model selection is saved in the project-level `bonfire.config.json`. The
`local-models/` directory is gitignored because model files are large.

Run `npm run test:models` for model discovery, keyboard interaction, guided
setup, download verification, process lifecycle tests, and coverage. It enforces
minimum coverage of 85% lines, 80% statements, 70% branches, and 75% functions.
The HTML report is written to `.bonfire/test-coverage/index.html`.

---

## Configuration

### Config Location

Configuration is layered — later layers win, and each is optional:

1. **Built-in defaults**
2. **Global config** — `~/.config/bonfire/config.json` (Linux/macOS) or `%APPDATA%/bonfire/config.json` (Windows)
3. **Project config** — `bonfire.config.json` in the directory you launched bonfire from

The global file travels with you; drop a `bonfire.config.json` in a repo when that repo needs a different model, a bigger context window, or its own MCP servers. Merging is deep, so a project file that only sets `context.maxTokens` keeps every other global setting intact.

### Quick Reconfigure

Change your provider anytime with:

```bash
/reconfigure
```

This opens an interactive TUI to change:
- Provider (ollama, llama.cpp, remote)
- Base URL
- Model
- API key
- Custom headers (for APIs like Google Gemini)

### View Current Config

```bash
/config
```

### Full Config File

Edit `config.json` at the path above directly, or use `/reconfigure` for the interactive flow. Everything is optional.

```json
{
  "provider": {
    "active": "remote",
    "ollama": {
      "baseURL": "http://127.0.0.1:11434/api",
      "model": "qwen3.6:latest"
    },
    "llama.cpp": {
      "baseURL": "http://127.0.0.1:8080/v1",
      "model": "unsloth/Qwen3.6-35B-A3B"
    },
    "remote": {
      "baseURL": "https://api.openai.com/v1",
      "model": "gpt-4o-mini",
      "apiKey": "",
      "headers": { "X-Trace": "${TRACE_ID}" }
    }
  },

  "systemPrompt": "Always reply in haiku.",
  "systemPromptMode": "append",

  "security": {
    "shell": {
      "requireApproval": true,
      "allowedCommands": ["^git status$", "^npm test$"],
      "deniedCommands": ["^curl\\s"],
      "timeoutMs": 60000
    },
    "mcpRequireApproval": false,
    "fetch": {
      "allowPrivateNetwork": false,
      "requireApproval": false
    }
  },

  "codemap": {
    "concurrency": 3
  },

  "context": {
    "maxTokens": 8192,
    "compactThreshold": 0.75,
    "autoCompact": true
  },

  "ui": {
    "theme": "default"
  },

  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    }
  }
}
```

`${ENV_VAR}` references inside any provider field, MCP env, or MCP headers are expanded at startup. Bump `codemap.concurrency` if you're driving a fast remote API — a local Ollama is fine at the default 3.

Bonfire includes the configured provider and model ID in the system prompt so the assistant can describe its setup accurately. A model ID is only the name sent to the endpoint; it does not prove which model weights or service actually answered. For local or OpenAI-compatible endpoints, verify the server and its loaded model independently.

#### Context window

`context.maxTokens` should match what your model server is actually serving — `--ctx-size` for `llama-server`, `num_ctx` for Ollama. bonfire estimates how much of that window the conversation is using, shows it in the status bar, and compacts history automatically once usage crosses `compactThreshold`. Compaction is mechanical, not model-driven: it shortens old tool output first, then drops whole turns from the top, always cutting at a user message so a tool result never loses the call that produced it. No extra model round-trip, no new failure mode. Set `autoCompact: false` if you'd rather run `/compact` by hand.

#### Themes

`ui.theme` picks one of four presets — `default` (blue accent, cyan tools), `ember` (magenta, warmer), `forest` (green), `mono` (grayscale except errors). Switch at any time with `/theme <name>`: it applies immediately and is written back to your global config.

Every preset uses only the 16 ANSI colour names, never hex, so bonfire inherits your terminal's palette instead of fighting it — a solarized or gruvbox terminal gets a solarized or gruvbox bonfire for free. Semantic colours stay put across presets: green means good and red means destructive in all of them, because an approval prompt is the wrong place to get decorative.

#### Outbound fetches

`fetch_url` refuses private, loopback, link-local and cloud-metadata addresses by default, and re-checks every redirect hop — a public hostname pointing at `127.0.0.1` or `169.254.169.254` is caught because the guard resolves DNS rather than pattern-matching the URL. Set `security.fetch.allowPrivateNetwork: true` if you genuinely need to reach a service on your LAN, and `requireApproval: true` to be prompted before every fetch.

### Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `BONFIRE_PROVIDER` | `ollama` | `ollama`, `llama.cpp`, or `remote` |
| `BONFIRE_MODEL` | provider-specific | Model id (Ollama tag, or label for llama.cpp) |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434/api` | Ollama host |
| `LLAMACPP_BASE_URL` | `http://127.0.0.1:8080/v1` | `llama-server` endpoint |
| `LLAMACPP_API_KEY` | — | Optional bearer token |
| `REMOTE_BASE_URL` | `https://api.openai.com/v1` | Remote API endpoint |
| `REMOTE_API_KEY` | — | Remote API key |
| `BONFIRE_DEBUG` | — | `1` to log every HTTP request (auth headers redacted) |
| `BONFIRE_DISABLE_BUILTINS` | — | `1` to run with only MCP tools |
| `BONFIRE_RG` | `rg` on `PATH` | Path to a ripgrep binary used by `search` |
| `BONFIRE_NO_RG` | — | `1` to always use the built-in JS search |

---

## Memory

bonfire keeps short notes across sessions and adds them to the system prompt:

- **Repo memory** in `<repo>/.bonfire/memory/` — project facts, conventions, commands.
- **User memory** in `memory/` next to your bonfire config file — personal preferences for every repo.

The model saves, reads and forgets notes with the `memory` tool (shown as Remember / Recall / Forget). You can add notes yourself with `/remember <note>` (`--user` for user memory) or by typing `# <note>`, and list them with `/memory`. Set `"memory": false` in the config to turn it off.

bonfire also reads project instructions from `BONFIRE.md`, `AGENTS.md`, `CLAUDE.md` and `BONFIRE.local.md` in the repo root.

### Long conversations

When the context fills up, bonfire first clears old tool outputs, then replaces older turns with a model-written summary that pins your original request (`context.summarize`, default `true`; set it to `false` to drop old turns instead). Tool output is capped relative to the model's context window (15%, at least 4,000 characters) keeping the head and tail, the prompt-size estimate is corrected from real token usage, tool calls run in parallel, and a loop guard stops the agent if it repeats the same tool call.

---

## Customise it: system prompt + skills

bonfire reads two kinds of markdown from your home directory and your repo, **with no config at all**:

```
# Global (OS-specific location - see below)
~/.config/bonfire/system.md         # Linux/macOS
~/.config/bonfire/skills/<name>.md  # Linux/macOS
%APPDATA%/bonfire/system.md         # Windows
%APPDATA%/bonfire/skills/<name>.md # Windows

# Project (in your repo)
.bonfire/system.md           # project system prompt
.bonfire/skills/<name>.md    # project skills
```

**System prompts** are *appended* to bonfire's built-in prompt. Use them to teach the model about conventions that aren't obvious from the code:

```bash
mkdir -p .bonfire
cat > .bonfire/system.md <<'EOF'
This project uses Bun. Prefer `bun test` over `npm test`.
Treat src/legacy/ as read-only — never edit those files.
EOF
```

Run `/system` inside bonfire to see the assembled prompt.
Set `"systemPromptMode": "replace"` in config if you want to fully replace the built-in.

**Skills** are markdown files the model loads *on demand*. Each has YAML frontmatter and a body:

```markdown
---
name: api-endpoint
description: Add a new HTTP endpoint following project conventions
---

To add a new endpoint:
1. Add the route to `src/server/routes.ts`.
2. Add a handler in `src/handlers/`.
3. Add a contract test in `tests/api/`.
4. Run `bun test` to confirm.
```

At startup bonfire scans both skill directories and tells the model: *"these skills exist, here's their description, call `load_skill(name)` if a request matches."* The body only enters the context when the model asks for it — so you can ship 50 skills without bloating every prompt.

Type these inside the bonfire TUI:

```
/init                          scaffold .bonfire/system.md + .bonfire/skills/example.md
/skills                        list available skills
/skills show api-endpoint      print a skill's body
/skills reload                 re-scan after editing
```

---

## Slash commands

| Command | Effect |
| --- | --- |
| `/help` | Show every command (or type `/` for autocomplete) |
| `/init` | Scaffold `.bonfire/system.md` + an example skill |
| `/system` | Show the effective system prompt (base + overrides + skills) |
| `/skills` | List available skills |
| `/skills show <name>` | Print a skill body |
| `/skills reload` | Re-scan skill directories |
| `/codemap` | Codemap stats — files, dirs, summarized count |
| `/codemap build` | Summarize every file (slow once, then cached) |
| `/codemap rebuild` | Wipe cache and re-summarize from scratch |
| `/sessions` | List saved sessions |
| `/sessions new` | Start a fresh conversation |
| `/sessions load <id>` | Resume a session — full ID or any unique prefix |
| `/sessions save` | Force-save the active session |
| `/sessions delete <id>` | Remove a session — full ID or any unique prefix |
| `/context` | Show context-window usage for the live conversation |
| `/compact` | Reclaim context now — trims old tool output, then summarises old turns (keeping your original request) |
| `/memory` | Show repo and user memory notes |
| `/remember [--user] <note>` | Save a note to repo memory (or user memory with `--user`) |
| `# <note>` | Quick-save a note to repo memory |
| `/tools` | List every tool the model can call, built-in and MCP |
| `/theme` | List colour themes |
| `/theme <name>` | Switch theme — applies instantly, saved to your config |
| `/dirs` | Show the filesystem allowlist |
| `/add-dir <path>` | Grant access to a sibling project |
| `/config` | Show current configuration |
| `/reconfigure` | Interactive reconfiguration TUI |
| `/models` | Choose a local GGUF with arrow keys; guided llama.cpp setup if needed |
| `/exit`, `/quit`, `esc` | Leave |

During an approval prompt: pick an option with ↑/↓ + Enter or its number, or press `y` = yes, `n` = no, `a` = always for the rest of the session. `a` works for shell commands, file edits and MCP tool calls alike; `/sessions new` clears everything you've remembered.

Tip: type `/` at any time to see a dropdown of every command — Tab completes, ↑/↓ moves the selection, Enter executes selected command.

---

## Other things bonfire does well

**Diff-preview approvals.** Every `write_file` and `edit_file` shows a coloured unified diff and waits for `y` / `n` before touching disk. Same for `shell` — every command needs your green-light, with `a` for "always for this session." A hardcoded refusal list catches `rm -rf /`, fork bombs, `mkfs`, and friends *even after approval*.

> **On the deny-list.** It is a backstop, not a sandbox. Pattern matching on a command string cannot be complete — the same destructive action can be spelled with variable expansion, a base64 pipe, an alias, or a script file, and the list will not see it. The approval prompt is the real control: read the command before you press `y`, and treat `a` ("always") as a decision you are making for the rest of the session. If you need a genuine boundary, run bonfire against a model you trust in a container or VM.

**Streaming everything.** Text and tool arguments stream as they're generated. No 30-second blank stares.

**Multiline prompts.** `Shift+Enter` (modern terminals — kitty, Ghostty, WezTerm, recent iTerm2), `Alt+Enter`, or `Ctrl+J` inserts a newline. Plain Enter submits.

**Smart paste.** Bracketed paste mode is enabled at startup, so multi-line pastes never submit mid-block. A *huge* paste — multi-line, or longer than ~200 chars — is redacted in the input as `[Pasted #1 (35 lines, 1234 chars)]` rather than flooding the prompt with the literal content. The real text is held aside and substituted back in when you hit Enter.

**MCP-native.** Plug in any [Model Context Protocol](https://modelcontextprotocol.io) server — stdio or Streamable HTTP. Each server's tools land namespaced as `<server>__<tool>`.

**Custom system prompt.** Drop a `~/.config/bonfire/system.md` (Linux/macOS) or `%APPDATA%/bonfire/system.md` (Windows) for a global override, or `.bonfire/system.md` for a project-level one. Appended to the built-in prompt by default; flip `systemPromptMode: "replace"` for full control.

**`/tools`.** See exactly what the model has access to, built-ins and MCP alike.

**Status line that knows what it's doing.** "Skimming bytes…" while it reads. "Pacing the codemap…" while it navigates. "Summoning the shell…" while it runs a command. Beats staring at "thinking…" for the 20th time.

**Context meter.** The status line shows how much of the model's window the conversation is using. Cross the threshold and bonfire compacts history itself, telling you what it dropped — a long session on an 8K local model no longer ends in a wall of provider errors.

**Filesystem allowlist.** All file tools refuse paths outside the allowed set. Symlinks inside an allowed dir can't escape it (realpath-checked). `/add-dir <path>` to extend.

**Lightweight.** A single minified Node CLI bundle (~65 KB). No Docker, no Electron, no daemons. Runtime deps are installed by npm alongside it.

---

## Built-in tools

| Tool | What it does |
| --- | --- |
| `navigate` | Walk the codemap with one-line summaries |
| `search` | Regex search across the repo — gitignore-aware, skips binaries, same on every OS |
| `read_file` | Read a file from an allowed directory — large files truncate; `offset`/`limit` page by line |
| `write_file` | Create / overwrite — **diff-approval gated** |
| `edit_file` | Exact-string replace — **diff-approval gated** |
| `list_dir` | Directory listing, capped at 1000 entries |
| `shell` | Run a shell command — **approval gated, deny-list applied** |
| `fetch_url` | Fetch an http(s) URL — **SSRF-guarded**, HTML stripped to text, 200 KB cap, 30 s timeout |
| `load_skill` | Load a named skill's full instructions on demand |

---

## MCP servers

bonfire speaks both stdio (local processes) and Streamable HTTP (remote servers, per the [MCP spec](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports#streamable-http)). `${ENV_VAR}` references are expanded at startup.

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    },
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_TOKEN}" }
    },
    "remote-docs": {
      "type": "streamable-http",
      "url": "https://mcp.company.com/docs",
      "headers": { "Authorization": "Bearer ${DOCS_MCP_TOKEN}" }
    }
  }
}
```

Tools land namespaced as `<server>__<tool>`. A failing server doesn't block the others. On Windows, bare commands like `npx` / `uvx` are auto-resolved to their `.cmd` shims.

---

## Models that work

Anything trained for tool calling:

| Model | Tool calling | Notes |
| --- | --- | --- |
| `qwen3.6:latest` | yes | **Recommended.** Strong tool calling, good code reasoning. |
| earlier qwen / `qwen3-coder` | yes | Solid fallback if you can't pull 3.6 |
| `llama3.3` / `llama3.1` | yes | Good general coding |
| `hermes3:8b` | yes | Fast, lightweight |
| `llama3-groq-tool-use:8b` | yes | Specifically tuned for tool calling |
| `deepseek-coder-v2` | varies | Check the specific revision |
| `gemma3` / `gemma2` | no | Not tool-tuned |
| `gpt-4o-mini` (remote) | yes | Cloud option |
| `gemini-2.0-flash-exp` (remote) | yes | Google Gemini via OpenAI compat |

For llama.cpp, tool calling requires `llama-server --jinja`.

---

## Roadmap

- [x] Codemap navigation (BFS walk, real `.gitignore` globs, symlink-safe)
- [x] Session persistence + prefix lookup
- [x] Slash-command autocomplete
- [x] Multiline input (Shift+Enter on modern terminals; Alt+Enter / Ctrl+J everywhere) + paste redaction
- [x] Shell approval + hardcoded deny-list + configurable timeout
- [x] Skills support — drop-in `~/.config/bonfire/skills/<name>.md` (Linux/macOS) / `%APPDATA%/bonfire/skills/<name>.md` (Windows)
- [x] Configurable system prompt — `~/.config/bonfire/system.md` / `%APPDATA%/bonfire/system.md` + project override
- [x] OS config directory (not project-level)
- [x] Interactive reconfigure TUI (`/reconfigure`) handling first-run + remote provider
- [x] Remote provider (any OpenAI-compatible API)
- [x] Custom headers + `${ENV}` expansion across provider config
- [x] Configurable codemap concurrency + mid-build checkpointing
- [x] Project-level `bonfire.config.json` layered over the global config
- [x] Context-window budgeting + automatic compaction (`/context`, `/compact`)
- [x] Native cross-platform `search` tool (no shelling out to grep/findstr)
- [x] SSRF guard on `fetch_url`, redirect hops included
- [x] Retry with backoff on transient provider failures
- [ ] Editable diffs (`y` / `n` / `e` opens the patch in `$EDITOR`)
- [ ] Side-by-side model race mode
- [ ] Local RAG tool via a small embedding model
- [ ] First-run benchmark (tokens/sec per installed model)
- [ ] Auto-verify loop — typecheck/test after each edit, feed failures back

---

## Contributing

Issues and small PRs welcome. The codebase is intentionally minimal — favour clarity over cleverness.

```
src/
  config.ts            # layered loader: defaults + OS config dir + project bonfire.config.json
  agent/
    index.ts           # runAgent, initMcp, listTools
    context.ts         # token budgeting + mechanical history compaction
    retry.ts           # backoff for transient provider failures
    provider.ts        # lazy provider, debug fetch with header redaction
    stream.ts          # typed normalizer for AI SDK fullStream events
    system-prompt.ts   # 3-layer prompt: built-in + global bonfire dir + .bonfire/system.md
    error-format.ts    # single source of truth for provider error messages
  tools/
    safe-path.ts       # realpath-aware allowlist (closes symlink escapes)
    approval.ts        # tri-state yes/no/always handler
    remembered.ts      # session-scoped "always allow" store, shared by every gate
    shell-policy.ts    # hardcoded deny-list + per-config allow/deny patterns
    net-guard.ts       # SSRF guard: resolves hostnames, blocks private ranges
    search-tool.ts     # gitignore-aware regex search
    file-tools.ts, shell-tool.ts, navigate-tool.ts, fetch-tool.ts
  mcp/
    index.ts, stdio.ts, http.ts, windows.ts
  session/
    index.ts, storage.ts, meta.ts
  skills/
    loader.ts          # scans global bonfire dir + .bonfire/skills, parses frontmatter
    tool.ts            # load_skill tool — model calls this on demand
  codemap/
    walk.ts            # iterative BFS, lstat-based, builds skeleton tree
    summarize.ts       # bottom-up LLM pass, retry-on-fail, per-ext sampling
    store.ts           # JSON cache + in-process memoization
    ignore.ts          # gitignore-pkg-backed matcher + curated defaults
    index.ts, types.ts
  providers/
    index.ts, ollama.ts, llamacpp.ts, remote.ts, types.ts
  cli/
    bin.tsx            # entry: TTY check, MCP boot, banner, render <App firstRun=…/>, signals
    App.tsx            # single-column layout + first-run hand-off into <ReconfigurePrompt/>
    theme.ts           # presets + live theme object — the one place colour is decided
    components/        # Banner, Transcript, ToolLine, ResultLine, DiffPreview,
                       # ApprovalPrompt, ModifiedFilesPanel, StatusBar,
                       # MultilineInput, CommandSuggestions, PromptBar,
                       # ReconfigurePrompt (handles both first-run + /reconfigure)
    hooks/             # useAgentStream, useApproval, useProvider,
                       # useThinkingPhrase, useElapsed
    commands/          # slash-command registry
```

---

## License

MIT