// machine.mjs - find and parse the machine profile (machines/<name>.md).
//
// A profile is Markdown with a short header between "---" lines:
//   hostnames: name1 name2        hostnames this profile applies to
//   chromium_flags: --a --b       flags headless Chromium needs to use the GPU
//   three_checked: r187           three.js release the notes were checked against
//   check_parallel: 3             views a check runs at the same time (optional; default 3)
// The rest is read by every session as-is.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { MACHINES_DIR } from './paths.mjs';

export function parseProfile(text, name) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) throw new Error(`machine profile ${name} has no header (--- ... ---)`);
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  return {
    name,
    hostnames: (fields.hostnames || '').split(/\s+/).filter(Boolean),
    chromiumFlags: (fields.chromium_flags || '').split(/\s+/).filter(Boolean),
    threeChecked: fields.three_checked || null,
    checkParallel: fields.check_parallel ? Number(fields.check_parallel) : null,
    text,
  };
}

export function listProfiles() {
  if (!existsSync(MACHINES_DIR)) return [];
  return readdirSync(MACHINES_DIR).filter((f) => f.endsWith('.md') && f !== 'README.md').map((f) => f.slice(0, -3)).sort();
}

// By explicit name (--machine, or HARNESS_MACHINE), else by hostname.
export function loadMachine(explicit = process.env.HARNESS_MACHINE) {
  // For testing the harness elsewhere: a profile file outside machines/.
  if (!explicit && process.env.HARNESS_MACHINE_FILE) {
    const f = process.env.HARNESS_MACHINE_FILE;
    return { ...parseProfile(readFileSync(f, 'utf8'), f), file: f };
  }
  const names = listProfiles();
  if (explicit) {
    if (!names.includes(explicit)) throw new Error(`no machine profile "${explicit}"; available: ${names.join(', ') || 'none'}`);
    return { ...parseProfile(readFileSync(join(MACHINES_DIR, `${explicit}.md`), 'utf8'), explicit), file: join(MACHINES_DIR, `${explicit}.md`) };
  }
  const host = hostname();
  for (const n of names) {
    const p = parseProfile(readFileSync(join(MACHINES_DIR, `${n}.md`), 'utf8'), n);
    if (p.hostnames.includes(host)) return { ...p, file: join(MACHINES_DIR, `${n}.md`) };
  }
  throw new Error(`no machine profile lists this host ("${host}"); choose one with --machine <name> (available: ${names.join(', ') || 'none'}) or write one (see machines/README.md)`);
}
