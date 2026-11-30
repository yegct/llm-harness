// lock.mjs - validate a task's checks and compute the hash the runner
// records in the state file (the lock).

import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseChecks } from './validate.mjs';

export const sha256 = (buf) => `sha256:${createHash('sha256').update(buf).digest('hex')}`;

// Returns { hash } or { errors }.
export function prepareLock(file) {
  if (!existsSync(file)) return { errors: [`${file} does not exist`] };
  const buf = readFileSync(file);
  const { errors } = parseChecks(buf.toString('utf8'));
  return errors.length ? { errors } : { hash: sha256(buf) };
}
