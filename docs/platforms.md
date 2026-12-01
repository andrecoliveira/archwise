# Platforms

Archwise is a Node.js command line that serves a local web Studio. It needs **Node.js 24 or 26** (the `engines` range). It has no native modules: the store uses Node's built-in `node:sqlite`.

| Platform | Status | Evidence |
|---|---|---|
| macOS (Apple silicon), Node 24 and 26 | **Supported** | CI matrix: build, unit and integration tests, performance budgets |
| Linux (Ubuntu), Node 24 and 26 | **Supported** | CI matrix, plus the browser smoke with Chrome |
| Windows, Node 24 and 26 | **Supported** | CI matrix, including the store's lock handling and the discovery tests |

## Platform behaviour

- **Paths.** Analyzed paths are stored repository-relative with `/`. Absolute roots are kept in the local store only, never in output or the API. A name containing `\` is skipped as unsupported (a walker test covers it). Roots on different Windows drives keep their drive letter in the workspace identity.
- **Data directory.**
  - macOS: `~/Library/Application Support/Archwise`.
  - Linux: `$XDG_DATA_HOME/archwise` or `~/.local/share/archwise`.
  - Windows: `%LOCALAPPDATA%\Archwise`.
  - `ARCHWISE_DATA_DIR` overrides all three. See [Operations](operations.md).
- **Opening the browser.**
  - `--serve` opens the Studio with `open` on macOS, `explorer.exe` on Windows and `xdg-open` on Linux.
  - If that fails, the terminal says so, and the printed session URL still works. `--no-open` skips it.
  - The launcher never inherits AI provider keys.
- **macOS permissions.** Archwise reads only the folders you name. macOS may ask once for access to protected folders such as Documents or Desktop. Granting it to the terminal is enough.
- **File watching** (`--watch`). It uses Node's recursive `fs.watch`, which works natively on macOS, Windows and Linux on Node 24 or later.
- **Proxies.** Archwise itself makes no network requests. Only optional AI does, and only after consent. The Claude adapter uses the official SDK, and the OpenAI-compatible adapter uses `fetch`. Proxy support follows the platform's `fetch`; environment proxy variables are not read automatically on every Node version. The default local endpoint is loopback.
- **Offline installation.** Archwise works offline after installation: no telemetry, no remote fonts, and nothing fetched at run time. Install it from a package cache or tarball (`npm install ./archwise-<version>.tgz`); packaging is Phase 11.

## Owner actions (release candidate)

- **Linux desktop.** Launch the Studio from a desktop session through `xdg-open`, which CI cannot show.
- **Windows desktop.** Launch through `explorer.exe`, and open a project under `C:\Users\…\Documents`.
- **macOS.** Grant protected-folder access on a fresh account.
- **Behind a corporate proxy.** With AI configured, confirm that the proxy's behaviour matches the notes above.
