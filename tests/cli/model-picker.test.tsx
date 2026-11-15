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
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('keyboard model picker', () => {
  const choices = [{ label: 'first.gguf', value: 'first' }, { label: 'second.gguf', value: 'second' }];
  it('uses arrow keys to select a model and Enter to confirm', async () => {
    const onChoose = vi.fn();
    const ui = render(<ChoicePrompt title="Models" choices={choices} onChoose={onChoose} onCancel={() => {}} />);
    await settle();
    ui.stdin.write('\u001B[B'); await settle();
    expect(ui.lastFrame()).toContain('> second.gguf');
    ui.stdin.write('\r'); await settle();
    expect(onChoose).toHaveBeenCalledWith('second');
  });
  it('wraps upward and cancels with Esc without selecting', async () => {
    const onChoose = vi.fn(), onCancel = vi.fn();
    const ui = render(<ChoicePrompt title="Models" choices={choices} onChoose={onChoose} onCancel={onCancel} />);
    await settle();
    ui.stdin.write('\u001B[A'); await settle();
    expect(ui.lastFrame()).toContain('> second.gguf');
    ui.stdin.write('\u001B'); await settle();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onChoose).not.toHaveBeenCalled();
  });
  it('scrolls a long list so the selected model remains visible', async () => {
    const ui = render(<ChoicePrompt title="Models"
      choices={Array.from({ length: 12 }, (_, i) => ({ label: `model-${i}`, value: String(i) }))}
      onChoose={() => {}} onCancel={() => {}} />);
    await settle();
    for (let i = 0; i < 9; i++) { ui.stdin.write('\u001B[B'); await settle(); }
    expect(ui.lastFrame()).toContain('> model-9');
    expect(ui.lastFrame()).toContain('(10/12)');
  });
});

describe('guided llama.cpp setup', () => {
  it('allows continuing without setup and performs no download', async () => {
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing server" onComplete={onComplete} />);
    await settle(); ui.stdin.write('\r'); await settle();
    expect(onComplete).toHaveBeenCalledWith(false);
    expect(getInstallationPlans).not.toHaveBeenCalled();
    expect(installLlamaServer).not.toHaveBeenCalled();
  });
  it('labels prereleases and waits for confirmation before downloading', async () => {
    const plan = { tag: 'b123', prerelease: true, backend: 'CPU', assets: [], recommendation: 'CPU recommended' };
    vi.mocked(getInstallationPlans).mockResolvedValue([plan]);
    vi.mocked(installLlamaServer).mockResolvedValue('installed-server');
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing server" onComplete={onComplete} />);
    await settle(); ui.stdin.write('\u001B[B'); await settle();
    ui.stdin.write('\r'); await settle();
    expect(ui.lastFrame()).toContain('PRERELEASE');
    expect(installLlamaServer).not.toHaveBeenCalled();
    ui.stdin.write('\r'); await settle();
    expect(installLlamaServer).toHaveBeenCalledWith(process.cwd(), plan, expect.any(AbortSignal), expect.any(Function));
    expect(saveProjectLlamaConfig).toHaveBeenCalledWith(process.cwd(), { serverPath: 'installed-server' }, false);
    expect(onComplete).toHaveBeenCalledWith(true);
  });
  it('shows release lookup errors without claiming installation succeeded', async () => {
    vi.mocked(getInstallationPlans).mockRejectedValue(new Error('Release service unavailable'));
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing" onComplete={onComplete} />);
    await settle(); ui.stdin.write('\u001B[B'); await settle();
    ui.stdin.write('\r'); await settle();
    expect(ui.lastFrame()).toContain('Release service unavailable');
    expect(onComplete).not.toHaveBeenCalled();
  });
  it('configures an existing executable without downloading or switching provider', async () => {
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing" onComplete={onComplete} />);
    await settle();
    ui.stdin.write('\u001B[B'); await settle();
    ui.stdin.write('\u001B[B'); await settle();
    ui.stdin.write('\r'); await settle();
    ui.stdin.write(process.execPath); await settle();
    ui.stdin.write('\r'); await settle();
    expect(saveProjectLlamaConfig).toHaveBeenCalledWith(process.cwd(), { serverPath: process.execPath }, false);
    expect(onComplete).toHaveBeenCalledWith(true);
    expect(installLlamaServer).not.toHaveBeenCalled();
  });
  it('reports installation errors and allows retrying without persisting success', async () => {
    vi.mocked(getInstallationPlans).mockResolvedValue([{ tag: 'b123', prerelease: false, backend: 'CPU', assets: [], recommendation: '' }]);
    vi.mocked(installLlamaServer).mockRejectedValue(new Error('Checksum mismatch'));
    const onComplete = vi.fn();
    const ui = render(<LlamaSetupPrompt cwd={process.cwd()} reason="Missing" onComplete={onComplete} />);
    await settle(); ui.stdin.write('\u001B[B'); await settle();
    ui.stdin.write('\r'); await settle();
    ui.stdin.write('\r'); await settle();
    expect(ui.lastFrame()).toContain('Checksum mismatch');
    expect(saveProjectLlamaConfig).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });
});
