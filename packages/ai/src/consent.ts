import type { DataCategory } from './context.js';

/*
 * Consent per provider and per data category (Phase 9b, spec §3). Held in memory by one
 * process and never persisted: a restart asks again.
 */
export class ConsentLedger {
  private readonly granted = new Map<string, Set<DataCategory>>();

  grant(provider: string, categories: readonly DataCategory[]): void {
    const set = this.granted.get(provider) ?? new Set<DataCategory>();
    for (const category of categories) set.add(category);
    this.granted.set(provider, set);
  }

  covers(provider: string, categories: readonly DataCategory[]): boolean {
    const set = this.granted.get(provider);
    return set !== undefined && categories.every((category) => set.has(category));
  }

  of(provider: string): readonly DataCategory[] {
    return [...(this.granted.get(provider) ?? [])];
  }

  revokeAll(): void {
    this.granted.clear();
  }
}
