// git.mjs - the git operations the runner needs.

import { execFileSync } from 'node:child_process';

export class Git {
  constructor(root, say = () => {}) { this.root = root; this.say = say; this.pushWarned = false; }

  // git's output as it is, and without the white space at its end.
  raw(args, opts = {}) {
    return execFileSync('git', ['-C', this.root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, ...opts });
  }
  run(args, opts = {}) { return this.raw(args, opts).trimEnd(); }
  try(args) { try { return this.run(args); } catch { return null; } }

  head() { return this.run(['rev-parse', 'HEAD']); }
  branch() { return this.run(['rev-parse', '--abbrev-ref', 'HEAD']); }
  isClean() { return this.run(['status', '--porcelain']) === ''; }
  hasRemote() { return this.try(['remote', 'get-url', 'origin']) !== null; }

  // A patch of everything that differs from `base`, new files included.
  // Untrimmed: without its last newline, git apply calls a patch corrupt.
  diff(base, paths = []) {
    this.run(['add', '-A', '-N', '--', ...(paths.length ? paths : ['.'])]);
    try { return this.raw(['diff', base, '--', ...paths]); } finally { this.run(['reset', '--quiet']); }
  }
  diffStat(base, paths = []) {
    this.run(['add', '-A', '-N', '--', ...(paths.length ? paths : ['.'])]);
    try { return this.run(['diff', '--stat', base, '--', ...paths]); } finally { this.run(['reset', '--quiet']); }
  }

  // Back to `commit` exactly: tracked files reset, untracked (not ignored) removed.
  resetHard(commit) {
    this.run(['reset', '--quiet', '--hard', commit]);
    this.run(['clean', '-fdq']);
  }

  // Make the working tree match `commit`'s tree, keeping HEAD and the index at HEAD.
  checkoutTree(commit) {
    this.run(['read-tree', '-u', '--reset', commit]);
    this.run(['reset', '--quiet']);
  }

  // Commit only these paths (other changes stay uncommitted).
  commitPaths(subject, paths) {
    const present = paths.filter(Boolean);
    this.run(['add', '-A', '--', ...present]);
    if (this.run(['diff', '--cached', '--name-only', '--', ...present]) === '') return null;
    this.run(['commit', '--quiet', '-m', subject, '--', ...present]);
    return this.head();
  }

  commit(subject, body = '') {
    this.run(['add', '-A']);
    if (this.run(['diff', '--cached', '--name-only']) === '') return null;
    const args = ['commit', '--quiet', '-m', subject];
    if (body) args.push('-m', body);
    this.run(args);
    return this.head();
  }

  tag(name, commit = 'HEAD') { this.run(['tag', '-f', name, commit]); }

  push(branch, refs = [], force = false) {
    if (!this.hasRemote()) {
      if (!this.pushWarned) { this.say('Note: no "origin" remote; nothing will be pushed.'); this.pushWarned = true; }
      return false;
    }
    try {
      this.run(['push', '--quiet', '-u', 'origin', `${force ? '+' : ''}${branch}`, ...refs], { timeout: 120000 });
      return true;
    } catch (e) {
      this.say(`Warning: push failed (will retry with the next commit): ${String(e.stderr || e.message).split('\n')[0]}`);
      return false;
    }
  }
}
