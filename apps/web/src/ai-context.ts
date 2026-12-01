import type { SandboxState } from '@archwise/domain';
import { QUESTIONS, type InterviewState } from '@archwise/interviewer';
import { simulate } from '@archwise/simulator';
import type { BrowserContext } from './ai-client.js';
import type { SandboxDocument } from './sandbox-persistence.js';
import { basisLabel, toScenario, type SimulationSettings } from './scenario-adapter.js';

/*
 * The browser's part of an AI context (Phase 9b): the Sandbox by labels, the scenario model's
 * headline results with their basis, and the interview. The server redacts and budgets it, and
 * the user previews it before anything is sent.
 */
export function browserContext(input: {
  readonly proposal: SandboxState;
  readonly label: (id: string) => string;
  readonly document: SandboxDocument;
  readonly settings: SimulationSettings;
  readonly interview: InterviewState | undefined;
}): BrowserContext {
  const { proposal, label, document, settings, interview } = input;
  return {
    sandbox: {
      components: proposal.nodes.map((node) => ({ label: node.label, kind: node.kind })),
      connections: proposal.links.map((link) => ({
        from: label(link.source),
        to: label(link.target),
        intent: link.intent,
      })),
      notes: proposal.annotations.map((note) => ({ kind: note.kind, text: note.text })),
    },
    simulation: { lines: simulationLines(document, settings) },
    interview: (interview?.asked ?? []).map((id) => ({
      question: QUESTIONS.find((question) => question.id === id)?.prompt ?? id,
      answer: interview?.answers[id] ?? '',
    })),
  };
}

function simulationLines(document: SandboxDocument, settings: SimulationSettings): string[] {
  const scenario = toScenario(document, settings);
  if (!scenario) return [];
  try {
    const { results, basis } = simulate(scenario);
    const lines = [
      `served ${results.servedRps} requests/s, dropped ${results.droppedRps} (${basisLabel(basis.throughput)})`,
      `availability ${(results.availability * 100).toFixed(3)} % (${basisLabel(basis.availability)})`,
    ];
    if (results.latencyMs) {
      lines.push(
        `latency p50 ${results.latencyMs.p50} ms, p95 ${results.latencyMs.p95} ms (${basisLabel(basis.latency)})`,
      );
    }
    return lines;
  } catch {
    return [];
  }
}
