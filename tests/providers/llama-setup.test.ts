import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { c as createTar } from 'tar';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execa } from 'execa';
import {
  downloadVerifiedAsset, extractArchive, installationPlans, installLlamaServer,
  llamaInstallDirectory, type InstallationPlan, type ReleaseAsset,
  detectCudaVersion, getInstallationPlans,
} from '../../src/providers/llama-setup.js';
import { clearConfigCache, saveProjectLlamaConfig } from '../../src/config.js';
vi.mock('execa', () => ({ execa: vi.fn() }));

const directories: string[] = [];
async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'bonfire-llama-setup-'));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  clearConfigCache();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function asset(name: string, bytes: Buffer = Buffer.from('binary')): ReleaseAsset {
  return {
    name, size: bytes.length,
    browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/b123/${name}`,
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
  };
}
function release(tag: string, prerelease = false) {
  return {
    tag_name: tag, prerelease, draft: false,
    assets: [
      `llama-${tag}-bin-win-cpu-x64.zip`,
      `llama-${tag}-bin-win-cuda-12.4-x64.zip`,
      `cudart-llama-bin-win-cuda-12.4-x64.zip`,
      `llama-${tag}-bin-win-cuda-13.5-x64.zip`,
      `cudart-llama-bin-win-cuda-13.5-x64.zip`,
      `llama-${tag}-bin-macos-arm64.tar.gz`,
      `llama-${tag}-bin-ubuntu-x64.tar.gz`,
    ].map((name) => asset(name)),
  };
}

function zipFile(name: string, bytes: Buffer, mode = 0o100644): Buffer {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const filename = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(bytes.length, 18);
  local.writeUInt32LE(bytes.length, 22);
  local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE((3 << 8) | 20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(bytes.length, 20);
  central.writeUInt32LE(bytes.length, 24);
  central.writeUInt16LE(filename.length, 28);
  central.writeUInt32LE((mode << 16) >>> 0, 38);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + filename.length, 12);
  end.writeUInt32LE(local.length + filename.length + bytes.length, 16);
  return Buffer.concat([local, filename, bytes, central, filename, end]);
}

describe('official installation plans', () => {
  it('queries official releases and stable metadata, without downloading binaries', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    const fetchMetadata = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify([release('b123', true)])))
      .mockResolvedValueOnce(new Response(JSON.stringify(release('b122'))));
    vi.stubGlobal('fetch', fetchMetadata);
    const plans = await getInstallationPlans();
    expect(plans[0]).toMatchObject({ tag: 'b122', prerelease: false });
    expect(fetchMetadata).toHaveBeenCalledTimes(2);
    expect(fetchMetadata.mock.calls[0][0]).toContain('api.github.com/repos/ggml-org/llama.cpp/releases');
  });
  it('reports release API failures and invalid metadata', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    await expect(getInstallationPlans()).rejects.toThrow(/HTTP 403/);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify([release('b123')])))
      .mockResolvedValueOnce(new Response('', { status: 503 })));
    await expect(getInstallationPlans()).rejects.toThrow(/HTTP 503/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"not":"releases"}')));
    await expect(getInstallationPlans()).rejects.toThrow();
  });
  it('recognizes driver CUDA capability and reports detection failures with a CPU recommendation', async () => {
    vi.mocked(execa).mockResolvedValue({ stdout: 'CUDA UMD Version: 13.5' } as Awaited<ReturnType<typeof execa>>);
    expect(await detectCudaVersion()).toMatchObject({ version: 13.5 });
    vi.mocked(execa).mockResolvedValue({ stdout: 'unknown output' } as Awaited<ReturnType<typeof execa>>);
    expect((await detectCudaVersion()).note).toContain('could not be identified');
    vi.mocked(execa).mockRejectedValue(new Error('Driver failed'));
    expect((await detectCudaVersion()).note).toContain('Driver failed');
  });
  it('prefers a stable release to a newer prerelease and recommends compatible CUDA', () => {
    const plans = installationPlans([release('b124', true), release('b123')], 'win32', 'x64', {
      version: 13.0, note: 'Driver detected',
    });
    expect(plans[0]).toMatchObject({ tag: 'b123', prerelease: false, backend: 'CUDA 12.4' });
    expect(plans[0].assets).toHaveLength(2);
    expect(plans[1].backend).toBe('CPU');
  });
  it('chooses the newest compatible CUDA build, including its runtime archive', () => {
    const plans = installationPlans([release('b123')], 'win32', 'x64', { version: 13.5, note: '' });
    expect(plans[0].backend).toBe('CUDA 13.5');
    expect(plans[0].assets[1].name).toContain('cudart');
  });
  it('does not recommend CUDA when the driver is absent or too old', () => {
    expect(installationPlans([release('b123')], 'win32', 'x64', { note: 'No GPU' }).map((p) => p.backend)).toEqual(['CPU']);
    expect(installationPlans([release('b123')], 'win32', 'x64', { note: '', version: 11.0 }).map((p) => p.backend)).toEqual(['CPU']);
  });
  it('skips metadata-only stable tags and explicitly labels the prerelease fallback', () => {
    const stable = { ...release('v1.0.0'), assets: [] };
    expect(installationPlans([stable, release('b123', true)], 'win32', 'x64', { note: '' })[0].prerelease).toBe(true);
  });
  it('selects native macOS Metal and Linux CPU binaries', () => {
    expect(installationPlans([release('b123')], 'darwin', 'arm64', { note: '' })[0].backend).toBe('Metal');
    expect(installationPlans([release('b123')], 'linux', 'x64', { note: '' })[0].recommendation).toContain('Ubuntu');
  });
  it('rejects unsupported platforms and missing compatible assets', () => {
    expect(() => installationPlans([], 'win32', 'ia32', { note: '' })).toThrow(/not supported/);
    expect(() => installationPlans([], 'win32', 'x64', { note: '' })).toThrow(/No compatible/);
  });
});

describe('verified downloads', () => {
  it('streams the official archive and verifies its size and SHA-256', async () => {
    const cwd = await temporaryDirectory();
    const bytes = Buffer.from('archive contents');
    const fetchAsset = vi.fn(async () => new Response(bytes));
    const destination = join(cwd, 'release.zip');
    await downloadVerifiedAsset(asset('release.zip', bytes), destination, undefined, fetchAsset);
    expect(await readFile(destination)).toEqual(bytes);
  });
  it.each([
    { browser_download_url: 'https://evil.example/release.zip' },
    { browser_download_url: 'https://github.com/other/repo/releases/download/tag/a.zip' },
    { digest: null },
    { size: 3 * 1024 ** 3 },
  ])('rejects unsafe or unverifiable metadata before fetching: %j', async (override) => {
    const fetchAsset = vi.fn();
    await expect(downloadVerifiedAsset({ ...asset('release.zip'), ...override }, 'unused', undefined, fetchAsset)).rejects.toThrow(/Unsafe or unverifiable/);
    expect(fetchAsset).not.toHaveBeenCalled();
  });
  it('rejects corrupted, truncated, oversized, and failed downloads', async () => {
    const cwd = await temporaryDirectory();
    for (const [index, response] of [
      new Response('corrupt'), new Response('a'), new Response('way too many bytes'),
      new Response('', { status: 503 }),
    ].entries()) {
      await expect(downloadVerifiedAsset(
        asset('release.zip'), join(cwd, `${index}.zip`), undefined, async () => response,
      )).rejects.toThrow();
    }
  });
  it('aborts a canceled download', async () => {
    const cwd = await temporaryDirectory();
    const controller = new AbortController();
    controller.abort();
    await expect(downloadVerifiedAsset(
      asset('release.zip'), join(cwd, 'canceled.zip'), controller.signal,
      async () => new Response('binary'),
    )).rejects.toThrow();
  });
});

describe('installation and persistence', () => {
  async function fixture() {
    const cwd = await temporaryDirectory();
    const source = join(cwd, 'source');
    await mkdir(source);
    const executable = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    await writeFile(join(source, executable), 'test executable');
    const archive = join(cwd, 'server.tar.gz');
    await createTar({ cwd: source, file: archive, gzip: true }, [executable]);
    const bytes = process.platform === 'win32'
      ? zipFile(executable, Buffer.from('test executable'))
      : await readFile(archive);
    const plan: InstallationPlan = {
      tag: 'b123', prerelease: false, backend: 'CPU', recommendation: 'test',
      assets: [asset(process.platform === 'win32' ? 'server.zip' : 'server.tar.gz', bytes)],
    };
    const runtime = { fetch: vi.fn(async () => new Response(new Uint8Array(bytes))), verify: vi.fn(async () => {}) };
    return { cwd, executable, plan, runtime };
  }
  it('installs into the fixed versioned directory, verifies the executable, and cleans staging files', async () => {
    const { cwd, executable, plan, runtime } = await fixture();
    const installed = await installLlamaServer(cwd, plan, new AbortController().signal, () => {}, runtime);
    expect(installed).toBe(join('.bonfire', 'llama.cpp', 'b123-CPU', executable));
    expect(await readFile(join(cwd, installed), 'utf8')).toBe('test executable');
    expect(runtime.verify).toHaveBeenCalledOnce();
    expect(await readdir(llamaInstallDirectory(cwd))).toEqual(['b123-CPU']);
    await expect(installLlamaServer(cwd, plan, new AbortController().signal, () => {}, runtime)).rejects.toThrow(/already exists/);
    expect(await readdir(llamaInstallDirectory(cwd))).toEqual(['b123-CPU']);
  });
  it('cleans partial downloads and refuses to activate an unusable executable', async () => {
    const { cwd, plan, runtime } = await fixture();
    runtime.verify.mockRejectedValue(new Error('Required runtime unavailable'));
    await expect(installLlamaServer(cwd, plan, new AbortController().signal, () => {}, runtime)).rejects.toThrow(/runtime unavailable/);
    expect(await readdir(llamaInstallDirectory(cwd))).toEqual([]);
  });
  it('cancels before downloading and leaves no partial installation', async () => {
    const { cwd, plan, runtime } = await fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(installLlamaServer(cwd, plan, controller.signal, () => {}, runtime)).rejects.toThrow();
    expect(runtime.fetch).not.toHaveBeenCalled();
    expect(await readdir(llamaInstallDirectory(cwd))).toEqual([]);
  });
  it('saves a server path without switching provider or copying global credentials', async () => {
    const cwd = await temporaryDirectory();
    const configPath = join(cwd, 'bonfire.config.json');
    await writeFile(configPath, JSON.stringify({ provider: { active: 'ollama' }, memory: false }));
    await saveProjectLlamaConfig(cwd, { serverPath: 'server.exe' }, false);
    expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual({
      provider: { active: 'ollama', 'llama.cpp': { serverPath: 'server.exe' } }, memory: false,
    });
  });
  it('rejects links in tar archives', async () => {
    const cwd = await temporaryDirectory();
    const source = join(cwd, 'source');
    const output = join(cwd, 'output');
    await mkdir(source); await mkdir(output);
    await symlink(cwd, join(source, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    const archive = join(cwd, 'unsafe.tar.gz');
    await createTar({ cwd: source, file: archive, gzip: true }, ['escape']);
    await expect(extractArchive(archive, output)).rejects.toThrow(/Unsafe archive entry/);
  });
  it('extracts safe zip files and rejects traversal and symlinks', async () => {
    const cwd = await temporaryDirectory();
    for (const [index, file] of [
      zipFile('safe.txt', Buffer.from('safe')),
      zipFile('../escape.txt', Buffer.from('escape')),
      zipFile('link', Buffer.from('../escape'), 0o120777),
    ].entries()) {
      const archive = join(cwd, `${index}.zip`);
      const output = join(cwd, `output-${index}`);
      await writeFile(archive, file); await mkdir(output);
      if (index === 0) {
        await extractArchive(archive, output);
        expect(await readFile(join(output, 'safe.txt'), 'utf8')).toBe('safe');
      } else await expect(extractArchive(archive, output)).rejects.toThrow();
    }
  });
});
