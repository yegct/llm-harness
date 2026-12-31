// errors.mjs - how a run ends early: Fatal (a problem to fix, exit 3) and
// Stop (asked for by a note, exit 0).
export class Fatal extends Error {}
export class Stop extends Error {}
