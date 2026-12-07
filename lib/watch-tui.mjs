// watch-tui.mjs - `harness watch`: follow a run from any terminal.
//
//   harness watch             (from the project's root folder)
//
// Reads the files the runner writes (run/status.md, run/live.json,
// run/state.tsv, logs/) every 2 seconds and draws one screen at a time; it
// never changes the project. Keys: 1-4 or Tab switch screens; arrows,
// PgUp/PgDn, Home/End scroll (End follows the end of a log again); t shows
// or hides the model's thinking in the session log; q quits.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import readline from 'node:readline';
import { loadData, render, SCREENS } from './watch.mjs';

const REFRESH_MS = 2000;

export async function watchCommand(args = []) {
  const root = process.cwd();
  if (!existsSync(join(root, 'run', 'state.tsv'))) {
    console.log('harness watch: no run/state.tsv here. Run it from the root folder of a project that `harness run` has started.');
    return 2;
  }
  const out = process.stdout;
  if (!out.isTTY || !process.stdin.isTTY) {
    console.log('harness watch needs a terminal.');
    return 2;
  }
  const color = !process.env.NO_COLOR;
  const view = {
    screen: Math.max(0, Math.min(SCREENS.length - 1, (Number(args[0]) || 1) - 1)),
    // Logs follow their end; the other screens start at the top.
    scroll: SCREENS.map((n) => ({ top: 0, follow: n === 'Session' || n === 'Runner' })),
    expand: false,
  };
  let data = loadData(root);
  let last = { bodyH: 1 };

  const draw = () => {
    const w = out.columns || 80, h = out.rows || 24;
    last = render(data, view, w, h, Date.now(), color);
    out.write(`\x1b[H${last.lines.map((l) => `${l}\x1b[K`).join('\r\n')}\x1b[J`);
  };

  out.write('\x1b[?1049h\x1b[?25l'); // alternate screen, hide the cursor
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();

  return await new Promise((resolve) => {
    const timer = setInterval(() => { try { data = loadData(root); } catch {} draw(); }, REFRESH_MS);
    const quit = () => {
      clearInterval(timer);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      out.write('\x1b[?25h\x1b[?1049l');
      resolve(0);
    };
    const scrollBy = (n) => {
      const sc = view.scroll[view.screen];
      sc.top = Math.max(0, sc.top + n);
      sc.follow = false;
      draw();
      // Scrolling down to the end of a log follows it again.
      if (n > 0 && sc.top + last.bodyH >= last.total && (SCREENS[view.screen] === 'Session' || SCREENS[view.screen] === 'Runner')) sc.follow = true;
    };
    process.stdin.on('keypress', (str, key = {}) => {
      if ((key.ctrl && key.name === 'c') || str === 'q') return quit();
      const page = Math.max(1, last.bodyH - 1);
      if (/^[1-9]$/.test(str || '') && Number(str) <= SCREENS.length) { view.screen = Number(str) - 1; return draw(); }
      switch (key.name) {
        case 'tab': view.screen = (view.screen + (key.shift ? SCREENS.length - 1 : 1)) % SCREENS.length; return draw();
        case 'up': return scrollBy(-1);
        case 'down': return scrollBy(1);
        case 'pageup': return scrollBy(-page);
        case 'pagedown': return scrollBy(page);
        case 'home': { const sc = view.scroll[view.screen]; sc.top = 0; sc.follow = false; return draw(); }
        case 'end': { view.scroll[view.screen].follow = true; return draw(); }
        default: break;
      }
      if (str === 't' && SCREENS[view.screen] === 'Session') { view.expand = !view.expand; return draw(); }
      if (str === ' ') return scrollBy(page);
    });
    out.on('resize', draw);
    process.on('SIGTERM', quit);
    draw();
  });
}
