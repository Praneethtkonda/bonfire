#!/usr/bin/env node
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

async function exists(url) {
  try {
    return (await stat(url)).isFile();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

try {
  const source = new URL('../src/cli/bin.tsx', import.meta.url);
  if (await exists(source)) {
    let register;
    try {
      ({ register } = await import('tsx/esm/api'));
    } catch (error) {
      throw new Error(
        'Cannot run the local Bonfire source. Run npm install in the linked checkout to restore tsx.',
        { cause: error },
      );
    }
    register({ tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)) });
    await import(source.href);
  } else {
    const built = new URL('../dist/cli/bin.js', import.meta.url);
    if (!(await exists(built))) {
      throw new Error('Bonfire entry point is missing. Reinstall the package or run npm run build in the checkout.');
    }
    await import(built.href);
  }
} catch (error) {
  console.error(`[bonfire] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
