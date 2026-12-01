# Archwise

Local-first architecture discovery and design. Archwise reads your repositories **statically**. It never runs their code, and never writes into them. From what it reads, it draws an evidence-backed architecture graph, then lets you:

- explore the graph, with the evidence behind every claim;
- propose changes in a **Sandbox**, with undo, comparison and rebase;
- estimate latency, availability, retries, queues and cost with a deterministic, seeded **scenario model**;
- practise system design with an **offline interviewer**, or with optional AI that you configure and consent to.

Nothing leaves your machine unless you configure an AI provider, preview exactly what would be sent, and consent.

## Install

Requires Node.js 24 or 26.

```sh
npm install -g archwise
```

## Use

```sh
archwise --serve --path /path/to/project       # open the Studio for one repository
archwise --serve --repo ../api --repo ../web    # several repositories as one workspace
archwise --graph --path .                       # the evidence-backed graph as JSON
archwise --help
```

Sessions save to a local store outside your projects:
- `~/Library/Application Support/Archwise` on macOS;
- `$XDG_DATA_HOME/archwise` on Linux, or `~/.local/share/archwise` when that is unset;
- `%LOCALAPPDATA%\Archwise` on Windows.

## Documentation

- [User guide](https://github.com/andrecoliveira/archwise/blob/main/docs/user-guide.md)
- [Security and privacy](https://github.com/andrecoliveira/archwise/blob/main/docs/security.md)
- [Operations: data, backup, upgrade, uninstall](https://github.com/andrecoliveira/archwise/blob/main/docs/operations.md)
- [Troubleshooting](https://github.com/andrecoliveira/archwise/blob/main/docs/troubleshooting.md)

Apache-2.0.
