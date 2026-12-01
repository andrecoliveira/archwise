import type { SandboxComparison } from '@archwise/domain';
import type { InterviewFacts } from '@archwise/interviewer';
import { applyTemplate, simulate } from '@archwise/simulator';
import type { Graph } from './graph-types.js';
import type { SandboxDocument } from './sandbox-persistence.js';
import { toScenario, type SimulationSettings } from './scenario-adapter.js';

/*
 * What the offline interviewer may know about the user's work (Phase 9a): counts, kinds and
 * component names from the discovered graph, the Sandbox, its comparison and the scenario model.
 * Never source, paths or evidence excerpts.
 */

export function interviewFacts(input: {
  readonly graph: Graph;
  readonly rejected: ReadonlySet<string>;
  readonly document: SandboxDocument;
  readonly comparison: SandboxComparison;
  /** Decisions, questions and risks noted in the Sandbox. */
  readonly notes: number;
  readonly settings: SimulationSettings;
  readonly label: (id: string) => string;
}): InterviewFacts {
  const { graph, rejected, document, comparison, notes, settings, label } = input;
  const nodes = graph.nodes.filter((node) => !rejected.has(node.id));
  const kinds: Record<string, number> = {};
  for (const node of nodes) kinds[node.type] = (kinds[node.type] ?? 0) + 1;
  // Proposed stores count too: the question is whether the design has one.
  for (const node of document.nodes) {
    if (node.kind === 'database') kinds.datastore = (kinds.datastore ?? 0) + 1;
  }
  return {
    discovered: {
      components: nodes.length,
      relations: graph.edges.filter((edge) => !rejected.has(edge.id)).length,
      gaps: graph.gaps.length,
    },
    kinds,
    proposal: {
      components: document.nodes.length,
      notes,
      removed: comparison.totals.removedNodes,
    },
    singlePointsOfFailure: comparison.singlePointsOfFailure.introduced.map(label),
    cycles: comparison.cycles.introduced.length,
    crossRepositoryRelations: comparison.crossings.after,
    simulation: simulationFacts(document, settings),
  };
}

function simulationFacts(
  document: SandboxDocument,
  settings: SimulationSettings,
): InterviewFacts['simulation'] {
  const scenario = toScenario(document, settings);
  if (!scenario) return null;
  let current: ReturnType<typeof simulate>;
  let growth: ReturnType<typeof simulate>;
  try {
    current = simulate(scenario);
    growth = simulate(applyTemplate(scenario, 'growth-10x'));
  } catch {
    return null;
  }
  return {
    availability: current.results.availability,
    droppedRps: current.results.droppedRps,
    p95Ms: current.results.latencyMs?.p95 ?? null,
    unknownInputs: current.missingInputs.length,
    droppedAtGrowth: growth.results.droppedRps,
  };
}
