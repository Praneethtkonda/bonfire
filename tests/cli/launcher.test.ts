import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execute = promisify(execFile);
const checkout = fileURLToPath(new URL('../..', import.meta.url));
const directories: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'bonfire-launcher-'));
  directories.push(root);
  const packageRoot = join(root, 'package');
  const cwd = join(root, 'project');
  const launcher = join(packageRoot, 'scripts', 'bonfire.mjs');
  await mkdir(dirname(launcher), { recursive: true });
  await mkdir(cwd);
  await writeFile(launcher, await readFile(join(checkout, 'scripts', 'bonfire.mjs')));
  await writeFile(join(packageRoot, 'package.json'), '{"type":"module"}');
  await writeFile(join(packageRoot, 'tsconfig.json'), '{"compilerOptions":{"jsx":"react-jsx"}}');
  const built = join(packageRoot, 'dist', 'cli', 'bin.js');
  await mkdir(dirname(built), { recursive: true });
  await writeFile(built, 'console.log("published-build"); console.log(process.cwd());');
  return { packageRoot, cwd, launcher, built };
}

async function addSource(packageRoot: string, contents: string) {
  const source = join(packageRoot, 'src', 'cli', 'bin.tsx');
  await mkdir(dirname(source), { recursive: true });
  await writeFile(source, contents);
  return source;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe('Bonfire command launcher', () => {
  it('runs current source on every restart without changing the caller directory', async () => {
    const { packageRoot, cwd, launcher } = await fixture();
    await symlink(join(checkout, 'node_modules'), join(packageRoot, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir');
    const source = await addSource(packageRoot,
      'const version: string = "source-one"; console.log(version); console.log(process.cwd());');
    // A caller's unrelated tsconfig must not control Bonfire's source runtime.
    await writeFile(join(cwd, 'tsconfig.json'), 'invalid JSON');
    const first = await execute(process.execPath, [launcher], { cwd });
    expect(first.stdout).toContain('source-one');
    expect(first.stdout).toContain(cwd);
    expect(first.stdout).not.toContain('published-build');
    await writeFile(source, 'const version: string = "source-two"; console.log(version);');
    const second = await execute(process.execPath, [launcher], { cwd });
    expect(second.stdout).toContain('source-two');
    expect(second.stdout).not.toContain('source-one');
  });

  it('runs the compiled entry when published source is absent', async () => {
    const { cwd, launcher } = await fixture();
    const result = await execute(process.execPath, [launcher], { cwd });
    expect(result.stdout).toContain('published-build');
    expect(result.stdout).toContain(cwd);
  });

  it('does not fall back to an old build when source dependencies are missing', async () => {
    const { packageRoot, cwd, launcher } = await fixture();
    await addSource(packageRoot, 'console.log("source");');
    await expect(execute(process.execPath, [launcher], { cwd })).rejects.toMatchObject({
      code: 1, stdout: '', stderr: expect.stringContaining('restore tsx'),
    });
  });

  it('reports missing entry points explicitly', async () => {
    const { cwd, launcher, built } = await fixture();
    await rm(built);
    await expect(execute(process.execPath, [launcher], { cwd })).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining('entry point is missing'),
    });
  });

  it('includes the launcher in published package metadata', async () => {
    const metadata = JSON.parse(await readFile(join(checkout, 'package.json'), 'utf8'));
    expect(metadata.bin.bonfire).toBe('./scripts/bonfire.mjs');
    expect(metadata.files).toContain('scripts/bonfire.mjs');
    expect(metadata.files).not.toContain('src');
    expect(metadata.scripts['link:local']).toBe('npm link');
  });
});
