// reference.mjs - the owner's reference pictures: reference/ at the project
// root, committed with DESIGN.md, which says what each one shows and what
// it is for. Sessions may look at them and never change them; both
// reviewers get copies (the final review has them attached).

import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

export const REFERENCE_DIR = 'reference';
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

// The image type of a file name, or null if it isn't one we read.
export const imageMime = (name) => MIME[extname(name).toLowerCase()] || null;

// { images: [names], ignored: [names] }: the pictures in reference/
// (sorted, files only, one level), and anything else there.
export function referenceImages(root) {
  const dir = join(root, REFERENCE_DIR);
  if (!existsSync(dir)) return { images: [], ignored: [] };
  const images = [], ignored = [];
  for (const f of readdirSync(dir).sort()) {
    if (f.startsWith('.')) continue;
    (statSync(join(dir, f)).isFile() && imageMime(f) ? images : ignored).push(f);
  }
  return { images, ignored };
}

// "`reference/a.jpg`, `reference/b.png`": the list for prompts and the guide.
export const referenceList = (images) => images.map((f) => `\`${REFERENCE_DIR}/${f}\``).join(', ');

// Warnings for the runner log at the start of a run.
export function referenceWarnings({ images, ignored }, design) {
  const out = [];
  if (ignored.length) out.push(`ignored in ${REFERENCE_DIR}/ (not a .png, .jpg, .jpeg or .webp picture): ${ignored.join(', ')}`);
  const unnamed = images.filter((f) => !design.includes(f));
  if (unnamed.length) out.push(`DESIGN.md doesn't mention ${unnamed.join(', ')}, so nothing says what ${unnamed.length > 1 ? 'they show or are' : 'it shows or is'} for`);
  return out;
}
