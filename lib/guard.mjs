// guard.mjs - after every session, undo anything the session wasn't allowed
// to change.
//
// Each phase has an allowlist of paths it may change. Everything else that
// differs from the last good commit (tracked or new, ignored files excepted)
// is put back: modified and deleted files are restored, new files removed.
// Commits the session made are folded back into the working tree first, so
// the branch never moves under the runner.

import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Patterns: "path/file", "dir/**" (anything below), "dir/*.md" (one level).
export function matches(pattern, path) {
  if (pattern.endsWith('/**')) return path.startsWith(pattern.slice(0, -2));
  if (pattern.includes('*')) {
    const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
    return re.test(path);
  }
  return pattern === path;
}

// Paths that differ from `good` (modified, deleted, added; not ignored).
export function changedPaths(root, good) {
  const out = new Set();
  for (const l of git(root, ['diff', '--name-only', '-z', good]).split('\0')) if (l) out.add(l);
  for (const l of git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')) if (l) out.add(l);
  return [...out].sort();
}

// Returns { foldedCommits, reverted: [paths] }.
export function enforce(root, good, allowed) {
  let foldedCommits = 0;
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  if (head !== good) {
    foldedCommits = Number(git(root, ['rev-list', '--count', `${good}..${head}`]).trim()) || 1;
    git(root, ['reset', '--quiet', '--soft', good]);
  }
  git(root, ['reset', '--quiet']); // unstage everything
  const reverted = [];
  for (const p of changedPaths(root, good)) {
    if (allowed.some((pat) => matches(pat, p))) continue;
    let inGood = true;
    try { git(root, ['cat-file', '-e', `${good}:${p}`]); } catch { inGood = false; }
    if (inGood) git(root, ['checkout', '--quiet', good, '--', p]);
    else rmSync(join(root, p), { force: true, recursive: true });
    reverted.push(p);
  }
  return { foldedCommits, reverted };
}

// What each phase may change. `id` is the task being worked on.
export function allowlist(phase, id) {
  const common = ['LESSONS.md', 'questions.md'];
  switch (phase) {
    case 'initial-planning': return [...common, 'approach.md', 'worklist.md'];
    case 'plan': return [...common, `tasks/${id}/plan.md`, `tasks/${id}/checks.json`, `tasks/${id}/retire.json`];
    case 'implement': return [...common, 'src/**', `tasks/${id}/attempt-log.md`, `tasks/${id}/changes.md`, `tasks/${id}/check-dispute.md`];
    // A --bare run's sessions (see runner/bare.mjs).
    case 'bare': return ['src/**', 'progress.md'];
    case 'dispute': return [...common, `tasks/${id}/dispute.md`, `tasks/${id}/checks-proposed.json`, `tasks/${id}/retire.json`];
    // No id: a replanning at a task boundary, whose record the caller adds.
    case 'replan': return [...common, 'worklist.md', 'approach.md', ...(id ? [`tasks/${id}/replan.md`] : [])];
    case 'split': return [...common, 'worklist.md', `tasks/${id}/split.md`];
    case 'reopen': return [...common, 'worklist.md', 'approach.md', `run/reopen-${id}.md`];
    case 'rethink': return [...common, `tasks/${id}/rethink.md`, `tasks/${id}/checks-proposed.json`, `tasks/${id}/retire.json`];
    case 'showcase': return [...common, 'showcase/views.json', 'showcase/notes.md'];
    default: return [];
  }
}
