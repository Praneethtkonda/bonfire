import { loadConfig } from '../../config.js';
import {
  discoverLocalModels,
  localModelsDirectory,
  selectLocalModel,
} from '../../providers/local-models.js';
import type { SlashCommand } from './types.js';

export function formatModelSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
  return `${(bytes / 1024).toFixed(0)} KiB`;
}

export const modelsCommand: SlashCommand = {
  trigger: '/models',
  usage: '/models [number|model-id]',
  description: 'List local GGUF models or start one with llama.cpp',
  match: (input) => /^\/models(?:\s|$)/.test(input.trim()),
  async run(ctx, input) {
    ctx.appendLines({ kind: 'user', text: input });
    let selection = input.trim().replace(/^\/models\s*/, '');

    try {
      if (!selection) {
        const [models, config] = await Promise.all([
          discoverLocalModels(ctx.cwd),
          loadConfig(ctx.cwd),
        ]);
        if (models.length === 0) {
          ctx.appendLines({
            kind: 'assistant',
            text: `No GGUF models found.\nAdd .gguf files directly to:\n${localModelsDirectory(ctx.cwd)}\n\nThen run /models again.`,
          });
          return;
        }

        const current =
          config.provider?.active === 'llama.cpp'
            ? config.provider['llama.cpp']?.model
            : undefined;
        const chosen = await ctx.chooseLocalModel(models, current);
        if (chosen === null) return;
        selection = chosen;
      }

      if (!(await ctx.ensureLlamaServer())) {
        ctx.appendLines({ kind: 'notice', text: 'Model selection canceled; no local model was loaded.' });
        return;
      }
      ctx.setBusy(true);
      const controller = new AbortController();
      ctx.registerAbort(() => controller.abort());
      try {
        const model = await selectLocalModel(
          ctx.cwd,
          selection,
          process.env,
          undefined,
          controller.signal,
        );
        ctx.refreshProvider();
        ctx.appendLines({
          kind: 'assistant',
          text: `Loaded ${model.name} with llama.cpp · ${model.path}`,
        });
      } finally {
        ctx.setBusy(false);
        ctx.registerAbort(null);
      }
    } catch (error) {
      ctx.appendLines({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error),
      });
    }
  },
};
