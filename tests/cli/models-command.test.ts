import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearConfigCache } from '../../src/config.js';
import { localModelsDirectory, selectLocalModel } from '../../src/providers/local-models.js';
import type { Line } from '../../src/cli/types.js';
import type { CommandContext } from '../../src/cli/commands/types.js';
import { modelsCommand } from '../../src/cli/commands/models.js';
import { runSlashCommand } from '../../src/cli/commands/index.js';
import { bonfireRoot } from '../../src/providers/bonfire-root.js';
vi.mock('../../src/providers/bonfire-root.js', () => ({ bonfireRoot: vi.fn() }));

vi.mock('../../src/providers/local-models.js', async (original) => ({
  ...await original<typeof import('../../src/providers/local-models.js')>(),
  selectLocalModel: vi.fn(),
}));

let temporaryDirectory: string | null = null;

async function createContext(): Promise<{
  context: CommandContext;
  lines: Line[];
}> {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'bonfire-models-command-'));
  vi.mocked(bonfireRoot).mockReturnValue(temporaryDirectory);
  const lines: Line[] = [];
  const context: CommandContext = {
    cwd: temporaryDirectory,
    providerLabel: 'llama.cpp · default',
    currentSession: null,
    setCurrentSession: () => {},
    setHistory: () => {},
    getHistory: () => [],
    appendLines: (...next) => lines.push(...next),
    clearTranscript: () => {},
    setBusy: () => {},
    setCodemapProgress: () => {},
    registerAbort: () => {},
    refreshProvider: () => {},
    chooseLocalModel: vi.fn(async () => null),
    ensureLlamaServer: vi.fn(async () => true),
    enterReconfigure: () => {},
    exit: () => {},
  };
  return { context, lines };
}

afterEach(async () => {
  vi.clearAllMocks();
  clearConfigCache();
  if (temporaryDirectory) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    temporaryDirectory = null;
  }
});

describe('/models', () => {
  it('dispatches /models locally and opens the picker with sorted GGUF choices', async () => {
    const { context } = await createContext();
    const directory = localModelsDirectory(context.cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'small.gguf'), Buffer.alloc(1024));
    await writeFile(join(directory, 'large.GGUF'), Buffer.alloc(2 * 1024 * 1024));

    expect(await runSlashCommand(context, '/models')).toBe(true);
    expect(vi.mocked(context.chooseLocalModel).mock.calls[0][0]).toEqual([
      expect.objectContaining({ name: 'large.GGUF' }),
      expect.objectContaining({ name: 'small.gguf' }),
    ]);
    expect(selectLocalModel).not.toHaveBeenCalled();
    expect(context.ensureLlamaServer).not.toHaveBeenCalled();
  });

  it('explains where to add models when the folder is empty', async () => {
    const { context, lines } = await createContext();
    await modelsCommand.run(context, '/models');
    const output = lines.map((line) => ('text' in line ? line.text : '')).join('\n');
    expect(output).toContain('No GGUF models found');
    expect(output).toContain(localModelsDirectory(context.cwd));
  });

  it('loads the keyboard-selected model after ensuring server setup', async () => {
    const { context, lines } = await createContext();
    const directory = localModelsDirectory(context.cwd);
    await mkdir(directory);
    await writeFile(join(directory, 'small.gguf'), 'model');
    context.chooseLocalModel = vi.fn(async () => 'small');
    context.refreshProvider = vi.fn();
    vi.mocked(selectLocalModel).mockResolvedValue({
      name: 'small.gguf', modelId: 'small', path: join(directory, 'small.gguf'), size: 5,
    });
    await modelsCommand.run(context, '/models');
    expect(context.ensureLlamaServer).toHaveBeenCalledOnce();
    expect(selectLocalModel).toHaveBeenCalledWith(
      context.cwd, 'small', process.env, undefined, expect.any(AbortSignal),
    );
    expect(context.refreshProvider).toHaveBeenCalledOnce();
    expect(lines.some((line) => 'text' in line && line.text.startsWith('Loaded small.gguf'))).toBe(true);
  });

  it('does not launch a model when server setup is declined', async () => {
    const { context, lines } = await createContext();
    context.ensureLlamaServer = vi.fn(async () => false);
    await modelsCommand.run(context, '/models 1');
    expect(selectLocalModel).not.toHaveBeenCalled();
    expect(lines.some((line) => 'text' in line && line.text.includes('no local model was loaded'))).toBe(true);
  });

  it('preserves direct numbered selection and reports startup errors', async () => {
    const { context, lines } = await createContext();
    context.setBusy = vi.fn();
    context.registerAbort = vi.fn();
    vi.mocked(selectLocalModel).mockRejectedValue(new Error('Port occupied'));
    await modelsCommand.run(context, '/models 2');
    expect(selectLocalModel).toHaveBeenCalledWith(context.cwd, '2', process.env, undefined, expect.any(AbortSignal));
    expect(context.setBusy).toHaveBeenLastCalledWith(false);
    expect(context.registerAbort).toHaveBeenLastCalledWith(null);
    expect(lines).toContainEqual({ kind: 'error', text: 'Port occupied' });
  });
});
