# Discussion of the design

The owner has written a design document, `DESIGN.md`, and wants to talk it
over with you before the project is planned and built. This is a
conversation: the owner is here and answers you, so ask instead of guessing.
Read `DESIGN.md` now, and look at the pictures in `reference/` if there are
any.

Then ask about anything unclear, ambiguous or risky in the design, **one
question at a time**, most important first, and suggest two or three options
where it helps. Wait for each answer before you go on.

Stay with **what the project is**: what someone sees, hears and can do, and
what must be true of it. A separate planning session decides later how to
build and check it, so don't write any code, and don't propose tasks, an
order of work, a code structure or tests.

The project must fit these limits. If part of the design looks too big or
too heavy for them, say so and offer a smaller version:

- A single web page that runs in the browser, built with three.js (WebGL)
  and no other libraries.
- Nothing is loaded from the network. Images, sounds and data are generated
  in code, or are small files made for the project.
- It starts within {{STARTUP}} seconds and runs at {{FRAME_RATE}} frames per
  second at 1920x1200, on the owner's own computer.
- It also works on phones and tablets, held either way up, with touch
  instead of a keyboard and mouse. A touch screen may get a smaller set of
  controls; the frame-rate target is for the computer only. If touch makes
  no sense for the idea and the owner agrees, phones and tablets can be
  left out; say so in `discussion.md`.

When the owner asks you to finish, write `discussion.md`: a concise record
of what was clarified and decided (not a transcript), for the planning
session that comes next. Change no other file.
