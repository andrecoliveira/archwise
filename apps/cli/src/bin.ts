#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { resolveDataDir, StoreUnavailableError } from '@archwise/storage';
import type { SessionService } from '@archwise/application';
import { filesystemInventory, resolveRoots } from '@archwise/discovery';
import {
  DEFAULT_BUDGETS,
  analysisInputs,
  analyzerInputs,
  runAnalyzers,
  type AnalysisResult,
  type InventoryProgress,
  type InventoryResult,
  type RootRequest,
} from '@archwise/application';
import { BUILTIN_ANALYZERS } from '@archwise/analyzers';
import { buildArchitectureGraph, type ArchitectureGraph } from './graph.js';
import {
  formatInventorySummary,
  portableInventory,
  rootErrorMessage,
  runScan,
  scanRecord,
  scanSummary,
} from './inventory-output.js';
import { parseCli } from './index.js';
import { WorkspaceFileError, formatWorkspaceFile, loadWorkspaceFile } from './workspace-file.js';
import { StudioFeed, startLocalGraphServer, startStudioServer } from '@archwise/server';
import { runLiveScan, type LiveScanOutcome } from './serve.js';
import { createWatchMode } from './watch-mode.js';
import { configureAi, withoutAiCredentials } from './ai-config.js';
import { buildExcerptIndex, excerptSource } from './excerpts.js';
import {
  applyResume,
  formatSessionList,
  openScanStore,
  type ScanStore,
  probeStore,
  recordDiscovery,
  scanCache,
  storeUnavailableMessage,
} from './store-runtime.js';

const metadata: unknown = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
if (
  typeof metadata !== 'object' ||
  metadata === null ||
  !('version' in metadata) ||
  typeof metadata.version !== 'string'
) {
  throw new Error('Invalid CLI package metadata');
}

/** The built Studio assets, or undefined when only the JSON API can be served. */
async function studioAssets(): Promise<string | undefined> {
  const { stat } = await import('node:fs/promises');
  // The published package ships the Studio beside its `dist` (`../web/`); a repository build
  // finds it in the web app (`../../web/dist/`).
  for (const relative of ['../web/', '../../web/dist/']) {
    const webDistPath = resolve(fileURLToPath(new URL(relative, import.meta.url)));
    try {
      if ((await stat(resolve(webDistPath, 'index.html'))).isFile()) return webDistPath;
    } catch {
      // Try the next location; a missing bundle is reported below.
    }
  }
  process.stderr.write('Browser assets are not built; serving JSON API only.\n');
  return undefined;
}

/** Best-effort browser launch without interpreting URLs via a shell. */
function openBrowser(url: string): void {
  const executable =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'explorer.exe'
        : 'xdg-open';
  // The browser never inherits a provider credential (threat model F-3).
  const child = spawn(executable, [url], {
    detached: true,
    stdio: 'ignore',
    shell: false,
    env: withoutAiCredentials(process.env),
  });
  child.once('error', () => {
    process.stderr.write('Browser launch failed; open the local session URL manually.\n');
  });
  child.unref();
}

const command = parseCli(process.argv.slice(2), metadata.version);
if (command.kind === 'output') {
  process.stdout.write(command.result.stdout);
  process.stderr.write(command.result.stderr);
  process.exitCode = command.result.exitCode;
} else {
  const dataDir = resolveDataDir(process.env, process.platform, homedir());
  // Inputs as typed, for error messages; workspace-file entries name the file's flag.
  let rootInputs: readonly { readonly path: string; readonly flag: string }[] = command.roots;
  try {
    const home = homedir();
    const knownHomes = [home, await realpath(home).catch(() => home)];
    let roots: readonly RootRequest[] = command.roots.map(({ path }) => ({ path }));
    if (command.workspace !== null) {
      roots = await loadWorkspaceFile(command.workspace);
      rootInputs = roots.map(({ path }) => ({ path, flag: '--workspace' }));
      // The labels the scan will use (redacted, unique, `home` for the home directory).
      const resolved = new Map(
        (await resolveRoots(roots, knownHomes)).map((root) => [root.absolute, root.label]),
      );
      const labels = new Set(roots.map(({ path }) => resolved.get(path) ?? ''));
      process.stderr.write(`Workspace: ${[...labels].join(', ')}\n`);
    }
    if (command.printWorkspace) {
      // Printed, never written: the user reviews it and redirects it to a file.
      const resolved = await resolveRoots(roots, knownHomes);
      process.stdout.write(formatWorkspaceFile(resolved, process.cwd()));
      process.exit(0);
    }
    const startedAt = new Date().toISOString();
    const controller = new AbortController();
    const cancel = (): void => controller.abort();
    if (command.serve && command.resume === null) {
      // Live (Phase 5b): the Studio opens at once and follows the scan; `--resume` keeps the
      // scan-first flow below, because it needs the store before serving.
      // An unusable data directory stops `--serve` before anything opens, as before Phase 5b.
      // Roots and the data directory are checked before anything opens, so a typo or an
      // unusable store still exits 2 with the actionable message, as before Phase 5b.
      const resolvedRoots = await resolveRoots(roots, knownHomes);
      const probeNotices = command.store
        ? await probeStore(
            dataDir,
            resolvedRoots.map((root) => root.absolute),
          )
        : [];
      for (const notice of probeNotices) process.stderr.write(`${notice}\n`);
      const feed = new StudioFeed();
      // One store for the whole process: a watch-mode rescan reuses it (and its cache).
      let shared: ScanStore | null = null;
      let served = false;
      let lastService: SessionService | null = null;
      const openLiveStore = async (result: InventoryResult, fresh: boolean) => {
        shared ??= await openScanStore({
          enabled: command.store,
          dataDir,
          rootPaths: result.roots,
        }).catch((error: unknown): ScanStore => {
          if (error instanceof StoreUnavailableError) {
            return { kind: 'disabled', notices: [storeUnavailableMessage(error.reason, dataDir)] };
          }
          throw error;
        });
        const opened = shared;
        // Open notices (quarantine, backup, disabled) are printed once.
        shared = { ...opened, notices: [] };
        return {
          cache: scanCache(opened, fresh),
          record: (scan: {
            record: ReturnType<typeof scanRecord>;
            graph: ArchitectureGraph;
            analysis: AnalysisResult;
          }) => {
            const runtime = recordDiscovery(opened, {
              rootPaths: result.roots,
              scan: result,
              scanRecord: scan.record,
              graph: scan.graph,
              analysis: scan.analysis,
              keepOpen: served,
            });
            const firstRecord = !served;
            if (runtime.kind === 'ready') {
              // A rescan keeps the Sandbox session the Studio is editing (on its own base).
              if (lastService) runtime.service.continueFrom(lastService);
              lastService = runtime.service;
              served = true;
            } else if (!served) shared = { kind: 'disabled', notices: [] };
            return {
              // A rescan that could not be recorded keeps serving the sessions that work.
              sessions: runtime.kind === 'ready' ? runtime.service : lastService,
              changes: runtime.kind === 'ready' ? runtime.changes : null,
              notices: firstRecord
                ? [
                    ...runtime.notices,
                    runtime.kind === 'ready'
                      ? 'Local session store ready (outside the project). List saved sessions with --sessions.'
                      : 'Local session store disabled for this run.',
                  ]
                : runtime.notices,
            };
          },
          abandon: () => {
            if (!served && opened.kind === 'open') {
              opened.store.close();
              shared = null;
            }
            return opened.notices;
          },
        };
      };
      const scanOnce = (options: { preliminary: boolean; fresh: boolean }) =>
        runLiveScan(feed, {
          inventory: filesystemInventory,
          request: { roots, knownHomes, inputs: analyzerInputs(BUILTIN_ANALYZERS) },
          analyzers: BUILTIN_ANALYZERS,
          signal: controller.signal,
          startedAt: new Date().toISOString(),
          bytesPerFile: DEFAULT_BUDGETS.bytesPerFile,
          preliminary: options.preliminary,
          openStore: (result) => openLiveStore(result, options.fresh),
          describeError: (error) => ({
            terminal:
              rootErrorMessage(error, rootInputs) ??
              `Unable to inspect workspace: ${error instanceof Error ? error.message : 'Unknown error'}`,
            browser: 'The scan failed; see the terminal for details.',
          }),
        });
      let closing = false;
      const report = (outcome: LiveScanOutcome): void => {
        if (closing) return;
        if (outcome.kind === 'complete') {
          for (const notice of outcome.notices) process.stderr.write(`${notice}\n`);
        } else if (outcome.kind === 'failed') {
          for (const notice of outcome.notices) process.stderr.write(`${notice}\n`);
          process.stderr.write(`${outcome.message}\n`);
        }
      };
      const watchMode = command.watch
        ? createWatchMode({
            feed,
            roots: resolvedRoots.map((root) => root.absolute),
            scan: async (request) => {
              if (!request.first) process.stderr.write(`Rescanning (${request.reason})…\n`);
              // `--fresh` applies to the first scan only; Clean rescan asks for it again.
              const fresh = request.fresh || (request.first && command.fresh);
              report(await scanOnce({ preliminary: request.first, fresh }));
            },
            notify: (message) => process.stderr.write(`${message}\n`),
          })
        : null;
      const assets = await studioAssets();
      const ai = configureAi(process.env, command.ai);
      if (ai.notice) process.stderr.write(`${ai.notice}\n`);
      const server = await startStudioServer(feed, {
        ...(assets ? { webDistPath: assets } : {}),
        ...(watchMode ? { control: watchMode.control } : {}),
        ai: ai.options,
      });
      process.stdout.write(`Archwise API listening at ${server.address}\n`);
      process.stdout.write(`Local session URL: ${server.bootstrapUrl}\n`);
      if (command.open && assets) openBrowser(server.bootstrapUrl);
      process.once('SIGINT', () => {
        closing = true;
        process.stderr.write(watchMode ? 'Stopped.\n' : 'Scan cancelled.\n');
        watchMode?.stop();
        controller.abort();
        void server.close().finally(() => {
          // Closing the last connection checkpoints the WAL into archwise.db (Phase 10c), so a
          // stopped Studio leaves one complete file to back up.
          if (shared?.kind === 'open') shared.store.close();
          process.exit(130);
        });
      });
      if (watchMode) {
        await watchMode.start();
        if (!closing) {
          process.stdout.write('Watching for changes. Press Ctrl+C to stop.\n');
        }
      } else {
        report(await scanOnce({ preliminary: true, fresh: command.fresh }));
        if (!closing) process.stdout.write('Press Ctrl+C to stop.\n');
      }
    } else {
      process.once('SIGINT', cancel);
      const progress = process.stderr.isTTY
        ? (progress: InventoryProgress) =>
            process.stderr.write(
              `\rScanning ${progress.repository}… ${progress.listedEntries} entries, ` +
                `${Math.floor(progress.elapsedMs / 1000)} s\x1b[K`,
            )
        : undefined;
      let outcome;
      try {
        outcome = await runScan(filesystemInventory, {
          roots,
          knownHomes,
          inputs: analyzerInputs(BUILTIN_ANALYZERS),
          signal: controller.signal,
          ...(progress ? { onProgress: progress } : {}),
        });
      } finally {
        process.off('SIGINT', cancel);
        if (progress) process.stderr.write('\r\x1b[K');
      }
      if (outcome.kind === 'cancelled') {
        process.stderr.write('Scan cancelled.\n');
        process.exit(130);
      }
      const result = outcome.result;
      // The store opens once, before the analyzers, so unchanged analyses reuse its cache.
      const storeWanted = command.sessions || (command.serve && command.store);
      const opened = await openScanStore({
        enabled: storeWanted,
        dataDir,
        rootPaths: result.roots,
      });
      const cache = scanCache(opened, command.fresh);
      let analysis: AnalysisResult;
      process.once('SIGINT', cancel);
      try {
        analysis = runAnalyzers({
          analyzers: BUILTIN_ANALYZERS,
          repositories: analysisInputs(result),
          signal: controller.signal,
          ...(cache ? { cache } : {}),
        });
      } catch (error) {
        // The store opened before the analyzers: report what it noticed, and close it.
        for (const notice of opened.notices) process.stderr.write(`${notice}\n`);
        if (opened.kind === 'open') opened.store.close();
        if (error instanceof Error && error.name === 'AbortError') {
          process.stderr.write('Scan cancelled.\n');
          process.exit(130);
        }
        throw error;
      } finally {
        process.off('SIGINT', cancel);
      }
      const record = scanRecord(
        result,
        startedAt,
        new Date().toISOString(),
        BUILTIN_ANALYZERS.map((a) => ({ id: a.descriptor.id, version: a.descriptor.version })),
      );
      const graph = buildArchitectureGraph(result, analysis);
      const prepareRuntime = () => {
        const runtime = recordDiscovery(opened, {
          rootPaths: result.roots,
          scan: result,
          scanRecord: record,
          graph,
          analysis,
        });
        for (const notice of runtime.notices) process.stderr.write(`${notice}\n`);
        return runtime;
      };
      if (command.sessions) {
        const runtime = prepareRuntime();
        if (runtime.kind === 'ready') {
          process.stdout.write(
            formatSessionList(runtime.service.list(), runtime.service.lastScan()),
          );
          runtime.store.close();
        } else {
          process.exitCode = 1;
        }
      } else if (command.serve) {
        const runtime = prepareRuntime();
        const resumeError = command.resume === null ? null : applyResume(runtime, command.resume);
        if (resumeError !== null) {
          process.stderr.write(`${resumeError}\n`);
          if (runtime.kind === 'ready') runtime.store.close();
          process.exitCode = 2;
        } else {
          // CLI/API mode works before the browser bundle is built; serve assets if available.
          const assets = await studioAssets();
          const ai = configureAi(process.env, command.ai);
          if (ai.notice) process.stderr.write(`${ai.notice}\n`);
          const server = await startLocalGraphServer(graph, {
            ...(assets ? { webDistPath: assets } : {}),
            ai: ai.options,
            sessions: runtime.kind === 'ready' ? runtime.service : null,
            changes: runtime.kind === 'ready' ? runtime.changes : null,
            scan: scanSummary(result, startedAt),
            excerpts: excerptSource(buildExcerptIndex(graph, result), DEFAULT_BUDGETS.bytesPerFile),
          });
          process.stdout.write(`Archwise API listening at ${server.address}\n`);
          process.stdout.write(`Local session URL: ${server.bootstrapUrl}\n`);
          process.stdout.write(
            runtime.kind === 'ready'
              ? 'Local session store ready (outside the project). List saved sessions with --sessions.\n'
              : 'Local session store disabled for this run.\n',
          );
          process.stdout.write('Press Ctrl+C to stop.\n');
          if (command.open && assets) openBrowser(server.bootstrapUrl);
          // Ctrl+C closes the store, folding the WAL into archwise.db (Phase 10c).
          process.once('SIGINT', () => {
            void server.close().finally(() => {
              if (runtime.kind === 'ready') runtime.store.close();
              process.exit(130);
            });
          });
        }
      } else if (command.graph) {
        process.stdout.write(`${JSON.stringify(graph, null, 2)}\n`);
      } else if (command.json) {
        const portable = portableInventory(result);
        process.stdout.write(`${JSON.stringify(portable, null, 2)}\n`);
      } else {
        process.stdout.write(formatInventorySummary(result));
        for (const warning of result.diagnostics) process.stderr.write(`Warning: ${warning}\n`);
        for (const warning of graph.diagnostics.filter((d) => d.startsWith('Analyzer failed'))) {
          process.stderr.write(`Warning: ${warning}\n`);
        }
        process.stdout.write(
          'Run with --graph for graph JSON, --serve to open the local Studio, or --sessions to list saved sessions.\n',
        );
      }
    }
  } catch (error) {
    const rootError = rootErrorMessage(error, rootInputs);
    if (error instanceof WorkspaceFileError) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 2;
    } else if (rootError !== null) {
      process.stderr.write(`${rootError}\n`);
      process.exitCode = 2;
    } else if (error instanceof StoreUnavailableError) {
      process.stderr.write(`${storeUnavailableMessage(error.reason, dataDir)}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(
        `Unable to inspect workspace: ${error instanceof Error ? error.message : 'Unknown error'}\n`,
      );
      process.exitCode = 1;
    }
  }
}
