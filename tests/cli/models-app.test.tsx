import React, { act } from 'react';
import { render, cleanup } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/cli/App.js';
import { useAgentStream } from '../../src/cli/hooks/useAgentStream.js';
import { loadConfig, saveProjectLlamaConfig } from '../../src/config.js';
import {
  discoverLocalModels, findLlamaServer, LlamaServerNotFoundError, selectLocalModel,
} from '../../src/providers/local-models.js';

vi.mock('../../src/cli/hooks/useAgentStream.js', () => ({ useAgentStream: vi.fn() }));
vi.mock('../../src/cli/hooks/useProvider.js', () => ({ useProvider: () => 'test provider' }));
vi.mock('../../src/cli/components/ModifiedFilesPanel.js', () => ({ ModifiedFilesPanel: () => null }));
vi.mock('../../src/config.js', async (original) => ({
  ...await original<typeof import('../../src/config.js')>(), loadConfig: vi.fn(), saveProjectLlamaConfig: vi.fn(),
}));
vi.mock('../../src/providers/local-models.js', async (original) => ({
  ...await original<typeof import('../../src/providers/local-models.js')>(),
  discoverLocalModels: vi.fn(), findLlamaServer: vi.fn(), selectLocalModel: vi.fn(),
}));

const waitForFrame = (ui: ReturnType<typeof render>, text: string) =>
  vi.waitFor(() => expect(ui.lastFrame()).toContain(text));
async function renderApp(): Promise<ReturnType<typeof render>> {
  let ui: ReturnType<typeof render> | undefined;
  await act(async () => { ui = render(<App />); });
  if (!ui) throw new Error('Failed to render App');
  return ui;
}
async function input(ui: ReturnType<typeof render>, value: string): Promise<void> {
  await act(async () => { ui.stdin.write(value); });
}
const send = vi.fn(async () => {});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(loadConfig).mockResolvedValue({ provider: { active: 'ollama' } });
  vi.mocked(findLlamaServer).mockResolvedValue(process.execPath);
  vi.mocked(discoverLocalModels).mockResolvedValue([
    { name: 'first.gguf', modelId: 'first', path: 'first.gguf', size: 1024 },
    { name: 'second.gguf', modelId: 'second', path: 'second.gguf', size: 2048 },
  ]);
  vi.mocked(selectLocalModel).mockResolvedValue({
    name: 'second.gguf', modelId: 'second', path: 'second.gguf', size: 2048,
  });
  vi.mocked(useAgentStream).mockReturnValue({
    lines: [], active: '', reasoning: '', activeTool: null, runningTools: [],
    streamedChars: 0, history: [], setHistory: vi.fn(), appendLines: vi.fn(),
    busy: false, setBusy: vi.fn(), tick: 0, totals: { input: 0, output: 0, turns: 0 },
    lastUsage: null, context: null, setContext: vi.fn(), send, abort: vi.fn(),
    setActive: vi.fn(), setActiveTool: vi.fn(), clearTranscript: vi.fn(),
  });
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('model picker App integration', () => {
  it('handles /models locally and loads the arrow-key choice without an LLM request', async () => {
    const ui = await renderApp();
    await waitForFrame(ui, 'Try');
    expect(findLlamaServer).not.toHaveBeenCalled();
    await input(ui, '/models');
    await waitForFrame(ui, '/models');
    await input(ui, '\r');
    await waitForFrame(ui, 'Choose a local GGUF model');
    await input(ui, '\u001B[B');
    await waitForFrame(ui, '> 2. second.gguf');
    await input(ui, '\r');
    await vi.waitFor(() => expect(selectLocalModel).toHaveBeenCalledWith(
      process.cwd(), '2', process.env, undefined, expect.any(AbortSignal),
    ));
    await vi.waitFor(() => expect(saveProjectLlamaConfig).toHaveBeenCalled());
    expect(saveProjectLlamaConfig).toHaveBeenCalledWith(process.cwd(), { serverPath: process.execPath }, false);
    expect(send).not.toHaveBeenCalled();
  });
  it('Esc closes the picker without exiting the App or selecting a model', async () => {
    const ui = await renderApp();
    await waitForFrame(ui, 'Try');
    await input(ui, '/models');
    await waitForFrame(ui, '/models');
    await input(ui, '\r');
    await waitForFrame(ui, 'Choose a local GGUF model');
    await input(ui, '\u001B');
    await vi.waitFor(() => {
      expect(ui.lastFrame()).not.toContain('Choose a local GGUF model');
      expect(ui.lastFrame()).toContain('Try');
    });
    expect(selectLocalModel).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('offers setup at llama.cpp startup and allows continuing without installing', async () => {
    vi.mocked(loadConfig).mockResolvedValue({ provider: { active: 'llama.cpp' } });
    vi.mocked(findLlamaServer).mockRejectedValue(new LlamaServerNotFoundError('Server not found'));
    const ui = await renderApp();
    await waitForFrame(ui, 'llama.cpp setup');
    await input(ui, '\r');
    await vi.waitFor(() => expect(ui.lastFrame()).not.toContain('llama.cpp setup'));
    expect(selectLocalModel).not.toHaveBeenCalled();
    expect(saveProjectLlamaConfig).not.toHaveBeenCalled();
  });
});
