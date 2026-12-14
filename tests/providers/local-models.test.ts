import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearConfigCache } from '../../src/config.js';
import { bonfireRoot } from '../../src/providers/bonfire-root.js';
vi.mock('../../src/providers/bonfire-root.js', async (original) => {
  const actual = await original<typeof import('../../src/providers/bonfire-root.js')>();
  return { bonfireRoot: vi.fn(actual.bonfireRoot) };
});
import {
  discoverLocalModels,
  findLlamaServer,
  llamaServerArguments,
  localModelsDirectory,
  selectLocalModel,
  stopManagedLocalModel,
  type LocalModelRuntime,
} from '../../src/providers/local-models.js';

const temporaryDirectories: string[] = [];

async function makeTempDir(): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'bonfire-local-models-')));
  temporaryDirectories.push(directory);
  return directory;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No TCP port assigned');
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function configureProject(cwd: string, port: number): Promise<void> {
  vi.mocked(bonfireRoot).mockReturnValue(cwd);
  await writeFile(
    join(cwd, 'bonfire.config.json'),
    JSON.stringify({
      projectSetting: 'preserve-me',
      provider: {
        active: 'llama.cpp',
        'llama.cpp': {
          baseURL: `http://127.0.0.1:${port}/v1`,
          serverPath: process.execPath,
        },
      },
      mcpServers: {
        filesystem: { command: 'filesystem-server' },
      },
    }),
  );
  clearConfigCache();
}

function runtimeFor(
  port: number,
  options: { exitsImmediately?: boolean; failModel?: string } = {},
): { runtime: LocalModelRuntime; children: ChildProcess[]; args: string[][] } {
  const children: ChildProcess[] = [];
  const args: string[][] = [];
  const runtime: LocalModelRuntime = {
    spawn: (_command, commandArgs, spawnOptions) => {
      args.push(commandArgs);
      const actualPort = Number(commandArgs[commandArgs.indexOf('--port') + 1]);
      const selectedPath = commandArgs[commandArgs.indexOf('-m') + 1];
      const source =
        options.exitsImmediately || selectedPath === options.failModel
        ? 'process.exit(7)'
        : [
            "const http=require('node:http')",
            "const server=http.createServer((req,res)=>{res.statusCode=req.url==='/health'?200:404;res.end()})",
            `server.listen(${actualPort},'127.0.0.1')`,
            "process.on('SIGTERM',()=>server.close(()=>process.exit(0)))",
          ].join(';');
      const child = spawn(process.execPath, ['-e', source], spawnOptions);
      children.push(child);
      return child;
    },
    fetch,
    portIsInUse: async () => false,
    readyTimeoutMs: options.exitsImmediately ? 1_000 : 5_000,
    stopTimeoutMs: 1_000,
  };
  return { runtime, children, args };
}

afterEach(async () => {
  await stopManagedLocalModel();
  clearConfigCache();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('discoverLocalModels', () => {
  it('creates an empty project-local model directory when absent', async () => {
    const cwd = await makeTempDir();
    expect(await discoverLocalModels(cwd)).toEqual([]);
    expect((await stat(localModelsDirectory(cwd))).isDirectory()).toBe(true);
  });

  it('finds direct-child GGUF files case-insensitively and sorts them', async () => {
    const cwd = await makeTempDir();
    const directory = localModelsDirectory(cwd);
    await mkdir(join(directory, 'nested'), { recursive: true });
    await writeFile(join(directory, 'zeta.GGUF'), 'model-z');
    await writeFile(join(directory, 'alpha.gguf'), 'model-a');
    await writeFile(join(directory, 'notes.txt'), 'not a model');
    await writeFile(join(directory, 'nested', 'hidden.gguf'), 'nested model');

    const models = await discoverLocalModels(cwd);
    expect(models.map((model) => model.name)).toEqual(['alpha.gguf', 'zeta.GGUF']);
    expect(models[0]).toMatchObject({
      modelId: 'alpha',
      size: 7,
      path: join(directory, 'alpha.gguf'),
    });
  });
});

describe('llama-server resolution and arguments', () => {
  it('uses the explicitly configured executable path', async () => {
    await expect(findLlamaServer(process.execPath)).resolves.toBe(process.execPath);
  });

  it('resolves a configured executable name through PATH', async () => {
    const env = {
      LLAMACPP_SERVER_PATH: basename(process.execPath),
      PATH: dirname(process.execPath),
      PATHEXT: process.env.PATHEXT,
    };
    await expect(findLlamaServer(undefined, env)).resolves.toBe(process.execPath);
  });

  it('fails with an actionable message for a missing configured executable', async () => {
    await expect(findLlamaServer(join(tmpdir(), 'missing-llama-server.exe'))).rejects.toThrow(
      /not found at configured path/,
    );
  });

  it('resolves project-relative paths from the launch directory', async () => {
    const cwd = await makeTempDir();
    const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    await writeFile(join(cwd, name), 'executable');
    await chmod(join(cwd, name), 0o755);
    await expect(findLlamaServer(`.${process.platform === 'win32' ? '\\' : '/'}${name}`, {}, cwd)).resolves.toBe(join(cwd, name));
  });

  it('discovers project-installed servers and downloaded llama.cpp folders without PATH', async () => {
    const cwd = await makeTempDir();
    const home = await makeTempDir();
    const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    const downloaded = join(home, 'Downloads', 'llama-b123-bin');
    await mkdir(downloaded, { recursive: true });
    await writeFile(join(downloaded, name), 'executable');
    await chmod(join(downloaded, name), 0o755);
    const env = { PATH: '', USERPROFILE: home, HOME: home };
    await expect(findLlamaServer(undefined, env, cwd)).resolves.toBe(join(downloaded, name));
    const installed = join(cwd, '.bonfire', 'llama.cpp', 'b124-CPU');
    await mkdir(installed, { recursive: true });
    await writeFile(join(installed, name), 'installed');
    await chmod(join(installed, name), 0o755);
    await expect(findLlamaServer(undefined, env, cwd)).resolves.toBe(join(installed, name));
  });

  it('rejects directories as configured executables', async () => {
    await expect(findLlamaServer(await makeTempDir())).rejects.toThrow(/not found/);
  });

  it('constructs safe argv with the established server options', () => {
    expect(
      llamaServerArguments({
        modelPath: 'C:\\models\\my model.gguf',
        modelId: 'my model',
        port: 8081,
      }),
    ).toEqual([
      '-m',
      'C:\\models\\my model.gguf',
      '--host',
      '127.0.0.1',
      '--port',
      '8081',
      '--jinja',
      '--alias',
      'my model',
    ]);
  });
});

describe('selectLocalModel', () => {
  it('loads models from the Bonfire root while saving configuration to another project', async () => {
    const root = await makeTempDir();
    const project = await makeTempDir();
    const port = await freePort();
    await configureProject(project, port);
    vi.mocked(bonfireRoot).mockReturnValue(root);
    await mkdir(localModelsDirectory(root));
    await writeFile(join(localModelsDirectory(root), 'shared.gguf'), 'model');
    const { runtime, args } = runtimeFor(port);
    await selectLocalModel(project, 'shared', process.env, runtime);
    expect(args[0][args[0].indexOf('-m') + 1]).toBe(join(root, 'local-models', 'shared.gguf'));
    expect(JSON.parse(await readFile(join(project, 'bonfire.config.json'), 'utf8'))
      .provider['llama.cpp'].model).toBe('shared');
    expect(await discoverLocalModels()).toEqual([
      expect.objectContaining({ modelId: 'shared' }),
    ]);
  });
  it('starts the selected model, persists project config, and replaces its managed process', async () => {
    const cwd = await makeTempDir();
    const port = await freePort();
    await configureProject(cwd, port);
    const directory = localModelsDirectory(cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'first.gguf'), 'one');
    await writeFile(join(directory, 'second.gguf'), 'two');
    const { runtime, children, args } = runtimeFor(port);

    const first = await selectLocalModel(cwd, '1', process.env, runtime);
    expect(first.modelId).toBe('first');
    expect(args[0]).toContain(join(directory, 'first.gguf'));
    expect(args[0]).toContain('--jinja');

    const second = await selectLocalModel(cwd, 'second', process.env, runtime);
    expect(second.modelId).toBe('second');
    expect(children).toHaveLength(2);
    expect(children[0].exitCode !== null || children[0].signalCode !== null).toBe(true);
    expect(args[1]).toContain(join(directory, 'second.gguf'));

    const projectConfig = JSON.parse(
      await readFile(join(cwd, 'bonfire.config.json'), 'utf8'),
    ) as {
      projectSetting: string;
      mcpServers: Record<string, unknown>;
      provider: {
        active: string;
        'llama.cpp': { model: string; serverPath: string };
      };
    };
    expect(projectConfig.provider.active).toBe('llama.cpp');
    expect(projectConfig.provider['llama.cpp'].model).toBe('second');
    expect(projectConfig.provider['llama.cpp'].serverPath).toBe(process.execPath);
    expect(projectConfig.projectSetting).toBe('preserve-me');
    expect(projectConfig.mcpServers.filesystem).toEqual({ command: 'filesystem-server' });
  });

  it('does not spawn or disturb an external server on the configured port', async () => {
    const cwd = await makeTempDir();
    const port = await freePort();
    await configureProject(cwd, port);
    const directory = localModelsDirectory(cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'model.gguf'), 'model');
    const runtime = runtimeFor(port).runtime;
    const spawnSpy = vi.fn(runtime.spawn);
    runtime.spawn = spawnSpy;
    const externalServer = createServer();
    await new Promise<void>((resolve, reject) => {
      externalServer.once('error', reject);
      externalServer.listen(port, '127.0.0.1', resolve);
    });
    runtime.portIsInUse = async (targetPort) => targetPort === port;

    try {
      await expect(selectLocalModel(cwd, '1', process.env, runtime)).rejects.toThrow(
        /will not stop a server it did not start/,
      );
      expect(spawnSpy).not.toHaveBeenCalled();
      expect(externalServer.listening).toBe(true);
      const config = JSON.parse(
        await readFile(join(cwd, 'bonfire.config.json'), 'utf8'),
      ) as { provider: { 'llama.cpp': { model?: string } } };
      expect(config.provider['llama.cpp'].model).toBeUndefined();
    } finally {
      await new Promise<void>((resolve, reject) =>
        externalServer.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('rejects unknown selections without starting a server', async () => {
    const cwd = await makeTempDir();
    const port = await freePort();
    await configureProject(cwd, port);
    const directory = localModelsDirectory(cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'available.gguf'), 'model');
    const { runtime, args } = runtimeFor(port);

    await expect(selectLocalModel(cwd, '../outside', process.env, runtime)).rejects.toThrow(
      /No local GGUF model matches/,
    );
    expect(args).toHaveLength(0);
  });

  it('rejects non-loopback server endpoints before launching', async () => {
    const cwd = await makeTempDir();
    const port = await freePort();
    await configureProject(cwd, port);
    await writeFile(
      join(cwd, 'bonfire.config.json'),
      JSON.stringify({
        provider: {
          active: 'llama.cpp',
          'llama.cpp': {
            baseURL: 'https://models.example.com/v1',
            serverPath: process.execPath,
          },
        },
      }),
    );
    clearConfigCache();
    const directory = localModelsDirectory(cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'model.gguf'), 'model');
    const { runtime, args } = runtimeFor(port);

    await expect(selectLocalModel(cwd, 'model', process.env, runtime)).rejects.toThrow(
      /require an http:\/\/ loopback/,
    );
    expect(args).toHaveLength(0);
  });

  it('reports server startup failure and leaves the prior selection unchanged', async () => {
    const cwd = await makeTempDir();
    const port = await freePort();
    await configureProject(cwd, port);
    const directory = localModelsDirectory(cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'model.gguf'), 'model');
    const { runtime } = runtimeFor(port, { exitsImmediately: true });

    await expect(selectLocalModel(cwd, '1', process.env, runtime)).rejects.toThrow(
      /stopped before it became ready/,
    );
    const config = JSON.parse(
      await readFile(join(cwd, 'bonfire.config.json'), 'utf8'),
    ) as { provider: { 'llama.cpp': { model?: string } } };
    expect(config.provider['llama.cpp'].model).toBeUndefined();
  });

  it('restores the previous managed model if a replacement fails to start', async () => {
    const cwd = await makeTempDir();
    const port = await freePort();
    await configureProject(cwd, port);
    const directory = localModelsDirectory(cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'working.gguf'), 'working');
    await writeFile(join(directory, 'broken.gguf'), 'broken');
    const { runtime, children } = runtimeFor(port, {
      failModel: join(directory, 'broken.gguf'),
    });

    await selectLocalModel(cwd, 'working', process.env, runtime);
    await expect(selectLocalModel(cwd, 'broken', process.env, runtime)).rejects.toThrow(
      /stopped before it became ready/,
    );
    expect(children).toHaveLength(3);
    expect(children[0].exitCode !== null || children[0].signalCode !== null).toBe(true);
    expect(children[1].exitCode !== null || children[1].signalCode !== null).toBe(true);

    const config = JSON.parse(
      await readFile(join(cwd, 'bonfire.config.json'), 'utf8'),
    ) as { provider: { 'llama.cpp': { model: string } } };
    expect(config.provider['llama.cpp'].model).toBe('working');
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.ok).toBe(true);
    await stopManagedLocalModel();
    expect(children[2].exitCode !== null || children[2].signalCode !== null).toBe(true);
  });

  it('times out a server that never becomes healthy and stops its child', async () => {
    const cwd = await makeTempDir();
    const port = await freePort();
    await configureProject(cwd, port);
    const directory = localModelsDirectory(cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'slow.gguf'), 'slow');
    const { runtime, children } = runtimeFor(port);
    runtime.fetch = async () => new Response('', { status: 503 });
    runtime.readyTimeoutMs = 100;

    await expect(selectLocalModel(cwd, '1', process.env, runtime)).rejects.toThrow(
      /did not become ready within 0.1s/,
    );
    expect(children).toHaveLength(1);
    expect(children[0].exitCode !== null || children[0].signalCode !== null).toBe(true);
  });

  it('cancels model startup and stops the pending child process', async () => {
    const cwd = await makeTempDir();
    const port = await freePort();
    await configureProject(cwd, port);
    const directory = localModelsDirectory(cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'cancel.gguf'), 'model');
    const { runtime, children } = runtimeFor(port);
    runtime.fetch = async () => new Response('', { status: 503 });
    runtime.readyTimeoutMs = 10_000;
    const controller = new AbortController();
    const selecting = selectLocalModel(
      cwd,
      'cancel',
      process.env,
      runtime,
      controller.signal,
    );

    for (let attempt = 0; attempt < 100 && children.length === 0; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(children).toHaveLength(1);
    controller.abort();
    await expect(selecting).rejects.toThrow(/canceled/i);
    expect(children[0].exitCode !== null || children[0].signalCode !== null).toBe(true);
  });
});

it('uses the model filename without its extension as the model ID', async () => {
  const cwd = await makeTempDir();
  await mkdir(localModelsDirectory(cwd));
  await writeFile(join(localModelsDirectory(cwd), 'Qwen3.8.gguf'), 'gguf');
  const [model] = await discoverLocalModels(cwd);
  expect(model.modelId).toBe('Qwen3.8');
  expect(basename(model.path)).toBe('Qwen3.8.gguf');
  expect(dirname(model.path)).toBe(localModelsDirectory(cwd));
});
