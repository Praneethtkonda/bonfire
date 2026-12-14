import { fileURLToPath } from 'node:url';

// Both src/providers and the bundled dist/cli entry are two levels below the package root.
export function bonfireRoot(): string {
  return fileURLToPath(new URL('../../', import.meta.url));
}
