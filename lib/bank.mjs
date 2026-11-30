// bank.mjs - save the working tree as a commit under refs/harness/banked/<id>,
// without touching the working tree, the index or the branch.
//
// Ignored files (scratch/, logs/, inbox/, dist/) are not included, exactly as
// "git add -A" would leave them out.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const git = (root, args, env = {}) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const bankRef = (id) => `refs/harness/banked/${id}`;

export function bank(root, id, message) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-bank-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    git(root, ['read-tree', 'HEAD'], env);
    git(root, ['add', '-A', '.'], env);
    const tree = git(root, ['write-tree'], env);
    const ident = { GIT_AUTHOR_NAME: 'harness', GIT_AUTHOR_EMAIL: 'harness@localhost', GIT_COMMITTER_NAME: 'harness', GIT_COMMITTER_EMAIL: 'harness@localhost' };
    const commit = git(root, ['commit-tree', tree, '-p', 'HEAD', '-m', message], { ...env, ...ident });
    git(root, ['update-ref', bankRef(id), commit]);
    return commit;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function bankedCommit(root, id) {
  try { return git(root, ['rev-parse', '--verify', '--quiet', bankRef(id)]); } catch { return null; }
}

export function dropBank(root, id) {
  try { git(root, ['update-ref', '-d', bankRef(id)]); } catch {}
}
