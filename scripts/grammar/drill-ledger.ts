import type { Drill, GrammarData, GrammarPoint } from "../../src/lib/grammar.ts";
import { DRILL_ID, drillIdentity, identityText, legacyDrillId } from "../../src/lib/drill-id.ts";

export const ledgerPath = "data/grammar/drill-ids.jsonl";
export const changesPath = "data/grammar/drill-changes.json";
export type Binding = { id: string; key: string[]; example?: [word: string, sentence: string] };
export type Change = { from: string; to: string } | { from: string; retired: string };

export function parseLedger(text: string): Binding[] {
  if (!text.endsWith("\n")) throw new Error("Missing newline at end of " + ledgerPath);
  return text.trimEnd().split("\n").map((line) => JSON.parse(line));
}

const signature = (point: string, key: string[]) => JSON.stringify([point, ...key]);
const pointOf = (id: string) => id.split(":")[0];
const shuffle = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);

/** Append-only. A row's position also freezes the publication order of selected automatic drills. */
export class DrillLedger {
  private readonly ids = new Set<string>();
  private readonly bindings = new Map<string, { id: string; order: number }>();
  readonly additions: Binding[] = [];

  constructor(rows: Binding[]) {
    for (const row of rows) this.register(row);
  }

  private register({ id, key }: Binding) {
    if (typeof id !== "string" || !DRILL_ID.test(id) || this.ids.has(id)) throw new Error("Invalid or duplicate drill id " + id);
    if (!Array.isArray(key) || key.length < 1 || key.length > 3 || !key.every((x) => typeof x === "string"))
      throw new Error("Invalid drill identity " + id);
    if (key.length === 3 && !/[\p{L}\p{N}]/u.test(key[1])) throw new Error("Empty normalized blank " + id);
    const sig = signature(pointOf(id), key);
    if (this.bindings.has(sig)) throw new Error("Duplicate drill identity " + sig);
    this.bindings.set(sig, { id, order: this.ids.size });
    this.ids.add(id);
  }

  private lookup(point: string, d: Drill) {
    return this.bindings.get(signature(point, drillIdentity(d)));
  }

  /** Preserve the published pool before filling vacant slots using the original length/shuffle policy. */
  select(point: string, auto: Drill[], own: Drill[], cap: number): Drill[] {
    const seen = new Set(own.map((d) => identityText(d.s)));
    return auto.filter((d) => !seen.has(identityText(d.s)))
      .map((d) => ({ d, order: this.lookup(point, d)?.order ?? Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => a.order - b.order || Number(a.d.s.length > 90) - Number(b.d.s.length > 90) || shuffle(a.d.s) - shuffle(b.d.s))
      .slice(0, cap).map(({ d }) => d);
  }

  /** Attach known ids before patches. Never allocate a row for a dropped candidate. */
  forPatch(point: string, d: Drill): Drill {
    const binding = this.lookup(point, d);
    return binding ? { ...d, id: binding.id } : d;
  }

  publish(data: GrammarData, changes: Change[]) {
    const live = new Map<string, GrammarPoint>();
    for (const p of data.points) {
      delete p.drillAliases;
      for (const d of p.drills) {
        let id = this.lookup(p.id, d)?.id;
        if (!id) {
          id = legacyDrillId(p.id, d);
          // A collision (including with a retired id) must never repurpose a published key.
          for (let n = 1; this.ids.has(id); n++) id = legacyDrillId(p.id, { ...d, s: d.s + "\0" + n });
          const row: Binding = { id, key: drillIdentity(d) };
          if (d.w) row.example = [d.w, d.s];
          this.register(row);
          this.additions.push(row);
        }
        if (live.has(id)) throw new Error("Duplicate live drill identity " + id + " " + d.s);
        live.set(id, p);
        d.id = id;
      }
    }

    const targets = new Map<string, string | null>();
    for (const c of changes) {
      if (!this.ids.has(c.from) || live.has(c.from) || targets.has(c.from)) throw new Error("Invalid drill change source " + c.from);
      if ("to" in c) {
        if ("retired" in c || !this.ids.has(c.to)) throw new Error("Invalid drill change target " + c.to);
        targets.set(c.from, c.to);
      } else {
        if (typeof c.retired !== "string" || !c.retired.trim()) throw new Error("Missing retirement reason " + c.from);
        targets.set(c.from, null);
      }
    }
    for (const id of this.ids) {
      if (live.has(id) || targets.get(id) === null) continue;
      const path = new Set<string>();
      let current = id;
      while (!live.has(current)) {
        if (path.has(current)) throw new Error("Cycle in drill changes " + current);
        path.add(current);
        const next = targets.get(current);
        if (!next) throw new Error("No live target or retirement for " + current + " in " + changesPath);
        current = next;
      }
      const aliases = live.get(current)!.drillAliases ??= {};
      (aliases[current] ??= []).push(id);
    }
  }
}
