// paths.mjs - where the harness is installed.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

export const HARNESS_ROOT = join(dirname(realpathSync(fileURLToPath(import.meta.url))), '..');
export const REFS_DIR = join(HARNESS_ROOT, 'refs');
export const MACHINES_DIR = join(HARNESS_ROOT, 'machines');
