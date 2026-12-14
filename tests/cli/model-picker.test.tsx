import React from 'react';
import { render, cleanup } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChoicePrompt } from '../../src/cli/components/ChoicePrompt.js';
import { LlamaSetupPrompt } from '../../src/cli/components/LlamaSetupPrompt.js';
import { getInstallationPlans, installLlamaServer } from '../../src/providers/llama-setup.js';
import { saveProjectLlamaConfig } from '../../src/config.js';

vi.mock('../../src/providers/llama-setup.js', async (original) => ({
  ...await original<typeof import('../../src/providers/llama-setup.js')>(),
  getInstallationPlans: vi.fn(), installLlamaServer: vi.fn(),
}));
vi.mock('../../src/config.js', async (original) => ({
  ...await original<typeof import('../../src/config.js')>(),
  saveProjectLlamaConfig: vi.fn(),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const waitForFrame = (ui: ReturnType<typeof render>, text: string) =>
  vi.waitFor(() => expect(ui.lastFrame()).toContain(text));

describe('keyboard model picker', () => {
  const choices = [{ label: 'first.gguf', value: 'first' }, { label: 'second.gguf', value: 'second' }];
  it('uses arrow keys to select a model and Enter to confirm', async () => {
    const onChoose = vi.fn();
    const ui = render(<ChoicePrompt title="Models" choices={choices} onChoose={onChoose} onCancel={() => {}} />);
    await waitForFrame(ui, '> first.gguf');
    ui.stdin.write('\u001B[B');
    await waitForFrame(ui, '> second.gguf');
    ui.stdin.write('\r');
    await vi.waitFor(() => expect(onChoose).toHaveBeenCalledWith('second'));
  });
  it('wraps upward and cancels with Esc without selecting', async () => {
    const onChoose = vi.fn(), onCancel = vi.fn();
    const ui = render(<ChoicePrompt title="Models" choices={choices} onChoose={onChoose} onCancel={onCancel} />);
    await waitForFrame(ui, '> first.gguf');
    ui.stdin.write('\u001B[A');
    await waitForFrame(ui, '> second.gguf');
    ui.stdin.write('\u001B');
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
    expect(onChoose).not.toHaveBeenCalled();
  });
  it('scrolls a long list so the selected model remains visible', async () => {
    const ui = render(<ChoicePrompt title="Models"
      choices={Array.from({ length: 12 }, (_, i) => ({ label: `model-${i}`, value: String(i) }))}
      onChoose={() => {}} onCancel={() => {}} />);
    await waitForFrame(ui, '> model-0');
    for (let i = 1; i <= 9; i++) {
      ui.stdin.write('\u001B[B');
      await waitForFrame(ui, `> model-${i}`);
    }
    expect(ui.lastFrame()).toContain('> model-9');
    expect(ui.lastFrame()).toContain('(10/12)');
  });
});

describe('guided llama.cpp setup', () => {
  it('allows continuing without setup and performs no download', async () => {
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing server" onComplete={onComplete} />);
    await waitForFrame(ui, 'llama.cpp setup');
    ui.stdin.write('\r');
    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledWith(false));
    expect(getInstallationPlans).not.toHaveBeenCalled();
    expect(installLlamaServer).not.toHaveBeenCalled();
  });
  it('labels prereleases and waits for confirmation before downloading', async () => {
    const plan = { tag: 'b123', prerelease: true, backend: 'CPU', assets: [], recommendation: 'CPU recommended' };
    vi.mocked(getInstallationPlans).mockResolvedValue([plan]);
    vi.mocked(installLlamaServer).mockResolvedValue('installed-server');
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing server" onComplete={onComplete} />);
    await waitForFrame(ui, '> Yes - continue without setup');
    ui.stdin.write('\u001B[B');
    await waitForFrame(ui, '> No - install an official release');
    ui.stdin.write('\r');
    await waitForFrame(ui, 'PRERELEASE');
    expect(installLlamaServer).not.toHaveBeenCalled();
    ui.stdin.write('\r');
    await vi.waitFor(() => expect(installLlamaServer).toHaveBeenCalledWith(process.cwd(), plan, expect.any(AbortSignal), expect.any(Function)));
    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledWith(true));
    expect(saveProjectLlamaConfig).toHaveBeenCalledWith(process.cwd(), { serverPath: 'installed-server' }, false);
    expect(onComplete).toHaveBeenCalledWith(true);
  });
  it('shows release lookup errors without claiming installation succeeded', async () => {
    vi.mocked(getInstallationPlans).mockRejectedValue(new Error('Release service unavailable'));
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing" onComplete={onComplete} />);
    await waitForFrame(ui, '> Yes - continue without setup');
    ui.stdin.write('\u001B[B');
    await waitForFrame(ui, '> No - install an official release');
    ui.stdin.write('\r');
    await waitForFrame(ui, 'Release service unavailable');
    expect(onComplete).not.toHaveBeenCalled();
  });
  it('configures an existing executable without downloading or switching provider', async () => {
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing" onComplete={onComplete} />);
    await waitForFrame(ui, '> Yes - continue without setup');
    ui.stdin.write('\u001B[B');
    await waitForFrame(ui, '> No - install an official release');
    ui.stdin.write('\u001B[B');
    await waitForFrame(ui, '> Configure an existing');
    ui.stdin.write('\r');
    await waitForFrame(ui, 'Path to an existing llama-server executable:');
    ui.stdin.write(process.execPath);
    await waitForFrame(ui, process.execPath);
    ui.stdin.write('\r');
    await vi.waitFor(() => expect(saveProjectLlamaConfig).toHaveBeenCalledWith(process.cwd(), { serverPath: process.execPath }, false));
    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledWith(true));
    expect(onComplete).toHaveBeenCalledWith(true);
    expect(installLlamaServer).not.toHaveBeenCalled();
  });
  it('reports installation errors and allows retrying without persisting success', async () => {
    vi.mocked(getInstallationPlans).mockResolvedValue([{ tag: 'b123', prerelease: false, backend: 'CPU', assets: [], recommendation: '' }]);
    vi.mocked(installLlamaServer).mockRejectedValue(new Error('Checksum mismatch'));
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing" onComplete={onComplete} />);
    await waitForFrame(ui, '> Yes - continue without setup');
    ui.stdin.write('\u001B[B');
    await waitForFrame(ui, '> No - install an official release');
    ui.stdin.write('\r');
    await waitForFrame(ui, 'Confirm llama.cpp installation');
    ui.stdin.write('\r');
    await waitForFrame(ui, 'Checksum mismatch');
    expect(saveProjectLlamaConfig).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });
});
