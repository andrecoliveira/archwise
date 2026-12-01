import { spawn } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.ARCHWISE_PLAYWRIGHT_ENTRY;
if (!modulePath)
  throw new Error('Set ARCHWISE_PLAYWRIGHT_ENTRY to the installed playwright entry point.');
const { chromium } = await import(pathToFileURL(modulePath).href);

// WCAG 2.2 AA (Phase 10c): axe-core, installed beside Playwright, checks each Studio surface.
// It is evaluated through the DevTools protocol, so the Studio's CSP stays on. Serious and
// critical violations fail the smoke; set ARCHWISE_A11Y_REPORT=1 to print every violation.
const axePath = process.env.ARCHWISE_AXE_PATH;
const axeSource = axePath ? await readFile(axePath, 'utf8') : null;
if (!axeSource && process.env.CI)
  throw new Error('Set ARCHWISE_AXE_PATH: CI runs the accessibility checks.');
const a11yChecked = [];
async function checkA11y(page, label) {
  if (!axeSource) return;
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async () => {
    const result = await globalThis.axe.run(globalThis.document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    });
    return result.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.length,
      targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
    }));
  });
  if (process.env.ARCHWISE_A11Y_REPORT) console.log(label, JSON.stringify(violations, null, 2));
  const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  assert.deepEqual(blocking, [], `Accessibility (${label}): no serious or critical WCAG violation`);
  a11yChecked.push(label);
}

// Analyze a synthetic project and an isolated store; never the repository itself.
/** 1,500 libraries with ~4,000 dependencies, a frontend and a service (Phase 5c budget). */
async function createLargeFixture() {
  const root = await mkdtemp(join(tmpdir(), 'archwise-smoke-large-'));
  const write = async (path, value) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), `${JSON.stringify(value)}\n`);
  };
  const name = (i) => `@big/p${String(i).padStart(4, '0')}`;
  await write('package.json', { name: 'big', private: true, workspaces: ['apps/*', 'packages/*'] });
  for (let i = 0; i < 1500; i += 1) {
    const dependencies = Object.fromEntries(
      [1, 7, 31]
        .map((step) => [name((i + step) % 1500), 'workspace:*'])
        .slice(0, i % 3 === 0 ? 2 : 3),
    );
    await write(`packages/p${String(i).padStart(4, '0')}/package.json`, {
      name: name(i),
      dependencies,
    });
  }
  const some = Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => [name(i * 100), 'workspace:*']),
  );
  await write('apps/web/package.json', {
    name: '@big/web',
    dependencies: { next: '15.0.0', ...some },
  });
  await write('apps/api/package.json', {
    name: '@big/api',
    dependencies: { express: '5.0.0', ...some },
  });
  return { root, dispose: () => rm(root, { recursive: true, force: true }) };
}

const fixtureRoot = await mkdtemp(join(tmpdir(), 'archwise-smoke-project-'));
const dataDir = await mkdtemp(join(tmpdir(), 'archwise-smoke-store-'));
const multiRoot = await mkdtemp(join(tmpdir(), 'archwise-smoke-multi-'));
async function writeManifest(path, manifest) {
  await mkdir(dirname(join(fixtureRoot, path)), { recursive: true });
  await writeFile(join(fixtureRoot, path), JSON.stringify(manifest));
}
await writeManifest('apps/web/package.json', {
  name: '@smoke/web',
  dependencies: { '@smoke/api': 'workspace:*' },
});
await writeManifest('apps/api/package.json', { name: '@smoke/api' });

let runner;
/** Re-evaluates `predicate` in the page until it is true or `timeout` ms pass. */
async function until(target, predicate, timeout = 5_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await target.evaluate(predicate)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function startServer(roots = ['--path', fixtureRoot]) {
  runner = spawn(process.execPath, ['apps/cli/dist/bin.js', '--serve', '--no-open', ...roots], {
    cwd: process.cwd(),
    env: { ...process.env, ARCHWISE_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const urlReady = new Promise((resolve, reject) => {
    runner.stdout.setEncoding('utf8');
    runner.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/Local session URL:\s*(https?:\/\/[^\s]+)/);
      if (match) resolve(match[1]);
    });
    runner.once('exit', (code) => reject(new Error(`Local Archwise server exited with ${code}.`)));
    runner.once('error', reject);
  });
  const timeout = AbortSignal.timeout(30_000);
  return Promise.race([
    urlReady,
    new Promise((_, reject) =>
      timeout.addEventListener('abort', () => reject(new Error('Server bootstrap timed out.')), {
        once: true,
      }),
    ),
  ]);
}
async function stopServer() {
  const exited = new Promise((resolve) => runner.once('exit', resolve));
  runner.kill('SIGTERM');
  await exited;
}

let browser;
try {
  const url = await startServer();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.ARCHWISE_BROWSER_CHANNEL
      ? { channel: process.env.ARCHWISE_BROWSER_CHANNEL }
      : {}),
  });
  // The Studio's CSP forbids eval, and Playwright's page-side polling for waitForFunction needs it
  // whenever the predicate starts out false. Poll from Node instead, so the real CSP stays on.
  const pollFromNode = (page) => {
    page.waitForFunction = async (predicate, arg, options = {}) => {
      const end = Date.now() + (options.timeout ?? 30_000);
      while (Date.now() < end) {
        if (await page.evaluate(predicate, arg)) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`waitForFunction timed out: ${String(predicate).slice(0, 160)}`);
    };
    return page;
  };
  const openPage = browser.newPage.bind(browser);
  browser.newPage = async (options) => pollFromNode(await openPage(options));
  const openContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await openContext(options);
    const contextPage = context.newPage.bind(context);
    context.newPage = async () => pollFromNode(await contextPage());
    return context;
  };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // The one-time bootstrap URL contains a private session token. Never log it.
  await page.goto(url, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Sandbox', exact: true }).click();
  await page.getByRole('button', { name: 'Add Client' }).click();
  await page.getByRole('button', { name: 'Add App Server' }).click();
  await page.getByRole('button', { name: 'Add SQL Database' }).click();
  await page.locator('.svelte-flow__node').first().waitFor();
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__node').length >= 3,
  );
  assert.equal(
    await page.locator('.svelte-flow__node').count(),
    3,
    'Three proposed components must render',
  );

  // The inspector controls the *same* persistent simulation draft.
  const inspector = page.getByRole('region', { name: 'Selected component properties' });
  await inspector.waitFor();
  await inspector.locator('#inspector-name').fill('SQL Primary');
  await inspector.locator('#inspector-capacity').fill('175');
  await inspector.locator('#inspector-capacity').press('Tab');
  await page.locator('.svelte-flow__node').getByText('SQL Primary').first().waitFor();

  const nodes = page.locator('.svelte-flow__node');
  const client = nodes.filter({ hasText: 'Client' });
  const app = nodes.filter({ hasText: 'App Server' });
  const database = nodes.filter({ hasText: 'SQL Primary' });

  let dragFallbacks = 0;
  async function link(from, to) {
    const source = from.locator('.svelte-flow__handle.source');
    const target = to.locator('.svelte-flow__handle.target');
    const a = await source.boundingBox();
    const b = await target.boundingBox();
    if (!a || !b) throw new Error('Expected visible source and target connection handles.');
    const previousCount = await page.locator('.svelte-flow__edge').count();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 18 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    if ((await page.locator('.svelte-flow__edge').count()) <= previousCount) {
      dragFallbacks += 1;
      console.log('Drag did not add an edge; testing click-to-connect fallback.');
      await source.click();
      await target.click();
      await page.waitForTimeout(400);
    }
    if ((await page.locator('.svelte-flow__edge').count()) <= previousCount) {
      const notices = await page.locator('.persistence-status').allTextContents();
      const handles = await page.locator('.svelte-flow__handle').evaluateAll((items) =>
        items.map((item) => ({
          classes: item.className,
          rect: item.getBoundingClientRect().toJSON(),
          ariaLabel: item.getAttribute('aria-label'),
        })),
      );
      console.error(
        'Connection diagnostics:',
        JSON.stringify({ notices, handles, pageErrors: errors }),
      );
      await page.screenshot({ path: '/tmp/archwise-browser-connection.png', fullPage: true });
      throw new Error('Neither drag nor click connected the selected handles.');
    }
  }
  await link(client, app);
  await link(app, database);
  assert.equal(
    await page.locator('.svelte-flow__edge').count(),
    2,
    'Two actual Svelte Flow connections must render',
  );
  // Connection arrowheads take their colour from intent tokens through var(); they must paint.
  const arrowFills = await page.evaluate(() =>
    [...globalThis.document.querySelectorAll('.svelte-flow__edge path')]
      .map((path) => path.getAttribute('marker-end'))
      .filter(Boolean)
      .map((ref) => {
        const id = decodeURIComponent(ref.replace(/^url\(['"]?#/, '').replace(/['"]?\)$/, ''));
        const marker = globalThis.document.getElementById(id);
        const shape = marker?.querySelector('polyline, path');
        return shape ? globalThis.getComputedStyle(shape).fill : 'missing';
      }),
  );
  assert.ok(arrowFills.length >= 2, 'Connections reference arrowhead markers');
  for (const fill of arrowFills) {
    assert.ok(
      !['missing', 'none', 'rgb(0, 0, 0)'].includes(fill),
      `Arrowhead paints a token colour, got ${fill}`,
    );
  }
  if (process.env.ARCHWISE_SMOKE_SCREENSHOT_DIR) {
    await page.screenshot({
      path: join(process.env.ARCHWISE_SMOKE_SCREENSHOT_DIR, 'sandbox-connections.png'),
    });
  }
  // Sandbox in pieces: proposed components stand on hatched plinths with a Proposed tag.
  await page
    .getByRole('group', { name: 'Node style' })
    .getByRole('button', { name: 'Pieces' })
    .click();
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.iso-node.proposed').length === 3,
  );
  assert.equal(
    await page.locator('.proposed-tag').count(),
    3,
    'Every proposed piece says Proposed',
  );
  // Switching style re-frames the view (positions stay): every proposed piece is visible.
  // Polled from Node: page-side polling would need eval, which the Studio's CSP forbids.
  assert.ok(
    await until(page, () => {
      const pane = globalThis.document.querySelector('.svelte-flow')?.getBoundingClientRect();
      const pieces = [...globalThis.document.querySelectorAll('.iso-node.proposed')];
      return (
        pane !== undefined &&
        pieces.length === 3 &&
        pieces.every((n) => {
          const b = n.getBoundingClientRect();
          return (
            b.top >= pane.top - 1 &&
            b.bottom <= pane.bottom + 1 &&
            b.left >= pane.left - 1 &&
            b.right <= pane.right + 1
          );
        })
      );
    }),
    'Every proposed piece is framed after the style switch',
  );
  assert.equal(
    await page.locator('.pl .hatched').count(),
    3,
    'Proposed pieces stand on hatched plinths',
  );
  // Connections survive the style switch (they re-render with the new nodes).
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__edge').length === 2,
  );
  if (process.env.ARCHWISE_SMOKE_SCREENSHOT_DIR) {
    await page.screenshot({
      path: join(process.env.ARCHWISE_SMOKE_SCREENSHOT_DIR, 'sandbox-pieces.png'),
    });
  }
  await page
    .getByRole('group', { name: 'Node style' })
    .getByRole('button', { name: 'Cards' })
    .click();
  await page.locator('.archwise-node-head').first().waitFor();
  if (dragFallbacks > 0) {
    console.warn(
      `${dragFallbacks} connections required click-to-connect; drag remains unverified.`,
    );
  }

  await page.locator('.archwise-edge-pill').filter({ hasText: 'DB' }).click();
  const connectionPanel = page.getByRole('region', { name: 'Connection intent editor' });
  await connectionPanel.waitFor();
  await connectionPanel.locator('#edge-intent').selectOption('REQ');
  await page.locator('.archwise-edge-pill').filter({ hasText: 'REQ' }).first().waitFor();
  await connectionPanel.locator('#edge-intent').selectOption('DB');

  // A/B must reflect the *effective* capacity of a horizontally scaled service.
  const appNodeId = await app.getAttribute('data-id');
  assert(appNodeId, 'App Server requires a stable Svelte Flow node ID');
  await app.click();
  const replicaInput = inspector.locator('#inspector-replicas');
  await replicaInput.waitFor();
  const simulation = page.locator('.simulation-panel');
  await simulation.locator(':scope > summary').click();
  await simulation.locator('.scenario-fields input[type="number"]').fill('200');
  await simulation.locator('.scenario-fields select').selectOption(appNodeId);
  await simulation.getByRole('button', { name: 'Save current as A' }).click();
  await replicaInput.fill('3');
  await replicaInput.press('Tab');
  await simulation.getByRole('button', { name: 'Save current as B' }).click();
  await simulation.getByText('A → B: +75.0 completed requests/second').waitFor();

  // Phase 8b: the scenario model runs the same Sandbox with provenance-labelled results; a
  // template adds its own column and warnings, and nothing claims to be measured.
  await page.getByText('Scenario model: latency, availability, retries, queues and cost').click();
  const workbench = page.getByRole('region', { name: 'Scenario model' });
  await workbench.getByRole('table', { name: 'Results (estimates)' }).waitFor();
  await checkA11y(page, 'Scenario model');
  assert.ok(
    (await workbench.getByText('estimated from defaults').count()) > 0,
    'Results built on defaults say so',
  );
  await workbench.getByLabel('Template').selectOption('growth-10x');
  await workbench.getByRole('columnheader', { name: '10× traffic growth' }).waitFor();
  await workbench.getByRole('list', { name: 'Warnings for 10× traffic growth' }).waitFor();
  await workbench.getByLabel('Template').selectOption('baseline');
  await page.getByText('Scenario model: latency, availability, retries, queues and cost').click();

  // Phase 9a: a whole interview with every request off the machine refused. The interviewer
  // is local rules; it must work with the network denied.
  const offMachine = [];
  const denyRemote = (route) => {
    const host = new URL(route.request().url()).hostname;
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') return route.continue();
    offMachine.push(host);
    return route.abort();
  };
  await page.route('**/*', denyRemote);
  // page.route sees HTTP only; WebSockets need their own route.
  const denyRemoteSocket = (socket) => {
    const host = new URL(socket.url()).hostname;
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]')
      return socket.connectToServer();
    offMachine.push(host);
    return socket.close();
  };
  await page.routeWebSocket(/.*/, denyRemoteSocket);
  await page.locator('summary', { hasText: 'Interview practice' }).click();
  const interview = page.getByRole('region', { name: 'Interview practice' });
  await interview.getByRole('button', { name: 'Start interview' }).click();
  await interview.getByRole('button', { name: 'First question' }).click();
  const question = interview.getByRole('article', { name: 'Current question' });
  await question.getByRole('button', { name: 'Hint' }).click();
  await question.getByRole('list', { name: 'Hints' }).waitFor();
  await question.getByLabel('Your answer').fill('Checkout must stay fast and available.');
  await question.getByRole('button', { name: 'Save answer' }).click();
  await interview.getByRole('button', { name: 'Next question' }).click();
  await interview.getByRole('button', { name: 'Skip' }).click();
  await interview.getByRole('button', { name: 'Finish and review' }).click();
  await interview.getByRole('table', { name: /Review/ }).waitFor();
  await interview.getByText(/Next practice:/).waitFor();
  await checkA11y(page, 'Interview review');
  assert.deepEqual(offMachine, [], 'The interview made no request off the machine');
  await page.unroute('**/*', denyRemote);
  await page.unrouteAll?.({ behavior: 'wait' });
  await page.locator('summary', { hasText: 'Interview practice' }).click();

  // The Sandbox autosaves to the local session store; read it back through the API. Since
  // Phase 7a it is an operation log: the smoke replays it (domain build) to the state shown.
  const { replay } = await import(
    pathToFileURL(join(process.cwd(), 'packages/domain/dist/index.js')).href
  );
  const stateDocument = (saved, graph = { nodes: [], edges: [] }) => {
    if (saved === null || saved.version !== 2) return saved;
    const operations = saved.edits.slice(0, saved.cursor).flatMap((edit) => edit.operations);
    const result = replay(
      {
        nodes: graph.nodes.map((node) => ({ id: node.id, label: node.label })),
        edges: graph.edges.map((edge) => ({
          id: edge.id,
          source: edge.source,
          target: edge.target,
        })),
      },
      operations,
    );
    assert(result.ok, 'The saved Sandbox history must replay');
    const { nodes, links, assumptions: a } = result.state;
    return {
      history: saved,
      state: result.state,
      nodes,
      connections: links,
      draft: {
        inputRps: a.inputRps,
        capacities: a.capacity,
        replicas: a.replicas,
        latencies: a.latency,
        hitRates: a.hitRate,
        failed: a.failed,
        savedA: saved.scenarios.savedA,
        savedB: saved.scenarios.savedB,
      },
    };
  };
  const savedDocument = async (target = page) => {
    const saved = await target.evaluate(async () => {
      const current = await (await fetch('/api/v1/sessions/current')).json();
      if (!current.id) return null;
      const response = await fetch(`/api/v1/sessions/${current.id}`);
      if (!response.ok) return null;
      const graph = await (await fetch('/api/v1/graph')).json();
      return { sandbox: JSON.parse((await response.json()).sandbox), graph };
    });
    return saved === null ? null : stateDocument(saved.sandbox, saved.graph);
  };
  async function waitForDocument(predicate, label, target = page) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const doc = await savedDocument(target);
      if (doc && predicate(doc)) return doc;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for saved document: ${label}`);
      await target.waitForTimeout(250);
    }
  }
  await waitForDocument(
    (doc) =>
      doc.nodes.length === 3 &&
      doc.connections.length === 2 &&
      doc.nodes.some((n) => n.label === 'SQL Primary') &&
      doc.draft.capacities[doc.nodes.find((n) => n.label === 'SQL Primary').id] === 175 &&
      doc.draft.savedA &&
      doc.draft.savedB,
    'three components, two connections and A/B',
  );
  await page.locator('.save-indicator').filter({ hasText: 'All changes saved' }).waitFor();
  const before = await savedDocument();
  assert.equal(before.connections.find((e) => e.intent === 'DB')?.intent, 'DB');
  assert.equal(before.draft.replicas[appNodeId], 3);
  assert(before.draft.savedA && before.draft.savedB, 'Saved A/B snapshots must be persisted');

  await page.reload({ waitUntil: 'load' });
  // A project with components opens in Explore; the saved Sandbox is one tab away.
  await page.getByRole('button', { name: 'Explore', exact: true, pressed: true }).waitFor();
  await checkA11y(page, 'Explore');
  await page.getByRole('button', { name: 'Sandbox', exact: true }).click();
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__node').length === 3,
  );
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__edge').length === 2,
  );
  await checkA11y(page, 'Sandbox');
  const after = await savedDocument();
  assert.equal(after.nodes.length, 3);
  assert.equal(after.connections.length, 2);
  assert(after.nodes.some((n) => n.label === 'SQL Primary'));
  assert.deepEqual(after.draft.capacities, before.draft.capacities);
  assert.deepEqual(after.draft.replicas, before.draft.replicas);

  // Switching to Explore drops a selected Sandbox component.
  await page.locator('.svelte-flow__node').filter({ hasText: 'App Server' }).click();
  await page.getByRole('button', { name: 'Explore', exact: true }).click();
  await page
    .getByRole('complementary', { name: 'Component inspector' })
    .getByText('Select a component on the canvas or in the list')
    .waitFor();
  await page.getByRole('button', { name: 'Sandbox', exact: true }).click();
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__edge').length === 2,
  );
  // Prove that manual dragging changes the persisted model position.
  const appId = before.nodes.find((node) => node.label === 'App Server')?.id;
  assert(appId, 'Expected an App Server in the saved Sandbox');
  const dragTarget = page
    .locator('.svelte-flow__node')
    .filter({ hasText: 'App Server' })
    .locator('.archwise-node-head');
  const card = await dragTarget.boundingBox();
  assert(card, 'Expected a draggable custom node card');
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.down();
  await page.mouse.move(card.x + card.width / 2 + 62, card.y + card.height / 2 + 38, { steps: 16 });
  await page.mouse.up();
  const previousApp = before.nodes.find((node) => node.id === appId);
  assert(previousApp, 'App Server needs an original saved position');
  await waitForDocument((doc) => {
    const node = doc.nodes.find((item) => item.id === appId);
    return node && (node.x !== previousApp.x || node.y !== previousApp.y);
  }, 'dragged App Server position');
  const moved = await savedDocument();
  const movedApp = moved.nodes.find((node) => node.id === appId);
  assert(movedApp && previousApp, 'App Server must remain in the saved document');
  assert(
    movedApp.x !== previousApp.x || movedApp.y !== previousApp.y,
    'Dragging a node should persist its new canvas position.',
  );
  // Phase 7a: a drag is one step; Undo puts the component back, Redo moves it again.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForDocument((doc) => {
    const node = doc.nodes.find((item) => item.id === appId);
    return node && node.x === previousApp.x && node.y === previousApp.y;
  }, 'undone drag');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForDocument((doc) => {
    const node = doc.nodes.find((item) => item.id === appId);
    return node && node.x === movedApp.x && node.y === movedApp.y;
  }, 'redone drag');
  // Phase 10c (WCAG 2.5.7): Shift+Arrow moves the selected component without dragging.
  await page.locator('.svelte-flow__node').filter({ hasText: 'App Server' }).click();
  await page.keyboard.press('Shift+ArrowRight');
  await waitForDocument((doc) => {
    const node = doc.nodes.find((item) => item.id === appId);
    return node && node.x === movedApp.x + 20 && node.y === movedApp.y;
  }, 'App Server moved by the keyboard');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForDocument((doc) => {
    const node = doc.nodes.find((item) => item.id === appId);
    return node && node.x === movedApp.x;
  }, 'keyboard move undone');

  // The actual browser download and file import must round-trip without a server.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON' }).click();
  const download = await downloadPromise;
  const exportedText = await readFile(await download.path(), 'utf8');
  const exported = stateDocument(JSON.parse(exportedText));
  assert.equal(exported.history.format, 'archwise-sandbox');
  assert.equal(exported.history.version, 2);
  assert.equal(exported.nodes.length, 3);
  assert.equal(exported.connections.length, 2);

  await page.getByRole('button', { name: 'Clear canvas' }).click();
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__node').length === 0,
  );
  // Phase 7a: clearing is one edit of the log, so Undo brings the components back.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__node').length === 3,
  );
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__node').length === 0,
  );
  await page.locator('#sandbox-import').setInputFiles({
    name: 'archwise-sandbox.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exportedText),
  });
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__node').length === 3,
  );
  await page.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__edge').length === 2,
  );
  const imported = await waitForDocument(
    (doc) => doc.nodes.length === 3 && doc.connections.length === 2,
    'imported Sandbox autosaved',
  );
  assert.equal(imported.connections.length, 2);
  assert(imported.nodes.some((node) => node.label === 'SQL Primary'));
  assert.equal(imported.draft.replicas[appNodeId], 3);
  assert(imported.draft.savedA && imported.draft.savedB);

  // Phase 7b: the discovered graph, shown beside the proposal, can be marked removed and noted
  // on in the Sandbox, without changing the real graph; undo takes it back.
  await page.getByLabel('Show the discovered graph').check();
  const apiCard = page.locator('.svelte-flow__node').filter({ hasText: '@smoke/api' }).first();
  await apiCard.waitFor();
  await apiCard.click();
  const proposalPanel = page.getByRole('region', { name: 'Discovered component in this Sandbox' });
  await proposalPanel.getByRole('button', { name: 'Mark removed' }).click();
  await apiCard.getByText('Removed in Sandbox').waitFor();
  await page.locator('.notes-panel > summary').click();
  await page.locator('#note-text').fill('Retire after the migration');
  await page.getByRole('button', { name: 'Add note' }).click();
  await page
    .getByRole('list', { name: 'Sandbox notes' })
    .getByText('Retire after the migration')
    .waitFor();
  const marked = await waitForDocument(
    (doc) => doc.state.removed.nodes.length === 1 && doc.state.annotations.length === 1,
    'removed component and note saved',
  );
  assert.equal(marked.state.annotations[0].target, marked.state.removed.nodes[0]);
  // Phase 7c: the comparison says what the proposal changes, from fixed rules.
  await page.getByText('Compare with the discovered graph').click();
  await page
    .getByRole('list', { name: 'What this Sandbox changes' })
    .getByText(/Removes 1 discovered component/)
    .waitFor();
  await page.getByText('Compare with the discovered graph').click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForDocument(
    (doc) => doc.state.removed.nodes.length === 0 && doc.state.annotations.length === 0,
    'undone proposal',
  );
  assert.equal(await apiCard.getByText('Removed in Sandbox').count(), 0);
  await page.getByLabel('Show the discovered graph').uncheck();

  // A new launch starts a fresh session; the previous one can be resumed as it was.
  await page.locator('.save-indicator').filter({ hasText: 'All changes saved' }).waitFor();
  const previous = await savedDocument();
  await page.close();
  await stopServer();
  await writeManifest('packages/shared/package.json', { name: '@smoke/shared' });
  const secondUrl = await startServer();
  const resumedPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  resumedPage.on('pageerror', (error) => errors.push(error.message));
  await resumedPage.goto(secondUrl, { waitUntil: 'load' });
  await resumedPage.getByRole('button', { name: 'Sandbox', exact: true }).click();
  assert.equal(
    await resumedPage.locator('.svelte-flow__node').count(),
    0,
    'A new launch must start with an empty Sandbox',
  );
  await resumedPage.getByRole('button', { name: 'Sessions' }).click();
  const panel = resumedPage.getByRole('dialog', { name: 'Sessions' });
  const row = panel.locator('.session-row').first();
  await row.waitFor();
  await row.getByText('A/B').waitFor();
  await row.getByText('Architecture changed').waitFor();
  await row.getByRole('button', { name: 'Resume' }).click();
  // Resuming reloads the graph but keeps the mode the person chose.
  await resumedPage.getByRole('button', { name: 'Sandbox', exact: true, pressed: true }).waitFor();
  await resumedPage.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__edge').length === 2,
  );
  await resumedPage.getByText('Architecture changed since this session started').waitFor();
  const resumed = await savedDocument(resumedPage);
  assert.deepEqual(resumed, previous, 'Resuming restores the saved Sandbox exactly');
  // Phase 7d: the canvas says it shows a proposal and names its base; a rebase moves the
  // session onto the current graph (adding a package leaves nothing in conflict).
  const band = resumedPage
    .getByRole('note')
    .filter({ hasText: 'Sandbox proposal · based on revision' });
  await band.waitFor();
  const bandBefore = await band.textContent();
  await resumedPage.getByRole('button', { name: 'Rebase onto the current graph' }).click();
  await resumedPage
    .getByText('Architecture changed since this session started')
    .waitFor({ state: 'detached' });
  await resumedPage.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__edge').length === 2,
  );
  assert.notEqual(await band.textContent(), bandBefore, 'The rebased session names its new base');
  const rebased = await savedDocument(resumedPage);
  assert.equal(rebased.nodes.length, previous.nodes.length, 'A rebase keeps the proposal');

  // Untrusted labels render as text, never as markup.
  const hostile = '<img src=x onerror=alert(1)>';
  await resumedPage.getByRole('button', { name: 'Sessions' }).click();
  const reopened = resumedPage.getByRole('dialog', { name: 'Sessions' });
  await reopened.locator('.session-row').first().getByRole('button', { name: 'Rename' }).click();
  await reopened.locator('.session-row input').fill(hostile);
  await reopened.getByRole('button', { name: 'Save' }).click();
  await reopened.getByText(hostile).waitFor();
  assert.equal(await reopened.locator('img').count(), 0, 'Session labels must not render HTML');

  // Deleting the open session switches to a fresh, empty session.
  await reopened.locator('.session-row').first().getByRole('button', { name: 'Delete' }).click();
  await reopened.getByRole('button', { name: 'Confirm delete' }).click();
  await resumedPage.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__node').length === 0,
  );
  await resumedPage.waitForTimeout(1500);
  assert.notEqual(
    await resumedPage.locator('.save-indicator').getAttribute('data-state'),
    'unsaved',
    'Deleting the open session must not leave failed saves',
  );

  // Switching sessions must never replay the last catalog addition into the next session.
  const countSessions = () =>
    resumedPage.evaluate(
      async () => (await (await fetch('/api/v1/sessions')).json()).sessions.length,
    );
  await resumedPage.getByRole('button', { name: 'Add Cache' }).click();
  await waitForDocument((doc) => doc.nodes.length === 1, 'cache added', resumedPage);
  const sessionsBefore = await countSessions();
  await resumedPage.getByRole('button', { name: 'Sessions' }).click();
  await resumedPage
    .getByRole('dialog', { name: 'Sessions' })
    .getByRole('button', { name: 'New session' })
    .click();
  await resumedPage.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__node').length === 0,
  );
  await resumedPage.waitForTimeout(1500);
  assert.equal(
    await resumedPage.locator('.svelte-flow__node').count(),
    0,
    'A new session must not replay the last catalog addition',
  );
  assert.equal(await countSessions(), sessionsBefore, 'An unedited new session must not persist');

  // An edit made just before "Refresh graph" is saved, not dropped.
  await resumedPage.getByRole('button', { name: 'Add Client' }).click();
  const freshInspector = resumedPage.getByRole('region', { name: 'Selected component properties' });
  await freshInspector.locator('#inspector-name').fill('Edge Client');
  await resumedPage.getByRole('button', { name: 'Refresh graph' }).click();
  await waitForDocument(
    (doc) => doc.nodes.length === 1 && doc.nodes[0].label === 'Edge Client',
    'edit before refresh saved',
    resumedPage,
  );

  // The Sessions panel works from the keyboard and returns focus on Escape.
  const sessionsButton = resumedPage.getByRole('button', { name: 'Sessions' });
  await sessionsButton.focus();
  await resumedPage.keyboard.press('Enter');
  const keyboardDialog = resumedPage.getByRole('dialog', { name: 'Sessions' });
  await keyboardDialog.waitFor();
  assert(
    await keyboardDialog.evaluate((el) => el.contains(globalThis.document.activeElement)),
    'Opening Sessions moves focus into the panel',
  );
  await resumedPage.keyboard.press('Escape');
  await keyboardDialog.waitFor({ state: 'detached' });
  assert.equal(
    await resumedPage.evaluate(() => globalThis.document.activeElement?.textContent?.trim()),
    'Sessions',
    'Closing Sessions returns focus to its button',
  );

  // A stored Sandbox that cannot be restored is never overwritten by later edits.
  await resumedPage.evaluate(async () => {
    const { id } = await (await fetch('/api/v1/sessions/current')).json();
    await fetch(`/api/v1/sessions/${id}/sandbox`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'archwise-sandbox',
        version: 1,
        projectSignature: 'foreign-project',
        nodes: [],
        connections: [],
        draft: {},
      }),
    });
  });
  await resumedPage.reload({ waitUntil: 'load' });
  await resumedPage
    .locator('.save-indicator')
    .filter({ hasText: 'could not be restored' })
    .waitFor();
  await resumedPage.getByRole('button', { name: 'Sandbox', exact: true }).click();
  await resumedPage.getByRole('button', { name: 'Add Worker' }).click();
  await resumedPage.waitForTimeout(1500);
  const untouched = await savedDocument(resumedPage);
  assert.equal(
    untouched.projectSignature,
    'foreign-project',
    'An unrestorable session must not be overwritten',
  );

  // Several repositories: one graph, repository labels on nodes, and the header scan summary.
  for (const [name, manifest] of [
    ['api', { name: '@smoke/api' }],
    ['web', { name: '@smoke/web', dependencies: { '@smoke/api': 'workspace:*' } }],
  ]) {
    await mkdir(join(multiRoot, name), { recursive: true });
    await writeFile(join(multiRoot, name, 'package.json'), JSON.stringify(manifest));
  }
  await stopServer();
  const multiUrl = await startServer([
    '--repo',
    join(multiRoot, 'api'),
    '--repo',
    join(multiRoot, 'web'),
    '--no-store',
  ]);
  const multiPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  multiPage.on('pageerror', (error) => errors.push(error.message));
  await multiPage.goto(multiUrl, { waitUntil: 'load' });
  await multiPage.getByRole('button', { name: 'Explore', exact: true }).click();
  for (const [name, repository] of [
    ['@smoke/api', 'api'],
    ['@smoke/web', 'web'],
  ]) {
    await multiPage
      .locator('.svelte-flow__node')
      .filter({ hasText: name })
      .filter({ hasText: 'Library' })
      .filter({ hasText: repository })
      .waitFor();
  }
  await multiPage.waitForFunction(
    () => globalThis.document.querySelectorAll('.svelte-flow__edge').length >= 1,
  );
  await multiPage.locator('.topbar-workspace').getByText('2 repositories').waitFor();
  await multiPage.locator('.revision-chip > summary').click();
  const scanPanel = multiPage.getByRole('group', { name: 'Scan details' });
  await scanPanel.getByText('api: 1 manifest').waitFor();
  await scanPanel.getByText('web: 1 manifest').waitFor();
  await multiPage.locator('.revision-chip > summary').click();
  // Phase 6c: the dependency between the two repositories is listed, with why it is held.
  await multiPage.getByText('Across repositories · 1 relation, 0 ambiguous, 0 unresolved').click();
  const crossPanel = multiPage.getByRole('region', { name: 'Relations across repositories' });
  await crossPanel.getByText('@smoke/web → @smoke/api').waitFor();
  await crossPanel.getByText('Confirmed: evidence names both ends').waitFor();
  assert.equal(
    await crossPanel.getByRole('button', { name: 'Confirm' }).count(),
    0,
    'Without the store, attestations cannot be made',
  );
  // Libraries only: the Studio says so and opens on All packages.
  await multiPage.getByText('No frontends, services or infrastructure were recognized').waitFor();

  // A system project: the System view shows frontends, services and infrastructure.
  const { SYSTEM_FIXTURE, createFixture } = await import(
    pathToFileURL(join(process.cwd(), 'packages/test-fixtures/dist/index.js')).href
  );
  // A long package name and an unsupported Compose variant exercise truncation and Scan notes.
  const LONG_NAME =
    'demo-with-a-very-long-package-name-that-keeps-going-and-going-to-eighty-characters';
  const system = await createFixture({
    ...SYSTEM_FIXTURE,
    'examples/demo/package.json': SYSTEM_FIXTURE['examples/demo/package.json'].replace(
      '"demo"',
      `"${LONG_NAME}"`,
    ),
    'compose.prod.yaml': 'services:\n  api:\n    image: node:22\n',
    // A public API call no rule resolves, so Details lists it under "Calls not resolved".
    'apps/web/src/status.ts':
      "export const status = () => fetch('https://status.example.com/ping');\n",
  });
  try {
    await stopServer();
    const systemUrl = await startServer(['--path', system.root, '--no-store']);
    const systemPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    systemPage.on('pageerror', (error) => errors.push(error.message));
    systemPage.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console: ${message.text()}`);
    });
    // The Studio never contacts anything but its own local server (fonts are bundled).
    const origin = new URL(systemUrl).origin;
    const remote = [];
    systemPage.on('request', (request) => {
      const url = new URL(request.url());
      if (url.protocol !== 'data:' && url.origin !== origin) remote.push(request.url());
    });
    await systemPage.goto(systemUrl, { waitUntil: 'load' });
    // First load: dark theme, Explore (the project has components), the bundled font.
    assert.equal(
      await systemPage.evaluate(() => globalThis.document.documentElement.dataset.theme),
      'dark',
    );
    await systemPage.getByRole('button', { name: 'Explore', exact: true, pressed: true }).waitFor();
    await systemPage.evaluate(() => globalThis.document.fonts.ready);
    assert.ok(
      await systemPage.evaluate(() => globalThis.document.fonts.check('13px "JetBrains Mono"')),
      'JetBrains Mono is loaded from the bundle',
    );
    assert.match(
      await systemPage.evaluate(
        () => globalThis.getComputedStyle(globalThis.document.body).fontFamily,
      ),
      /JetBrains Mono/,
    );
    await systemPage.getByRole('button', { name: 'Explore', exact: true }).click();
    const viewControl = systemPage.getByRole('group', { name: 'Graph view' });
    assert.equal(
      await viewControl.getByRole('button', { name: 'System' }).getAttribute('aria-pressed'),
      'true',
      'The System view is the default',
    );
    // Phase 5b: the Studio followed the live scan to completion, with no lost connection.
    assert.deepEqual(
      await systemPage.evaluate(async () => {
        const response = await fetch('/api/v1/status', { credentials: 'same-origin' });
        const status = await response.json();
        return [status.graph.stage, status.done];
      }),
      ['complete', { ok: true }],
    );
    assert.equal(await systemPage.getByText('Connection lost; reconnecting…').count(), 0);
    assert.equal(await systemPage.locator('.live-banner').count(), 0);
    const canvasNodes = systemPage.locator('.svelte-flow__node');
    // Phase 4 PR 2b: the topic and the job appear in the System view as components.
    for (const label of [
      '@shop/web',
      '@shop/admin',
      '@shop/api',
      '@shop/worker',
      'Stripe',
      'BullMQ',
      'emails',
      '0 * * * *',
      // Phase 4 PR 3a: a Kubernetes StatefulSet and a CronJob.
      'rabbitmq',
      '30 2 * * *',
    ]) {
      await canvasNodes.filter({ hasText: label }).first().waitFor();
    }
    assert.equal(
      await systemPage.locator('.iso-piece[data-piece="topic"]').count(),
      1,
      'The topic draws the conveyor piece in its own fill',
    );
    await canvasNodes.filter({ hasText: 'PostgreSQL' }).first().waitFor();
    assert.equal(
      await canvasNodes.filter({ hasText: '@shop/db' }).count(),
      0,
      'Libraries are hidden in the System view',
    );
    await systemPage.waitForFunction(
      () => globalThis.document.querySelectorAll('.svelte-flow__edge').length >= 6,
    );
    // After the automatic layout, the whole System view fits on screen.
    const viewport = await systemPage.locator('.svelte-flow').boundingBox();
    await systemPage.waitForFunction(
      () => {
        const pane = globalThis.document.querySelector('.svelte-flow')?.getBoundingClientRect();
        const boxes = [...globalThis.document.querySelectorAll('.svelte-flow__node')].map((n) =>
          n.getBoundingClientRect(),
        );
        return (
          pane !== undefined &&
          boxes.length >= 7 &&
          boxes.every(
            (b) =>
              b.left >= pane.left - 1 &&
              b.right <= pane.right + 1 &&
              b.top >= pane.top - 1 &&
              b.bottom <= pane.bottom + 1,
          )
        );
      },
      undefined,
      { timeout: 10_000 },
    );
    assert.ok(viewport, 'The canvas is visible');
    if (process.env.ARCHWISE_SMOKE_SCREENSHOT) {
      await systemPage.screenshot({ path: process.env.ARCHWISE_SMOKE_SCREENSHOT });
    }
    await canvasNodes.filter({ hasText: '@shop/api' }).first().click();
    const discoveredInspector = systemPage.getByRole('complementary', {
      name: 'Component inspector',
    });
    // The inspector header states claims only; the band explains the level with sentences.
    await discoveredInspector
      .getByText('Service · fastify · runs in compose.yaml', { exact: false })
      .first()
      .waitFor();
    await discoveredInspector.getByText('Observed because:').waitFor();
    await discoveredInspector.getByText('Also called api', { exact: false }).waitFor();

    // Comprehension (spec §5): relations read by their kind; every Inferred component shows
    // its reasons in the list, on the canvas and in the inspector.
    await systemPage.waitForFunction(() =>
      [...globalThis.document.querySelectorAll('.svelte-flow__edge-label.relation-label')].some(
        (label) => label.textContent?.startsWith('depends on'),
      ),
    );
    const componentList = systemPage.getByRole('navigation', { name: 'Discovered components' });
    // The fixture's Inferred components: client libraries and a framework-only package.
    for (const name of ['Stripe', 'BullMQ', '@shop/web']) {
      const item = componentList
        .getByRole('button', { name: new RegExp(`^${name.replace('/', '\\/')}`) })
        .first();
      assert.ok(
        (await item.textContent())?.includes('Inferred because:'),
        `${name} shows its reason in the list`,
      );
      assert.ok(
        (await canvasNodes.filter({ hasText: name }).first().textContent())?.includes(
          'Inferred because:',
        ),
        `${name} shows its reason on the canvas`,
      );
      await item.click();
      await discoveredInspector.getByRole('heading', { name }).waitFor();
      await discoveredInspector.getByText('Inferred because:').first().waitFor();
    }
    // A Relations row selects the other component.
    await componentList.getByRole('button', { name: /@shop\/api/ }).click();
    await discoveredInspector.getByRole('tab', { name: 'Relations' }).click();
    await discoveredInspector
      .getByRole('tabpanel')
      .getByRole('button', { name: /Stripe/ })
      .click();
    await discoveredInspector.getByRole('heading', { name: 'Stripe' }).waitFor();
    // Show lines reads a bounded excerpt that is never cached.
    await componentList.getByRole('button', { name: /@shop\/api/ }).click();
    await discoveredInspector.getByRole('tab', { name: 'Evidence' }).click();
    const excerptResponse = systemPage.waitForResponse((response) =>
      response.url().includes('/api/v1/evidence/excerpt/'),
    );
    await discoveredInspector
      .getByRole('button', { name: 'Show lines of apps/api/package.json' })
      .first()
      .click();
    assert.equal(
      (await excerptResponse).headers()['cache-control'],
      'no-store',
      'Excerpts are never cached',
    );
    await discoveredInspector.locator('pre.excerpt').waitFor();
    assert.ok(
      (await discoveredInspector.locator('pre.excerpt').textContent())?.includes('@shop/api'),
      'Show lines renders the cited file',
    );
    if (process.env.ARCHWISE_SMOKE_SCREENSHOT_DIR) {
      await systemPage.screenshot({
        path: join(process.env.ARCHWISE_SMOKE_SCREENSHOT_DIR, 'inspector-evidence.png'),
      });
    }
    await discoveredInspector.getByRole('tab', { name: 'Details' }).click();
    // Source facts (Phase 4 PR 2a): Details lists routes and the calls no rule resolved.
    const detailsPanel = discoveredInspector.getByRole('tabpanel');
    await detailsPanel.getByRole('heading', { name: 'Routes' }).waitFor();
    // Phase 4 PR 3a: the API's Dockerfile and Kubernetes Deployment, with their source.
    await detailsPanel.getByRole('heading', { name: 'Deployment' }).waitFor();
    await detailsPanel
      .getByText('Kubernetes Deployment api · ghcr.io/shop/api:1.0 · 2 replicas · ports 80, 3000')
      .waitFor();
    assert.ok(
      (await detailsPanel.locator('.source-routes').textContent())?.includes('GET /orders'),
      'Details lists the API routes',
    );
    await componentList.getByRole('button', { name: /^@shop\/web/ }).click();
    await discoveredInspector.getByRole('heading', { name: '@shop/web' }).waitFor();
    await detailsPanel.getByRole('heading', { name: 'Calls not resolved' }).waitFor();
    // Details lists the call no rule resolved, as written in the source.
    await detailsPanel.getByText('https://status.example.com/ping').first().waitFor();
    // Phase 4 PR 2b: the env-name call to the API is a "calls" relation with its reason.
    await discoveredInspector.getByRole('tab', { name: 'Relations' }).click();
    const relations = discoveredInspector.getByRole('tabpanel');
    await relations.getByText('calls', { exact: true }).first().waitFor();
    assert.ok(
      (await relations.textContent())?.includes('calls the URL in NEXT_PUBLIC_API_URL'),
      'The calls relation reads its reason as a sentence',
    );
    await discoveredInspector.getByRole('tab', { name: 'Details' }).click();
    await componentList.getByRole('button', { name: /^@shop\/api/ }).click();
    await discoveredInspector.getByRole('heading', { name: '@shop/api' }).waitFor();
    // The inferred counter is a filter: it dims what it does not count; Esc clears it.
    await systemPage.locator('.viewport').focus();
    await systemPage.keyboard.press('Escape');
    await systemPage.getByRole('button', { name: /inferred components$/ }).click();
    await systemPage.waitForFunction(
      () => globalThis.document.querySelectorAll('.iso-node.dimmed').length > 0,
    );
    await systemPage.keyboard.press('Escape');
    await systemPage.waitForFunction(
      () => globalThis.document.querySelectorAll('.iso-node.dimmed').length === 0,
    );
    await canvasNodes.filter({ hasText: '@shop/api' }).first().click();

    // The System view draws pieces; the selection dims what is not connected to it.
    assert.ok(
      (await systemPage.locator('.iso-piece').count()) >= 7,
      'The System view draws pieces',
    );
    await systemPage.waitForFunction(
      () => globalThis.document.querySelectorAll('.iso-node.dimmed').length > 0,
    );
    // Focused relations carry a dot (r = 5) whose centre stays 22 units from the end, so it never
    // covers the 16.8-unit arrowhead.
    const closest = await systemPage.evaluate(async () => {
      const doc = globalThis.document;
      let min = Infinity;
      for (let i = 0; i < 40; i += 1) {
        for (const group of doc.querySelectorAll('.relation-group')) {
          const line = group.querySelector('path.relation.focused');
          const dot = group.querySelector('circle.relation-dot');
          if (!line || !dot) continue;
          const end = line.getPointAtLength(line.getTotalLength());
          const m = line.getScreenCTM();
          const ex = m.a * end.x + m.c * end.y + m.e;
          const ey = m.b * end.x + m.d * end.y + m.f;
          const box = dot.getBoundingClientRect();
          const distance =
            Math.hypot(box.x + box.width / 2 - ex, box.y + box.height / 2 - ey) / m.a;
          min = Math.min(min, distance);
        }
        await new Promise((resolve) => globalThis.setTimeout(resolve, 50));
      }
      return min;
    });
    assert.ok(
      closest !== Infinity && closest >= 21.5,
      `The focus dot stays off the arrowhead (closest ${closest})`,
    );

    // Keyboard: + zooms, arrows pan without moving nodes, 0 fits, Enter selects.
    const transform = () =>
      systemPage.evaluate(
        () =>
          globalThis.getComputedStyle(globalThis.document.querySelector('.svelte-flow__viewport'))
            .transform,
      );
    const firstNodeAt = () =>
      systemPage.evaluate(
        () => globalThis.document.querySelector('.svelte-flow__node').style.transform,
      );
    await systemPage.locator('.viewport').focus();
    const zoomBefore = await transform();
    await systemPage.keyboard.press('+');
    assert.notEqual(await transform(), zoomBefore, '+ zooms in');
    const nodeBefore = await firstNodeAt();
    const panBefore = await transform();
    await systemPage.keyboard.press('ArrowLeft');
    assert.notEqual(await transform(), panBefore, 'An arrow key pans the view');
    assert.equal(await firstNodeAt(), nodeBefore, 'An arrow key never moves a node');
    await systemPage.keyboard.press('0');
    await systemPage.waitForFunction(() => {
      const pane = globalThis.document.querySelector('.svelte-flow')?.getBoundingClientRect();
      return [...globalThis.document.querySelectorAll('.svelte-flow__node')].every((n) => {
        const b = n.getBoundingClientRect();
        return (
          pane &&
          b.left >= pane.left - 1 &&
          b.right <= pane.right + 1 &&
          b.top >= pane.top - 1 &&
          b.bottom <= pane.bottom + 1
        );
      });
    });
    await canvasNodes.filter({ hasText: '@shop/worker' }).first().focus();
    await systemPage.keyboard.press('Enter');
    await discoveredInspector.getByRole('heading', { name: '@shop/worker' }).waitFor();
    assert.equal(
      await canvasNodes
        .filter({ hasText: '@shop/worker' })
        .first()
        .locator('.selring.selected')
        .count(),
      1,
      'Enter lights the plinth of the component it selected',
    );
    assert.equal(
      await systemPage.locator('.selring.selected').count(),
      1,
      'Only one plinth is lit',
    );
    // Escape clears the selection; a click in the list lights the plinth too.
    await systemPage.keyboard.press('Escape');
    await discoveredInspector
      .getByText('Select a component on the canvas or in the list')
      .waitFor();
    assert.equal(
      await systemPage.locator('.selring.selected').count(),
      0,
      'Escape clears the selection',
    );
    await systemPage
      .getByRole('navigation', { name: 'Discovered components' })
      .getByRole('button', { name: /@shop\/worker/ })
      .click();
    await systemPage.waitForFunction(
      () => globalThis.document.querySelectorAll('.selring.selected').length === 1,
    );
    // Tab from the canvas reaches components before anything else (relations are not tab stops).
    await systemPage.locator('.viewport').focus();
    await systemPage.keyboard.press('Tab');
    assert.ok(
      await systemPage.evaluate(
        () => globalThis.document.activeElement?.closest('.svelte-flow__node') !== null,
      ),
      'Tab from the canvas reaches a component first',
    );
    // Screen-reader help matches this canvas.
    const help = await systemPage.evaluate(() => {
      const node = globalThis.document.querySelector('.svelte-flow__node');
      const id = node?.getAttribute('aria-describedby');
      return id ? (globalThis.document.getElementById(id)?.textContent ?? '') : '';
    });
    assert.ok(
      help.includes('Enter') && !/delete|move the node/i.test(help),
      `Node help text fits the canvas: ${help}`,
    );
    // The zoom range is 25%-300%.
    for (let i = 0; i < 20; i += 1) await systemPage.keyboard.press('-');
    const scale = await systemPage.evaluate(() => {
      const t = globalThis.getComputedStyle(
        globalThis.document.querySelector('.svelte-flow__viewport'),
      ).transform;
      return Number(t.match(/matrix\(([^,]+)/)?.[1] ?? 1);
    });
    assert.ok(scale >= 0.249, `Zoom never goes below 25% (got ${scale})`);
    await systemPage.keyboard.press('0');

    // Pieces or cards: the choice persists across a reload.
    await systemPage
      .getByRole('group', { name: 'Node style' })
      .getByRole('button', { name: 'Cards' })
      .click();
    await systemPage.waitForFunction(
      () => globalThis.document.querySelectorAll('.iso-piece').length === 0,
    );
    // Cards show keyboard focus (after the re-layout that follows the switch has settled).
    await canvasNodes.first().locator('.discovered-node').waitFor();
    await systemPage.waitForTimeout(600);
    await systemPage.locator('.viewport').focus();
    await systemPage.keyboard.press('Tab');
    assert.notEqual(
      await systemPage.evaluate(() => {
        const card = globalThis.document.activeElement?.querySelector('.discovered-node');
        return card ? globalThis.getComputedStyle(card).outlineStyle : 'no focused card';
      }),
      'none',
      'A focused card shows a focus outline',
    );
    assert.notEqual(
      await systemPage.evaluate(() =>
        globalThis.document.activeElement?.querySelector('.discovered-node') ? 'card' : 'none',
      ),
      'none',
      'A card has focus',
    );
    await systemPage.reload({ waitUntil: 'load' });
    await canvasNodes.first().waitFor();
    assert.equal(await systemPage.locator('.iso-piece').count(), 0, 'Cards survive a reload');
    await systemPage
      .getByRole('group', { name: 'Node style' })
      .getByRole('button', { name: 'Pieces' })
      .click();
    await systemPage.waitForFunction(
      () => globalThis.document.querySelectorAll('.iso-piece').length >= 7,
    );

    // Reduced motion: nothing animates.
    const calm = await browser.newContext({
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 900 },
    });
    await calm.addCookies(await systemPage.context().cookies());
    const calmPage = await calm.newPage();
    calmPage.on('pageerror', (error) => errors.push(error.message));
    await calmPage.goto(origin + '/', { waitUntil: 'load' });
    await calmPage.locator('.iso-piece').first().waitFor();
    await calmPage.locator('.svelte-flow__node').filter({ hasText: '@shop/api' }).first().click();
    await calmPage.waitForTimeout(500);
    assert.equal(
      await calmPage.locator('animate, animateTransform, animateMotion').count(),
      0,
      'Reduced motion renders no animation',
    );
    await calm.close();

    await viewControl.getByRole('button', { name: 'All packages' }).click();
    await canvasNodes.filter({ hasText: '@shop/db' }).first().waitFor();
    assert.equal(await systemPage.locator('.iso-piece').count(), 0, 'All packages opens in cards');
    const scanNotesPanel = systemPage.getByRole('region', { name: 'Scan notes' });
    await scanNotesPanel.getByText('1 file not analyzed').waitFor();
    await scanNotesPanel.getByText('compose.prod.yaml').waitFor();
    await scanNotesPanel.getByText('not analyzed: not supported yet').waitFor();

    // Accessibility (Phase 5c): every interactive element has a name, a skip link leads to
    // the architecture, focus is visible, and confidence reads by line style in both themes.
    const unnamed = () =>
      systemPage.evaluate(() => {
        // Visible text, without aria-hidden glyphs (an icon-only button must have a label).
        const text = (el) =>
          [...el.childNodes]
            .map((child) =>
              child.nodeType === 3
                ? child.textContent
                : child.nodeType === 1 && child.getAttribute('aria-hidden') !== 'true'
                  ? text(child)
                  : '',
            )
            .join('');
        const name = (el) =>
          el.getAttribute('aria-label') ||
          (el.getAttribute('aria-labelledby') &&
            el
              .getAttribute('aria-labelledby')
              .split(/\s+/)
              .map((id) => globalThis.document.getElementById(id)?.textContent ?? '')
              .join(' ')) ||
          (el.id && globalThis.document.querySelector(`label[for="${el.id}"]`)?.textContent) ||
          el.closest('label')?.textContent ||
          el.getAttribute('title') ||
          el.getAttribute('placeholder') ||
          text(el);
        return [
          ...globalThis.document.querySelectorAll(
            'button, a[href], input, select, textarea, [role="button"], [role="tab"], summary, .svelte-flow__node',
          ),
        ]
          .filter(
            (el) => el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden="true"]'),
          )
          .filter((el) => !(name(el) ?? '').trim())
          .map((el) => el.outerHTML.slice(0, 120));
      });
    const lineStyles = () =>
      systemPage.evaluate(() =>
        [...globalThis.document.querySelectorAll('path.relation')].map((path) => ({
          inferred: path.classList.contains('inferred'),
          dashed: globalThis.getComputedStyle(path).strokeDasharray !== 'none',
        })),
      );
    for (const theme of ['dark', 'light']) {
      if (theme === 'light')
        await systemPage.getByRole('button', { name: 'Switch to light theme' }).click();
      assert.deepEqual(await unnamed(), [], `Every interactive element has a name (${theme})`);
      await checkA11y(systemPage, `System view, ${theme} theme`);
      // Relations draw after the theme switch re-renders the canvas; wait for them.
      let styles = await lineStyles();
      for (let tries = 0; tries < 50 && !styles.some((style) => style.inferred); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        styles = await lineStyles();
      }
      assert.ok(
        styles.some((style) => style.inferred),
        'The fixture has inferred relations',
      );
      for (const style of styles) {
        assert.equal(style.dashed, style.inferred, `Inferred relations are dashed (${theme})`);
      }
    }
    await systemPage.getByRole('button', { name: 'Switch to dark theme' }).click();
    await systemPage.reload({ waitUntil: 'load' });
    await canvasNodes.first().waitFor();
    await systemPage.keyboard.press('Tab');
    assert.equal(
      await systemPage.evaluate(() => globalThis.document.activeElement?.textContent?.trim()),
      'Skip to the architecture',
      'The first Tab reaches the skip link',
    );
    await systemPage.keyboard.press('Enter');
    assert.equal(
      await systemPage.evaluate(() => globalThis.document.activeElement?.id),
      'architecture-workspace',
      'The skip link moves focus to the architecture',
    );
    await systemPage.keyboard.press('Tab');
    assert.ok(
      await systemPage.evaluate(() => {
        const style = globalThis.getComputedStyle(globalThis.document.activeElement);
        return style.outlineStyle !== 'none' && style.outlineWidth !== '0px';
      }),
      'Keyboard focus is visible',
    );

    // Both themes, two sizes, for review; the theme survives a reload.
    const shots = process.env.ARCHWISE_SMOKE_SCREENSHOT_DIR;
    const shoot = async (name) => {
      if (shots) await systemPage.screenshot({ path: join(shots, `${name}.png`) });
    };
    await systemPage.setViewportSize({ width: 1600, height: 950 });
    await shoot('studio-dark-1600');
    await systemPage.getByRole('button', { name: 'Switch to light theme' }).click();
    assert.equal(
      await systemPage.evaluate(() => globalThis.document.documentElement.dataset.theme),
      'light',
    );
    await systemPage.reload({ waitUntil: 'load' });
    assert.equal(
      await systemPage.evaluate(() => globalThis.document.documentElement.dataset.theme),
      'light',
      'The theme choice survives a reload',
    );
    await shoot('studio-light-1600');

    // 1024 x 768: no horizontal scroll even with an 80-character name; the inspector is a drawer.
    await systemPage.setViewportSize({ width: 1024, height: 768 });
    await systemPage.getByRole('button', { name: 'All packages' }).click();
    await canvasNodes.filter({ hasText: 'demo-with-a-very-long' }).first().waitFor();
    assert.ok(
      await systemPage.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
      'No horizontal page scroll at 1024 px',
    );
    const inspector = systemPage.getByRole('complementary', { name: 'Component inspector' });
    assert.equal(await inspector.isVisible(), false, 'The inspector is a closed drawer at 1024 px');
    const focusedName = () =>
      systemPage.evaluate(() => {
        const el = globalThis.document.activeElement;
        return el?.getAttribute('aria-label') ?? el?.textContent?.trim() ?? null;
      });
    await systemPage.getByRole('button', { name: 'Show inspector' }).click();
    await inspector.waitFor();
    assert.equal(await focusedName(), 'Close inspector', 'Opening a drawer moves focus into it');
    assert.ok(
      await systemPage.evaluate(
        () => globalThis.document.querySelector('.workspace')?.inert === true,
      ),
      'The canvas behind an open drawer is inert',
    );
    await shoot('studio-light-1024-drawer');
    await systemPage.keyboard.press('Escape');
    await inspector.waitFor({ state: 'hidden' });
    assert.equal(
      await focusedName(),
      'Show inspector',
      'Closing a drawer returns focus to its toggle',
    );
    await systemPage.getByRole('button', { name: 'Show components' }).click();
    assert.equal(await focusedName(), 'Close components', 'The components drawer takes focus too');
    await systemPage.getByRole('button', { name: 'Close components' }).click();
    assert.equal(await focusedName(), 'Show components');

    // The top bar never hides the chip or the theme toggle, and the chip is never cut off.
    for (const width of [1024, 600]) {
      await systemPage.setViewportSize({ width, height: 768 });
      const bar = await systemPage.evaluate(() => {
        const rect = (selector) =>
          globalThis.document.querySelector(selector)?.getBoundingClientRect();
        const chip = globalThis.document.querySelector('.revision-chip > summary');
        return {
          chipCut: chip ? chip.scrollWidth > chip.clientWidth + 1 : true,
          chipRight: rect('.revision-chip')?.right ?? Infinity,
          themeRight: rect('.topbar-theme')?.right ?? Infinity,
          themeWidth: rect('.topbar-theme')?.width ?? 0,
          inner: globalThis.innerWidth,
        };
      });
      assert.equal(bar.chipCut, false, `The revision chip is not truncated at ${width} px`);
      assert.ok(
        bar.chipRight <= bar.inner && bar.themeRight <= bar.inner && bar.themeWidth > 0,
        `Top bar fits at ${width} px`,
      );
    }
    await systemPage.setViewportSize({ width: 1024, height: 768 });
    await systemPage.getByRole('button', { name: 'Switch to dark theme' }).click();
    await shoot('studio-dark-1024');
    assert.deepEqual(remote, [], 'The Studio makes no request outside its local server');
  } finally {
    await system.dispose();
  }

  // Large graphs (Phase 5c): 1,500 libraries and ~4,000 dependencies stay within the documented
  // budget (docs/architecture.md): first view within 5 s, All packages within 5 s, a selection
  // within 500 ms of the click.
  const big = await createLargeFixture();
  try {
    // Pages still open on the previous server would see their event stream cut when it stops.
    for (const context of browser.contexts()) {
      for (const open of context.pages()) await open.close();
    }
    await stopServer();
    const bigUrl = await startServer(['--path', big.root, '--no-store']);
    const bigPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    bigPage.on('pageerror', (error) => errors.push(error.message));
    const started = Date.now();
    await bigPage.goto(bigUrl, { waitUntil: 'load' });
    const bigNodes = bigPage.locator('.svelte-flow__node');
    // Timed until the layout settled: nodes render at the origin before positions arrive.
    const settled = () =>
      bigPage.waitForFunction(
        () => {
          const nodes = [...globalThis.document.querySelectorAll('.svelte-flow__node')];
          return (
            nodes.length > 0 &&
            nodes.some((node) => !/translate\(0px, 0px\)/.test(node.style.transform))
          );
        },
        undefined,
        { timeout: 30_000 },
      );
    await bigNodes.filter({ hasText: '@big/api' }).first().waitFor({ timeout: 30_000 });
    await settled();
    const firstView = Date.now() - started;
    const switched = Date.now();
    await bigPage
      .getByRole('group', { name: 'Graph view' })
      .getByRole('button', { name: 'All packages' })
      .click();
    await bigNodes
      .filter({ hasText: 'packages/ · 1,500 libraries' })
      .first()
      .waitFor({ timeout: 30_000 });
    await settled();
    const allPackages = Date.now() - switched;
    assert.equal(
      await bigNodes.filter({ hasText: '@big/p0001' }).count(),
      0,
      'All packages folds 1,500 libraries into folder groups',
    );
    const list = bigPage.getByRole('navigation', { name: 'Discovered components' });
    const clicked = Date.now();
    await list.getByRole('button', { name: /^@big\/api/ }).click();
    await bigPage
      .getByRole('complementary', { name: 'Component inspector' })
      .getByRole('heading', { name: '@big/api' })
      .waitFor();
    const selection = Date.now() - clicked;
    // A folded library opens in the inspector without unfolding 1,500 libraries on the canvas.
    const clickedFolded = Date.now();
    await list.getByRole('button', { name: /^@big\/p0001/ }).click();
    await bigPage
      .getByRole('complementary', { name: 'Component inspector' })
      .getByRole('heading', { name: '@big/p0001' })
      .waitFor();
    const foldedSelection = Date.now() - clickedFolded;
    assert.equal(
      await bigNodes.filter({ hasText: '@big/p0001' }).count(),
      0,
      'Selecting a folded library keeps its folder folded',
    );
    console.log(
      `Large graph: first view ${firstView} ms, All packages ${allPackages} ms, selection ${selection} ms, folded selection ${foldedSelection} ms`,
    );
    // CI runners are slower than a laptop: the selection budget doubles there.
    const selectionBudget = process.env.CI ? 1000 : 500;
    assert.ok(firstView < 5000, `First view within 5 s (${firstView} ms)`);
    assert.ok(allPackages < 5000, `All packages within 5 s (${allPackages} ms)`);
    assert.ok(selection < selectionBudget, `Selection within budget (${selection} ms)`);
    assert.ok(
      foldedSelection < selectionBudget,
      `Folded selection within budget (${foldedSelection} ms)`,
    );
    await bigPage.close();
  } finally {
    await big.dispose();
  }

  // Watch mode (Phase 6b): an edit reaches the open Studio without a reload; pause holds it.
  const watched = await mkdtemp(join(tmpdir(), 'archwise-watch-smoke-'));
  try {
    const put = async (path, manifest) => {
      await mkdir(dirname(join(watched, path)), { recursive: true });
      await writeFile(join(watched, path), JSON.stringify(manifest));
    };
    await put('package.json', { name: 'watched', private: true, workspaces: ['apps/*'] });
    await put('apps/one/package.json', { name: '@watch/one' });
    for (const context of browser.contexts()) {
      for (const open of context.pages()) await open.close();
    }
    await stopServer();
    const watchUrl = await startServer(['--path', watched, '--watch', '--no-store']);
    const watchPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    watchPage.on('pageerror', (error) => errors.push(error.message));
    await watchPage.goto(watchUrl, { waitUntil: 'load' });
    const bar = watchPage.getByRole('region', { name: 'Watch mode' });
    await bar.getByText('Watching for changes').waitFor({ timeout: 30_000 });
    await watchPage
      .getByRole('group', { name: 'Studio mode' })
      .getByRole('button', { name: 'Explore' })
      .click();
    const components = watchPage.getByRole('navigation', { name: 'Discovered components' });
    await components.getByRole('button', { name: /^@watch\/one/ }).waitFor({ timeout: 30_000 });
    await put('apps/two/package.json', { name: '@watch/two' });
    await components.getByRole('button', { name: /^@watch\/two/ }).waitFor({ timeout: 30_000 });
    await bar.getByRole('button', { name: 'Pause watching' }).click();
    await bar.getByText('Watching paused').waitFor();
    await put('apps/three/package.json', { name: '@watch/three' });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    assert.equal(
      await components.getByRole('button', { name: /^@watch\/three/ }).count(),
      0,
      'A paused watcher does not rescan',
    );
    await bar.getByRole('button', { name: 'Resume watching' }).click();
    await components.getByRole('button', { name: /^@watch\/three/ }).waitFor({ timeout: 30_000 });
    await watchPage.close();
  } finally {
    await rm(watched, { recursive: true, force: true });
  }

  assert.deepEqual(errors, [], 'Browser runtime errors must not occur');
  console.log(
    'Browser smoke passed: components, handles, edge intent, replica scaling, A/B, autosave, drag and keyboard positions, JSON export/import, reload, cross-launch resume, rename, delete, no catalog replay, edit-before-refresh, keyboard panel, unrestorable-session protection, a two-repository workspace with repository labels and the scan summary, the System view of a full-stack fixture, readable reasons, relation wording, inspector tabs, evidence excerpts, routes and unresolved calls in Details, counter filters, both themes with persistence, the bundled font, Scan notes, the 1024 px drawer layout, Sandbox undo and redo, Sandbox removal, notes and comparison, the proposal band and a rebase, the scenario model with a template, an offline interview with the network denied, watch mode (live edit, pause, resume), the Across repositories panel, no remote requests' +
      (a11yChecked.length > 0 ? `, and WCAG 2.2 AA (axe) on ${a11yChecked.length} surfaces.` : '.'),
  );
} finally {
  await browser?.close();
  runner?.kill('SIGTERM');
  await rm(fixtureRoot, { recursive: true, force: true });
  await rm(dataDir, { recursive: true, force: true });
  await rm(multiRoot, { recursive: true, force: true });
}
