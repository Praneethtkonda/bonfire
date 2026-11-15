import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execa } from 'execa';
import extractZip from 'extract-zip';
import { x as extractTar } from 'tar';
import { z } from 'zod';

const RELEASES_URL = 'https://api.github.com/repos/ggml-org/llama.cpp/releases';
const MAX_DOWNLOAD_BYTES = 2 * 1024 ** 3;
const assetSchema = z.object({
  name: z.string(),
  browser_download_url: z.string().url(),
  size: z.number().int().positive(),
  digest: z.string().nullable().optional(),
});
const releaseSchema = z.object({
  tag_name: z.string(),
  prerelease: z.boolean(),
  draft: z.boolean(),
  assets: z.array(assetSchema),
});
type Release = z.infer<typeof releaseSchema>;
export type ReleaseAsset = z.infer<typeof assetSchema>;

export interface InstallationPlan {
  tag: string;
  prerelease: boolean;
  backend: string;
  assets: ReleaseAsset[];
  recommendation: string;
}

export function llamaInstallDirectory(cwd: string): string {
  return resolve(cwd, '.bonfire', 'llama.cpp');
}

export async function detectCudaVersion(): Promise<{ version?: number; note: string }> {
  try {
    const { stdout } = await execa('nvidia-smi', [], { timeout: 5_000, windowsHide: true });
    const match = /CUDA(?: UMD)? Version:\s*(\d+\.\d+)/.exec(stdout);
    return match
      ? { version: Number(match[1]), note: `NVIDIA driver supports CUDA ${match[1]}.` }
      : { note: 'NVIDIA driver CUDA capability could not be identified; recommending CPU.' };
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    return { note: missing
      ? 'No nvidia-smi found; recommending a CPU build.'
      : `GPU detection failed; recommending CPU: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function installationPlans(
  releases: Release[],
  os: NodeJS.Platform,
  architecture: string,
  cuda: { version?: number; note: string },
): InstallationPlan[] {
  if (!['win32', 'darwin', 'linux'].includes(os) || !['x64', 'arm64'].includes(architecture)) {
    throw new Error(`Automatic llama.cpp installation is not supported on ${os}/${architecture}. Configure an existing executable instead.`);
  }
  const target = os === 'win32' ? 'win' : os === 'darwin' ? 'macos' : 'ubuntu';
  const suffix = os === 'win32' ? '.zip' : '.tar.gz';
  const plansFor = (release: Release): InstallationPlan[] => {
    if (release.draft || !/^[a-zA-Z0-9._-]+$/.test(release.tag_name)) return [];
    const cpu = release.assets.find((a) =>
      a.name === `llama-${release.tag_name}-bin-${target}${os === 'win32' ? '-cpu' : ''}-${architecture}${suffix}`);
    if (!cpu) return [];
    const plans: InstallationPlan[] = [{
      tag: release.tag_name, prerelease: release.prerelease,
      backend: os === 'darwin' && architecture === 'arm64' ? 'Metal' : 'CPU',
      assets: [cpu], recommendation: os === 'darwin'
        ? 'Native macOS build; Apple Silicon supports Metal acceleration.'
        : `${cuda.note}${os === 'linux' ? ' Linux binaries target Ubuntu; other distributions may need a source build.' : ''}`,
    }];
    if (os !== 'darwin' && cuda.version !== undefined) {
      const candidates = release.assets.flatMap((asset) => {
        const prefix = `llama-${release.tag_name}-bin-${target}-cuda-`;
        const ending = `-${architecture}${suffix}`;
        const match = asset.name.startsWith(prefix) && asset.name.endsWith(ending)
          ? /^(\d+\.\d+)$/.exec(asset.name.slice(prefix.length, -ending.length))
          : null;
        return match && Number(match[1]) <= (cuda.version ?? 0)
          ? [{ asset, version: Number(match[1]), label: match[1] }] : [];
      }).sort((a, b) => b.version - a.version);
      for (const candidate of candidates) {
        const runtime = release.assets.find((a) =>
          a.name === `cudart-llama-bin-${target}-cuda-${candidate.label}-${architecture}${suffix}` ||
          a.name === `cudart-llama-${release.tag_name}-bin-${target}-cuda-${candidate.label}-${architecture}${suffix}`);
        if (!runtime) continue;
        plans.unshift({
          tag: release.tag_name, prerelease: release.prerelease,
          backend: `CUDA ${candidate.label}`, assets: [candidate.asset, runtime],
          recommendation: `${cuda.note} CUDA ${candidate.label} is compatible with the reported driver.`,
        });
        break;
      }
    }
    return plans;
  };
  for (const stable of releases.filter((r) => !r.prerelease)) {
    const plans = plansFor(stable);
    if (plans.length) return plans;
  }
  for (const release of releases.filter((r) => r.prerelease)) {
    const plans = plansFor(release);
    if (plans.length) return plans;
  }
  throw new Error('No compatible official llama.cpp binaries were found. Configure an existing executable or build llama.cpp from source.');
}

export async function getInstallationPlans(signal?: AbortSignal): Promise<InstallationPlan[]> {
  const requestSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    : AbortSignal.timeout(30_000);
  const response = await fetch(`${RELEASES_URL}?per_page=30`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'bonfire' },
    signal: requestSignal,
  });
  if (!response.ok) throw new Error(`Could not check official llama.cpp releases: HTTP ${response.status}. Configure an existing executable or retry later.`);
  const releases = z.array(releaseSchema).parse(await response.json());
  // A stable tag can be older than the newest thirty nightly builds.
  const latest = await fetch(`${RELEASES_URL}/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'bonfire' },
    signal: requestSignal,
  });
  if (!latest.ok) throw new Error(`Could not check the latest stable llama.cpp release: HTTP ${latest.status}.`);
  const stable = releaseSchema.parse(await latest.json());
  return installationPlans([stable, ...releases], platform(), arch(), await detectCudaVersion());
}

export async function downloadVerifiedAsset(
  asset: ReleaseAsset,
  destination: string,
  signal?: AbortSignal,
  fetchAsset: typeof fetch = fetch,
): Promise<void> {
  const url = new URL(asset.browser_download_url);
  if (url.origin !== 'https://github.com' ||
      !url.pathname.startsWith('/ggml-org/llama.cpp/releases/download/') ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? '') ||
      asset.size > MAX_DOWNLOAD_BYTES) {
    throw new Error(`Unsafe or unverifiable release asset: ${asset.name}`);
  }
  const response = await fetchAsset(url, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]) : AbortSignal.timeout(15 * 60_000),
  });
  if (!response.ok || !response.body) throw new Error(`Download failed for ${asset.name}: HTTP ${response.status}`);
  const hash = createHash('sha256');
  let bytes = 0;
  const verifier = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > asset.size || bytes > MAX_DOWNLOAD_BYTES) {
        callback(new Error(`Download exceeded expected size: ${asset.name}`));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  const reader = response.body.getReader();
  async function* chunks() {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  }
  await pipeline(Readable.from(chunks()), verifier, createWriteStream(destination, { flags: 'wx' }), { signal });
  if (bytes !== asset.size || `sha256:${hash.digest('hex')}` !== asset.digest) {
    throw new Error(`Release asset integrity check failed: ${asset.name}`);
  }
}

function safeArchivePath(path: string): boolean {
  return !isAbsolute(path) && !/^[a-zA-Z]:/.test(path) &&
    !path.split(/[\\/]/).includes('..');
}

export async function extractArchive(archive: string, destination: string): Promise<void> {
  if (archive.endsWith('.zip')) {
    await extractZip(archive, {
      dir: destination,
      onEntry(entry) {
        const mode = entry.externalFileAttributes >>> 16;
        if (!safeArchivePath(entry.fileName) || (mode & 0o170000) === 0o120000) {
          throw new Error(`Unsafe archive entry: ${entry.fileName}`);
        }
      },
    });
  } else {
    let unsafeEntry: string | undefined;
    await extractTar({
      file: archive, cwd: destination, strict: true,
      filter(path, entry) {
        let safe = safeArchivePath(path) && 'type' in entry &&
          ['File', 'Directory', 'SymbolicLink', 'Link'].includes(entry.type);
        if (safe && 'type' in entry && ['SymbolicLink', 'Link'].includes(entry.type)) {
          if (typeof entry.linkpath !== 'string') safe = false;
          else {
            const target = resolve(
              destination, entry.type === 'SymbolicLink' ? dirname(path) : '',
              entry.linkpath,
            );
            const rel = relative(destination, target);
            safe = !isAbsolute(entry.linkpath) && !/^[a-zA-Z]:/.test(entry.linkpath) &&
              rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
          }
        }
        if (!safe) {
          unsafeEntry = path;
          return false;
        }
        return true;
      },
    });
    if (unsafeEntry !== undefined) throw new Error(`Unsafe archive entry: ${unsafeEntry}`);
  }
}

async function findInstalledExecutable(directory: string): Promise<string> {
  const executable = platform() === 'win32' ? 'llama-server.exe' : 'llama-server';
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === executable) return resolve(directory, entry.name);
  }
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      return await findInstalledExecutable(resolve(directory, entry.name));
    } catch (error) {
      if (!(error instanceof Error && error.message === 'llama-server executable absent from archive.')) throw error;
    }
  }
  throw new Error('llama-server executable absent from archive.');
}

export async function installLlamaServer(
  cwd: string,
  plan: InstallationPlan,
  signal: AbortSignal,
  progress: (message: string) => void,
  runtime: {
    fetch: typeof fetch;
    verify: (executable: string, signal: AbortSignal) => Promise<void>;
  } = {
    fetch,
    verify: async (executable, cancelSignal) => {
      await execa(executable, ['--version'], {
        cwd: resolve(executable, '..'), timeout: 15_000, windowsHide: true, cancelSignal,
      });
    },
  },
): Promise<string> {
  if (!/^[a-zA-Z0-9._-]+$/.test(plan.tag)) throw new Error('Invalid release tag.');
  const root = llamaInstallDirectory(cwd);
  const parent = resolve(cwd, '.bonfire');
  await mkdir(parent, { recursive: true });
  if ((await lstat(parent)).isSymbolicLink()) {
    throw new Error('The llama.cpp installation directory must not be a symbolic link.');
  }
  await mkdir(root, { recursive: true });
  if ((await lstat(root)).isSymbolicLink()) {
    throw new Error('The llama.cpp installation directory must not be a symbolic link.');
  }
  const staging = await mkdtemp(resolve(root, '.install-'));
  try {
    const extracted = resolve(staging, 'bin');
    await mkdir(extracted);
    for (const [index, asset] of plan.assets.entries()) {
      signal.throwIfAborted();
      progress(`Downloading ${asset.name} (${Math.ceil(asset.size / 1024 ** 2)} MiB)...`);
      const archive = resolve(staging, `${index}${asset.name.endsWith('.zip') ? '.zip' : '.tar.gz'}`);
      await downloadVerifiedAsset(asset, archive, signal, runtime.fetch);
      progress(`Verified SHA-256; extracting ${asset.name}...`);
      await extractArchive(archive, extracted);
    }
    signal.throwIfAborted();
    const executable = await findInstalledExecutable(extracted);
    await chmod(executable, 0o755);
    progress('Checking llama-server --version...');
    await runtime.verify(executable, signal);
    signal.throwIfAborted();
    const target = resolve(root, `${plan.tag}-${plan.backend.replace(/[^a-zA-Z0-9]/g, '-')}`);
    // Never overwrite a previous installation, even if another instance is installing.
    try {
      await lstat(target);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      await rename(extracted, target);
      const installed = resolve(target, relative(extracted, executable));
      return relative(cwd, installed);
    }
    throw new Error(`Installation already exists at ${target}. Configure its llama-server path instead.`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
