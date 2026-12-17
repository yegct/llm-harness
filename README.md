# llm-harness

A prompt-to-finished-project harness for browser tech demos, which also
work on phones and tablets. You write a design document; a local model
plans the project, writes its own checks, implements, judges and replans
until it decides the project is done. The harness only orchestrates,
enforces limits and runs checks the model can't change. The goal is to let
you build tech demos with your own local LLM setup.

The harness itself was written using Claude. The whole project is,
deliberately, AI slop.

**This is most likely only useful to its author.** It is built around one
person's particular setup: specific machines, GPU and driver quirks, a
local model server, a NAS, and separate Unix users. It is published as it
is, not as a general tool. You are welcome to read it or borrow ideas, but
expect to rewrite the machine-specific parts to get anything running.

## Documentation

See [INSTRUCTIONS.md](INSTRUCTIONS.md) for the operating manual: setup,
starting runs, leaving notes, pausing, and reopening a finished run.

## License

The harness itself is licensed under the MIT license; see
[LICENSE](LICENSE).

The license covers only this project, not what it produces. Anything created
by running the harness belongs to the person who ran it.
