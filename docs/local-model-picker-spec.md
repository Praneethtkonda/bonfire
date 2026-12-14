# Local GGUF model picker and local launch — feature spec

## Status

Implemented. `/models` opens an arrow-key picker for direct-child GGUF files,
offers guided llama.cpp setup, and starts a selected model with a
Bonfire-managed server. See the README for usage.

## Launching the current checkout

- After `npm install`, run `npm run link:local` once inside the checkout.
  This uses npm's global command linking rather than editing shell profiles.
- Thereafter, `bonfire` can be run from any terminal directory and points to
  the linked checkout instead of an older globally installed package.
- The launcher runs `src/cli/bin.tsx` through the checkout's tsx dependency
  when source is present. Each restart loads current saved source; it does
  not require a rebuild and does not hot-reload an active session.
- Published packages omit source and run `dist/cli/bin.js` instead.
- Missing source-runtime dependencies or entry points produce explicit errors,
  never silently run an outdated build.
- Preserve the caller's working directory for coding, project config, and
  llama.cpp installations. Models are shared from `<Bonfire installation>/local-models/`;
  launching from another project reuses the same checkout's model folder.
- Linking replaces the global command for this package. A later global npm
  installation can replace the link; rerun `npm run link:local` to restore it.
- The checkout must remain at its linked location with dependencies installed.
  No automatic source downloads, Git pulls, or global package updates occur.
- Tests cover source preference, saved changes on restart, published-build
  fallback, caller working directory, and explicit failures.

## Behavior before this feature

Before implementation, the codebase had no local GGUF discovery or model
switching:

- The slash-command registry is in `src/cli/commands/index.ts`. It has no
  model-list or model-switch command.
- `/reconfigure` opens the generic provider configuration flow. Its model field
  is text input; it does not search for model files.
- `src/providers/llamacpp.ts` creates an OpenAI-compatible client for an
  already-running llama.cpp endpoint. It does not start or stop a server.
- No source code scans a `local-models/` directory or discovers `.gguf` files.
- The current llama.cpp server must be launched separately by the user.

Relevant implementation: `src/cli/commands/`, `src/cli/components/ReconfigurePrompt.tsx`,
`src/providers/llamacpp.ts`, `src/config.ts`, and `README.md`.

## Goal

Allow a Bonfire user to choose a downloaded GGUF model from a slash command.
Bonfire starts that model using a local `llama-server`, connects its llama.cpp
provider to the server, and uses it for subsequent requests.

The supported backend is llama.cpp. Bonfire can install official prebuilt
llama.cpp binaries with confirmation. It does not download models or promise
compatibility with every GGUF file or hardware configuration.

## User experience

Command: `/models`.

1. The user places one or more `.gguf` files in `local-models/` under the
   Bonfire installation/checkout root (beside its `package.json`).
2. The user runs `/models`.
3. Bonfire lists discovered models by filename, size, and configured status.
4. The user selects with Up/Down and Enter; Esc cancels without loading a model.
   A long list scrolls to keep the selection visible. Direct commands
   `/models <number>` and `/models <model-id>` remain supported.
5. On selection, Bonfire validates the file and llama-server configuration,
   starts the selected model, waits for the endpoint to become ready, then
   switches the active provider to that endpoint/model ID.
6. Bonfire reports success only after the server is ready and the provider
   configuration has been updated. Startup or health-check failure is shown
   explicitly and leaves the previous working configuration intact. When
   possible, the previous managed model is restarted after a failed switch.
7. `/models` can be run again to switch models. It explains how to add GGUF
   files and offers guided setup if the llama-server executable cannot be found.

If there are no models, show an actionable empty state with the expected folder
and extension. Do not silently fall back to another provider/model.

## Model directory and discovery

- Default scan directory: `<Bonfire installation root>/local-models/`, resolved
  from Bonfire's source module or bundled entry, never the terminal's directory.
- Recognize regular files with a case-insensitive `.gguf` extension.
- Initially scan only the directory's direct children; do not recursively walk
  arbitrary folders.
- Ignore directories, symlinks, partial files, and unrelated extensions.
- Sort entries deterministically by filename.
- Display the model filename and, when practical, file size. Do not load model
  contents into memory to build the list.
- Handle an absent directory as an empty list, create it automatically, and
  show its resolved location.
- Keep large model files out of version control; `local-models/` is gitignored.

One installation shares its model directory across all caller projects.
Configurable search paths and automatic copying of existing weights are out of scope.

## llama.cpp server configuration and lifecycle

The llama.cpp provider currently connects to `baseURL` and supplies a configured
`model` ID. For Bonfire to load model files itself, it also needs an explicit
path to `llama-server` and a controlled child-process lifecycle.

### Executable

- Support `provider["llama.cpp"].serverPath` and `LLAMACPP_SERVER_PATH`.
- When unset, search PATH, `.bonfire/llama.cpp/`, `local-models/`, versioned
  project installation directories, and direct `llama-*` directories in Downloads.
- Persist automatically discovered paths in project config. Resolve relative
  configured paths from the launch directory, not the process executable.
- Allow an absolute executable path, including Windows `.exe` paths.
- The server executable is not assumed to be beside the model file.
- If it cannot be resolved or started, report the exact actionable error and
  keep the current server/provider intact.

### Guided installation

- At startup, offer setup only when the active provider is llama.cpp. Also
  check after `/reconfigure` selects llama.cpp and before `/models` loads a model.
  Ollama and remote startup never require this setup.
- If no executable is found, ask whether to continue without configuration.
  Offer continuing, configuring an existing executable, or automatic installation.
  Continuing never pretends a model was loaded.
- Use the official `ggml-org/llama.cpp` GitHub releases API. Prefer a compatible
  stable binary release. When only prereleases have binaries, clearly label
  PRERELEASE and require explicit installation confirmation.
- Recommend a CUDA version no newer than the NVIDIA driver's reported CUDA
  capability; download its corresponding runtime archive too. Offer CPU as an
  alternative. Apple Silicon uses native Metal. Other supported PCs default
  to CPU; unsupported platforms can configure an existing executable.
- Install under `<launch directory>/.bonfire/llama.cpp/<tag>-<backend>/`.
  Keep the version pinned; never silently update or overwrite an existing install.
- Display the release, backend, and size before confirmation. Confirmation
  authorizes download, extraction, and an executable `--version` check.
- Verify each archive's official SHA-256 and expected size before extraction.
  Reject missing checksums, paths outside the extraction root, and unsafe links.
  Stop on download/extraction/runtime errors and show their cause.
- Stage the installation, clean up temporary files on failure/cancellation,
  and save serverPath only after executable verification succeeds.
- No model download and no global software installation.
- Windows x64/ARM64, macOS x64/ARM64, and Linux x64/ARM64 are supported when
  compatible binaries exist. Linux release binaries target Ubuntu; other
  distributions may need a manual source build.

### Launch command

The initial launch should follow the established command shape:

```text
llama-server -m <selected-gguf>
  --host 127.0.0.1
  --port <configured-port>
  --jinja
  --alias <stable-model-id>
```

The default port should be derived from the configured llama.cpp `baseURL`
(currently commonly `8081` in the user's setup, and `8080` in the built-in
default), rather than hardcoded to one of them. Preserve the existing
`--jinja` requirement for tool calling.

Do not hardcode aggressive GPU offload, context, or memory-cache flags such as
`-ngl 99`, `-c 16384`, or `-ctk q8_0`; those vary with the user's hardware and
model. Additional server arguments can be configurable in a later or
implementation-specific setting.

Use argument arrays / a process API rather than concatenating an untrusted
filename into a shell command. Resolve the selected model to a canonical path
inside the configured model directory before launch.

### Process ownership and switching

- Track the child process started by this Bonfire instance, its selected model,
  endpoint, and exit/error state.
- On model switch, stop the Bonfire-managed old process before reusing its
  configured port, start and health-check the replacement, and attempt to
  restore the old model if startup or persistence fails.
- Never terminate a server that Bonfire did not start. If the target port is
  already occupied by an external server, report the conflict and offer
  guidance; do not kill or silently take over that process.
- Use a readiness check with a bounded timeout. A listening TCP port alone may
  not mean the model finished loading; use an appropriate llama.cpp health/API
  endpoint.
- Stop the Bonfire-managed child cleanly on application exit. Handle startup
  failures, early child exit, and shutdown signals without leaving an orphan
  process.
- Ensure session history remains associated with the existing Bonfire session.
  Do not claim server-reported model IDs prove which weights are loaded.

## Configuration and provider behavior

On successful selection, update the active llama.cpp configuration:

- `provider.active = "llama.cpp"`
- `provider["llama.cpp"].baseURL` to the managed server URL
- `provider["llama.cpp"].model` to the chosen stable model ID / server alias

Persist the selection in project `bonfire.config.json` while preserving other
project settings. Discovery/setup persists only `serverPath`, without changing
the active provider or copying global headers/credentials. Installed paths are
project-relative. Explicit existing paths keep their config/environment precedence.
Invalidate the config/provider caches so the next request uses the new model.

The provider banner and `/config` show the configured model ID. They
must not imply that this label independently verifies loaded weights.

## Error and edge-case handling

- No `local-models/` directory or no `.gguf` files: show an empty state and
  exact expected path.
- No configured/discoverable llama-server executable: offer guided installation
  or existing-path configuration; never download without confirmation.
- Invalid/unreadable model path: reject before starting a child process.
- Port in use: report the endpoint/port and distinguish an external process
  from a Bonfire-managed one where possible; never kill an external process.
- Server starts but does not become ready: time out, surface useful stderr,
  clean up only the child Bonfire started, and preserve the previous model
  configuration.
- Server exits after activation: subsequent provider errors are surfaced
  through the existing provider error handling.
- Canceling model startup aborts the health check and stops the child process
  Bonfire started.
- The CLI does not dispatch slash commands while a model/tool operation is
  running, so switching cannot invalidate the provider mid-request.

## Security and reliability requirements

- Treat model filenames and paths as untrusted input.
- Do not invoke a shell to launch llama-server.
- Constrain selections to files under the resolved `local-models/` directory;
  reject traversal and symlink escapes.
- Do not terminate arbitrary processes based only on port number or executable
  name. Only stop a child process whose ownership was recorded by this Bonfire
  instance.
- Bound startup/health-check time and capture bounded diagnostic output.
- Do not log secrets from provider headers/API keys.
- Keep process cleanup idempotent and cover Windows shutdown behavior.

## Acceptance criteria

1. `/models` lists only direct-child `.gguf` files in the resolved
   `local-models/` directory, case-insensitively and in stable order.
2. Selecting a model starts the configured llama-server with that model file,
   loopback binding, the configured port, `--jinja`, and a stable alias.
3. Bonfire switches its llama.cpp provider only after successful readiness.
4. `/config`, the banner, and subsequent requests reflect the selected
   provider/model ID.
5. Switching again replaces only a Bonfire-managed server and does not
   terminate an externally started server.
6. Missing executable, invalid model, occupied port, failed readiness, and
   early process exit are reported without success-shaped fallback.
7. Exiting Bonfire cleans up the server process it started, including on
   supported termination signals.
8. Existing manually managed llama.cpp, Ollama, and remote-provider workflows
   continue to work when the model picker is unused.
9. Up/Down, Enter, and Esc select/cancel correctly, including scrolling long lists.
10. A missing executable offers setup; declining never launches a model.
11. Automatic discovery and confirmed installation save the executable path;
    setup alone never switches providers.
12. Stable/prerelease labels, GPU recommendations, runtime dependencies, archive
    verification, installation errors, and cancellation are tested.

## Suggested implementation areas

- `src/config.ts`: server executable setting and validation.
- `src/cli/commands/`: register the `/models` command.
- `src/cli/commands/models.ts`: model list and numbered selection command.
- `src/providers/local-models.ts`: safe file discovery and process
  ownership/readiness/shutdown.
- `src/agent/provider.ts` / provider cache lifecycle: reconnect after a
  successful switch without disrupting active requests.
- `src/cli/bin.tsx`: ensure managed process cleanup on exit and signals.
- `src/cli/App.tsx`: refresh the provider label following selection.
- Model path validation in `src/providers/local-models.ts` constrains model
  selection to the model directory.
- `tests/`: discovery, command, launch arguments, readiness, failed
  startup, switch rollback, external-port conflict, and process cleanup.
- `README.md`, `bonfire.config.example.json`, and `.gitignore`: document setup,
  executable configuration, model storage, and lifecycle.

## Implemented choices and limitations

- Model files are installation-local/shared; the selected provider is project-local.
- A configured executable path takes precedence; otherwise, PATH is searched.
- Startup uses conservative options (`--jinja`, loopback host, configured port,
  model path and alias). Hardware-specific GPU/context/cache flags are not
  added.
- One Bonfire-managed server is active at a time. Bonfire never kills a server
  it did not start.
- Selection is saved to project config.
- `/models` uses a keyboard picker; numbered and model-ID commands remain available.
- Guided installation recommends CUDA based on driver capability, not a
  guarantee of GPU memory/model compatibility. Users can choose CPU.
- Setup can use a configured/discovered server without an Internet connection.
  Downloading an official release requires network access and confirmation.
