import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { access, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import {
  basename,
  delimiter,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path';
import {
  expandEnv,
  loadConfig,
  saveProjectLlamaConfig,
  type LlamaCppProviderConfig,
} from '../config.js';
import { resetProvider } from '../agent/provider.js';
import { bonfireRoot } from './bonfire-root.js';

const MODEL_DIRECTORY = 'local-models';
const DEFAULT_BASE_URL = 'http://127.0.0.1:8080/v1';
const READY_TIMEOUT_MS = 5 * 60_000;
const STOP_TIMEOUT_MS = 5_000;
const STDERR_LIMIT = 8_000;

export interface LocalModel {
  name: string;
  modelId: string;
  path: string;
  size: number;
}

export class LlamaServerNotFoundError extends Error {}

interface ServerLaunch {
  executable: string;
  modelPath: string;
  modelId: string;
  baseURL: string;
  port: number;
}

interface ManagedServer extends ServerLaunch {
  child: ChildProcess;
  stderr: string;
  spawnError?: string;
}

export interface LocalModelRuntime {
  spawn: (
    command: string,
    args: string[],
    options: SpawnOptions,
  ) => ChildProcess;
  fetch: typeof fetch;
  portIsInUse: (port: number) => Promise<boolean>;
  readyTimeoutMs: number;
  stopTimeoutMs: number;
}

const defaultRuntime: LocalModelRuntime = {
  spawn,
  fetch,
  portIsInUse,
  readyTimeoutMs: READY_TIMEOUT_MS,
  stopTimeoutMs: STOP_TIMEOUT_MS,
};

let managedServer: ManagedServer | null = null;
let shuttingDown = false;

export function localModelsDirectory(root: string = bonfireRoot()): string {
  return resolve(root, MODEL_DIRECTORY);
}

export async function discoverLocalModels(root: string = bonfireRoot()): Promise<LocalModel[]> {
  const directory = localModelsDirectory(root);
  await mkdir(directory, { recursive: true });
  const realCwd = await realpath(root);
  const realDirectory = await realpath(directory);
  if (!isWithin(realDirectory, realCwd)) {
    throw new Error(`The local model directory must stay inside the project: ${directory}`);
  }
  const entries = await readdir(directory, { withFileTypes: true });
  const models: LocalModel[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || extname(entry.name).toLowerCase() !== '.gguf') continue;
    const path = resolve(directory, entry.name);
    const realPath = await realpath(path);
    if (!isWithin(realPath, realDirectory)) continue;
    const details = await stat(realPath);
    if (!details.isFile()) continue;
    const modelId = basename(entry.name, extname(entry.name));
    models.push({ name: entry.name, modelId, path: realPath, size: details.size });
  }

  return models.sort((a, b) => a.name.localeCompare(b.name));
}

function isWithin(candidate: string, parent: string): boolean {
  const rel = relative(parent, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export async function findLlamaServer(
  configuredPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): Promise<string> {
  const configured = configuredPath
    ? expandEnv(configuredPath, env)
    : env.LLAMACPP_SERVER_PATH;
  if (configured) {
    const resolved = await executablePath(configured, env, cwd);
    if (resolved) return resolved;
    throw new LlamaServerNotFoundError(`llama-server executable not found at configured path: ${configured}`);
  }

  const fromPath = await executablePath(
    process.platform === 'win32' ? 'llama-server.exe' : 'llama-server',
    env,
    cwd,
  );
  if (fromPath) return fromPath;
  const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  for (const directory of [resolve(cwd, '.bonfire', 'llama.cpp'), localModelsDirectory()]) {
    const found = await executablePath(resolve(directory, name), env, cwd);
    if (found) return found;
  }
  const locations = [
    { path: resolve(cwd, '.bonfire', 'llama.cpp'), prefix: '' },
    { path: resolve(env.USERPROFILE ?? env.HOME ?? homedir(), 'Downloads'), prefix: 'llama-' },
  ];
  for (const location of locations) {
    let entries;
    try { entries = await readdir(location.path, { withFileTypes: true }); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))) {
      if (!entry.isDirectory() || !entry.name.startsWith(location.prefix)) continue;
      const found = await executablePath(resolve(location.path, entry.name, name), env, cwd);
      if (found) return found;
    }
  }
  throw new LlamaServerNotFoundError(
    'llama-server was not found. Open /models for guided setup, or set provider["llama.cpp"].serverPath in bonfire.config.json.',
  );
}

async function executablePath(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<string | null> {
  const hasPath = isAbsolute(command) || command.includes('/') || command.includes('\\');
  const candidates: string[] = [];
  if (hasPath) {
    candidates.push(resolve(cwd, command));
  } else {
    const pathValue = env.PATH ?? env.Path ?? '';
    const extensions =
      process.platform === 'win32'
        ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')
        : [''];
    for (const directory of pathValue.split(delimiter)) {
      if (!directory) continue;
      if (extensions.some((extension) => command.toLowerCase().endsWith(extension.toLowerCase()))) {
        candidates.push(resolve(cwd, directory, command));
      } else {
        for (const extension of extensions) {
          candidates.push(resolve(cwd, directory, `${command}${extension}`));
        }
      }
    }
  }

  for (const candidate of candidates) {
    try {
      const details = await stat(candidate);
      if (!details.isFile()) continue;
      await access(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
      return await realpath(candidate);
    } catch (error) {
      if (error instanceof Error && 'code' in error &&
          ['ENOENT', 'ENOTDIR', 'EACCES'].includes(String(error.code))) continue;
      throw error;
    }
  }
  return null;
}

export function llamaServerArguments(launch: Pick<ServerLaunch, 'modelPath' | 'modelId' | 'port'>): string[] {
  return [
    '-m',
    launch.modelPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(launch.port),
    '--jinja',
    '--alias',
    launch.modelId,
  ];
}

function configuredEndpoint(
  config: LlamaCppProviderConfig,
  env: NodeJS.ProcessEnv,
): { baseURL: string; port: number } {
  const baseURL = env.LLAMACPP_BASE_URL ?? expandEnv(config.baseURL ?? DEFAULT_BASE_URL, env);
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new Error(`Invalid llama.cpp base URL: ${baseURL}`);
  }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Managed local models require an http:// loopback llama.cpp base URL.');
  }
  const port = Number(url.port || 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid llama.cpp server port: ${url.port}`);
  }
  return { baseURL: url.toString().replace(/\/+$/, ''), port };
}

async function portIsInUse(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ host: '127.0.0.1', port });
    const finish = (used: boolean) => {
      socket.destroy();
      resolvePromise(used);
    };
    socket.setTimeout(500);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function spawnServer(launch: ServerLaunch, runtime: LocalModelRuntime): ManagedServer {
  const child = runtime.spawn(launch.executable, llamaServerArguments(launch), {
    cwd: dirname(launch.executable),
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const server: ManagedServer = { ...launch, child, stderr: '' };
  child.once('error', (error) => {
    server.spawnError = error.message;
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    server.stderr = `${server.stderr}${chunk}`.slice(-STDERR_LIMIT);
  });
  return server;
}

function processExitError(server: ManagedServer): Error {
  const status =
    server.child.exitCode !== null
      ? `exit code ${server.child.exitCode}`
      : `signal ${server.child.signalCode ?? 'unknown'}`;
  const details = server.stderr.trim();
  return new Error(
    `llama-server stopped before it became ready (${status}).${details ? `\n${details}` : ''}`,
  );
}

async function waitUntilReady(
  server: ManagedServer,
  runtime: LocalModelRuntime,
  signal?: AbortSignal,
): Promise<void> {
  const healthURL = `http://127.0.0.1:${server.port}/health`;
  const deadline = Date.now() + runtime.readyTimeoutMs;
  let lastError = 'health endpoint is not ready';

  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('Model startup canceled.');
    if (server.spawnError) {
      throw new Error(`Could not start llama-server: ${server.spawnError}`);
    }
    if (server.child.exitCode !== null || server.child.signalCode !== null) {
      throw processExitError(server);
    }
    try {
      const requestSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(1_000)])
        : AbortSignal.timeout(1_000);
      const response = await runtime.fetch(healthURL, {
        signal: requestSignal,
      });
      if (response.ok) return;
      lastError = `health endpoint returned HTTP ${response.status}`;
    } catch (error) {
      if (signal?.aborted) throw new Error('Model startup canceled.');
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }

  throw new Error(
    `llama-server did not become ready within ${runtime.readyTimeoutMs / 1000}s (${lastError}).${server.stderr ? `\n${server.stderr.trim()}` : ''}`,
  );
}

async function stopServer(
  server: ManagedServer,
  runtime: LocalModelRuntime = defaultRuntime,
): Promise<void> {
  if (
    server.spawnError ||
    server.child.exitCode !== null ||
    server.child.signalCode !== null
  ) {
    return;
  }
  const exited = new Promise<void>((resolvePromise) => server.child.once('exit', () => resolvePromise()));
  server.child.kill('SIGTERM');
  let timer: NodeJS.Timeout | undefined;
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise<boolean>((resolvePromise) =>
      (timer = setTimeout(() => resolvePromise(false), runtime.stopTimeoutMs)),
    ),
  ]);
  if (timer) clearTimeout(timer);
  if (!stopped && server.child.exitCode === null && server.child.signalCode === null) {
    server.child.kill('SIGKILL');
    await exited;
  }
}

async function launchAndWait(
  launch: ServerLaunch,
  runtime: LocalModelRuntime = defaultRuntime,
  signal?: AbortSignal,
): Promise<ManagedServer> {
  if (await runtime.portIsInUse(launch.port)) {
    throw new Error(
      `Port ${launch.port} is already in use. Bonfire will not stop a server it did not start; stop it yourself or configure another local port.`,
    );
  }
  if (shuttingDown) throw new Error('Bonfire is shutting down; model startup canceled.');
  if (signal?.aborted) throw new Error('Model startup canceled.');
  const server = spawnServer(launch, runtime);
  managedServer = server;
  try {
    await waitUntilReady(server, runtime, signal);
    return server;
  } catch (error) {
    await stopServer(server, runtime);
    if (managedServer === server) managedServer = null;
    throw error;
  }
}

export async function selectLocalModel(
  cwd: string,
  modelIdOrIndex: string,
  env: NodeJS.ProcessEnv = process.env,
  runtime: LocalModelRuntime = defaultRuntime,
  signal?: AbortSignal,
): Promise<LocalModel> {
  if (shuttingDown) throw new Error('Bonfire is shutting down; model selection canceled.');
  if (signal?.aborted) throw new Error('Model selection canceled.');
  const models = await discoverLocalModels();
  const index = /^\d+$/.test(modelIdOrIndex) ? Number(modelIdOrIndex) - 1 : -1;
  const model =
    index >= 0
      ? models[index]
      : models.find((candidate) => candidate.modelId === modelIdOrIndex);
  if (!model) {
    throw new Error(
      `No local GGUF model matches "${modelIdOrIndex}". Run /models to see available choices.`,
    );
  }

  const config = await loadConfig(cwd);
  const llamaConfig = config.provider?.['llama.cpp'] ?? {};
  const { baseURL, port } = configuredEndpoint(llamaConfig, env);
  const executable = await findLlamaServer(llamaConfig.serverPath, env, cwd);
  const nextLaunch: ServerLaunch = {
    executable,
    modelPath: model.path,
    modelId: model.modelId,
    baseURL,
    port,
  };
  const previous = managedServer;
  if (previous?.modelPath === model.path && previous.child.exitCode === null) return model;

  if (previous) {
    managedServer = null;
    await stopServer(previous, runtime);
  }

  let next: ManagedServer | undefined;
  try {
    next = await launchAndWait(nextLaunch, runtime, signal);
    if (shuttingDown) throw new Error('Bonfire is shutting down; model selection canceled.');
    if (signal?.aborted) throw new Error('Model selection canceled.');
    await saveProjectLlamaConfig(cwd, { baseURL, model: model.modelId });
  } catch (error) {
    const primary = error instanceof Error ? error.message : String(error);
    if (next) await stopServer(next, runtime);
    if (managedServer === next) managedServer = null;
    if (previous) {
      if (shuttingDown) throw new Error(primary);
      try {
        managedServer = await launchAndWait(previous, runtime);
      } catch (rollbackError) {
        const rollback =
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        throw new Error(`${primary}\nCould not restore the previous model: ${rollback}`);
      }
    }
    throw new Error(primary);
  }

  managedServer = next;
  resetProvider();
  return model;
}

export async function stopManagedLocalModel(): Promise<void> {
  const server = managedServer;
  managedServer = null;
  if (server) await stopServer(server);
}

export async function shutdownManagedLocalModel(): Promise<void> {
  shuttingDown = true;
  await stopManagedLocalModel();
}
