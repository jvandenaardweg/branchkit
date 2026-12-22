# Security

Please report a security problem in private, not in a public issue:
[open a private report](https://github.com/jvandenaardweg/branchkit/security/advisories/new).
Say which version you use (`branchkit --version`), what happens, and how to repeat it.

Only the newest release gets fixes: `branchkit update` installs it.

## What counts

Branchkit is for local development and trusts the machine it runs on. These are examples of
problems worth a private report:

- a branch, database or file name that makes Branchkit run SQL or a shell command it shouldn't;
- a command that drops or replaces a database that isn't Branchkit's, or without the
  confirmation it promises;
- a connection string or password that ends up in a file git tracks, in a log or in `--json`
  output that says it has none;
- an install or update that accepts a file which doesn't match its checksum.
