// watch-tui.mjs - `harness watch`: follow a run from any terminal.
//
//   harness watch             (from the project's root folder)
//
// Reads the files the runner writes (run/status.md, run/live.json,
// run/state.tsv, logs/, questions.md, inbox/) every 2 seconds and draws one
// screen at a time. Its only writes are notes into inbox/, from the Inbox
// screen (see watch-notes.mjs). Keys: 1-5 or Tab switch screens; arrows,
// PgUp/PgDn, Home/End scroll (End follows the end of a log again); t shows
// or hides the model's thinking in the session log; on the Inbox screen, a
// answers a question, n writes a note, g guides the task in progress, p / c /
// w / s send pause / continue / wrap up / stop (after a y); q quits.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import readline from 'node:readline';
import { loadData, render, SCREENS } from './watch.mjs';
import { parseNote } from './inbox.mjs';
import { noteTemplate, cleanNote, noteName, writeNote, findEditor, editInEditor, CONTROLS } from './watch-notes.mjs';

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

  const enter = () => { out.write('\x1b[?1049h\x1b[?25l'); process.stdin.setRawMode(true); process.stdin.resume(); };
  const leave = () => { process.stdin.setRawMode(false); process.stdin.pause(); out.write('\x1b[?25h\x1b[?1049l'); };
  const say = (msg) => { view.message = msg; };
  const sent = (rel) => say(`Wrote ${rel}: the runner takes it at the next task boundary (a paused run: within about a minute and a half).`);

  // Write a note in the editor; the terminal is the editor's meanwhile.
  const compose = (kind) => {
    if (kind === 'answer' && !data.questions.length) return say('There is no open question to answer; n writes a note.');
    if (kind === 'guide') {
      data = loadData(root); // the task may have ended since the last look
      if (!data.guidance) return say('No task can be guided right now: only one whose checks are locked and that hasn\'t ended. n writes an ordinary note.');
    }
    const ed = findEditor();
    if (ed.error) return say(ed.error);
    leave();
    const r = editInEditor(ed.cmd, noteTemplate(kind, data));
    enter();
    if (r.error) return say(r.error);
    const text = cleanNote(r.text);
    if (!text) return say('Nothing written: the note was empty.');
    const guide = parseNote(text).guide;
    const label = kind === 'answer' ? `answer-${(text.match(/^answer:\s*(Q\d+)/im) || [])[1] || 'question'}` : guide ? `guide-${guide}` : 'note';
    try {
      const rel = writeNote(root, noteName(label), text);
      data = loadData(root);
      if (guide && data.guidance?.task === guide) say(`Wrote ${rel}: ${guide} gets it after the model's current step, or in its next session. This screen shows when.`);
      else if (guide) say(`Wrote ${rel}: ${guide} isn't a task in progress, so the runner treats it as an ordinary note about it, at the next task boundary.`);
      else sent(rel);
    } catch (e) { say(`Could not write the note: ${e.message}`); }
  };

  const draw = () => {
    const w = out.columns || 80, h = out.rows || 24;
    last = render(data, view, w, h, Date.now(), color);
    out.write(`\x1b[H${last.lines.map((l) => `${l}\x1b[K`).join('\r\n')}\x1b[J`);
  };

  readline.emitKeypressEvents(process.stdin);
  enter(); // alternate screen, cursor hidden, keys one at a time

  return await new Promise((resolve) => {
    const timer = setInterval(() => { try { data = loadData(root); } catch {} draw(); }, REFRESH_MS);
    const quit = () => {
      clearInterval(timer);
      leave();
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
      if (key.ctrl && key.name === 'c') return quit();
      // A question at the bottom takes the next key: y sends, anything else cancels.
      if (view.confirm) {
        const c = view.confirm; view.confirm = null;
        if (str === 'y' || str === 'Y') {
          try { sent(writeNote(root, noteName(c.line), `${c.line}\n`)); data = loadData(root); } catch (e) { say(`Could not write the note: ${e.message}`); }
        } else say('Nothing sent.');
        return draw();
      }
      view.message = null;
      if (str === 'q') return quit();
      if (SCREENS[view.screen] === 'Inbox') {
        const kind = { a: 'answer', n: 'note', g: 'guide' }[str];
        if (kind) { compose(kind); return draw(); }
        const control = { c: 'continue', p: 'pause', w: 'wrap up', s: 'stop' }[str];
        if (control) { view.confirm = { line: CONTROLS[control].line, text: CONTROLS[control].ask }; return draw(); }
      }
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
