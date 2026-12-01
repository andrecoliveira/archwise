# Troubleshooting

Each entry gives what you see, why it happens, and what to do. Archwise never prints file contents or secrets, so messages name settings and codes, not values.

## Starting

| You see | Why | Do |
|---|---|---|
| npm warns `EBADENGINE`, or Archwise fails to start | Node.js is not 24 or 26 | Install Node.js 24 or 26 |
| `Browser launch failed; open the local session URL manually.` | The system could not open a browser | Open the printed `Local session URL` yourself, or use `--no-open` |
| The session URL says "Invalid or used bootstrap token" | The one-time link was already used | Restart `archwise --serve` for a new link |
| `Browser assets are not built; serving JSON API only.` | A repository build without `pnpm build` | Run `pnpm build`; the npm package always includes the Studio |
| macOS asks for access to Documents or Desktop | The project is in a protected folder | Allow access for your terminal |

## Scanning

| You see | Why | Do |
|---|---|---|
| Scan notes list skipped files or a truncated scan | A budget was reached: size, count, depth or time | Point `--path` or `--repo` at the repositories you need. The notes give a reason category for each skipped path. |
| A component you expected is missing | Nothing in the files states it, or its file type is not analyzed | Check **Scan notes**. Archwise only shows what the evidence states. |
| A relation looks wrong | It was inferred by a rule | Reject it in **Across repositories**. Your verdict is kept and never changes the evidence. |
| `--watch` stops on Linux with a watcher error | The inotify watch limit was reached | `sudo sysctl fs.inotify.max_user_watches=524288`, or watch a narrower root |

## Saving and sessions

| You see | Why | Do |
|---|---|---|
| Exit code 2: the store is from a newer Archwise | You ran an older version after a newer one | Upgrade, or use `--no-store`. Downgrading is covered in [operations](operations.md#upgrade-and-downgrade). With `--watch`, the Studio starts without the store and prints the same message. |
| Exit code 2: the data directory is not writable | Permissions, or the path is a file | Fix the permissions, or set `ARCHWISE_DATA_DIR`. With `--watch`, the Studio starts without the store and prints the same message. |
| "The local store directory is inside the analyzed project; sessions are not saved in this run." | The data directory is inside the analyzed project | Set `ARCHWISE_DATA_DIR` outside the project |
| "Not saved — the local store could not write…" | The disk is full, or another program holds the store | Free space, or close the other program. Your changes stay in the page and save on the next change. |
| "This session was deleted elsewhere" | Another window deleted it | Reload |
| An imported Sandbox is refused | The file was changed after export, is from another project, or is not valid | The message names the reason; nothing was replaced |
| "Store file was corrupt; moved to …. Started a fresh store." | The store file was damaged | A fresh store started, and the old file was kept beside it. See [operations](operations.md#recovery). |

## Optional AI

| You see | Why | Do |
|---|---|---|
| No **AI assistant** in the Sandbox | No provider is configured | Set `ARCHWISE_AI_PROVIDER` and its variables ([AI coach](ai-coach.md#configuring-optional-ai)) |
| `AI not configured: …` at start | A setting is missing or invalid; the message names which | Fix that setting and restart |
| "The AI provider could not be reached" | The endpoint is down, or a proxy blocks it | Check the endpoint. Behind a proxy, set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1`. |
| "Preview the context again" | The preview is missing or more than 10 minutes old | Preview again |
| "AI is turned off for this session." | **Turn off AI for this session** was used, or Archwise started with `--no-ai` | Restart `archwise --serve` without `--no-ai` |
| "Nothing was sent: this request needs your consent…" | Consent does not cover every kind of data in the preview | Tick the consent box for this preview |

## Still stuck

Open an issue with the command you ran, the Archwise version (`archwise --version`), your operating system and the message, but **no source code, paths or secrets**. Report security problems privately ([SECURITY](../SECURITY.md)).
