/**
 * Shared pure search helpers for grammar points, matrices, and pitfalls across Palette,
 * grammar deck picker, overview catalog, and CheatSheet. Kept free of runtime dependencies
 * on lib/grammar.ts so Palette stays light and decoupled.
 */
import { foldAccents } from "./accent";
import { stripGrammarMarks } from "./grammar-marks";
import type { GrammarData, GrammarMatrix, GrammarPitfall, GrammarPoint } from "./grammar";

/** Search normalization: strip marks, unify apostrophes, fold accents/ligatures, lower case. */
export function normalizeGrammarSearch(s: string): string {
  return foldAccents(stripGrammarMarks(s).replace(/[’‘`ʼ]/g, "'"));
}

/** Extract searchable wrong/right texts from a pitfall list. */
export function pitfallSearchTexts(list?: readonly GrammarPitfall[]): string[] {
  return (list ?? []).flatMap((x) => [x.wrong, x.right]);
}

/** Extract searchable wrong/right texts from both built-in and overlay pitfalls of a point. */
export function pointPitfallSearchTexts(p: GrammarPoint): string[] {
  return [...pitfallSearchTexts(p.pitfalls), ...pitfallSearchTexts(p.user?.overlay?.pitfalls)];
}

/**
 * Palette haystack for a comparison matrix: summary fields + pitfalls only (omits full table
 * cells / decide / point titles so frequent words like "de" / "aller" / "être" do not flood Palette).
 */
export function matrixPaletteHaystack(m: GrammarMatrix): string {
  return normalizeGrammarSearch([m.title, m.fr, m.summary, m.motto ?? "", ...pitfallSearchTexts(m.pitfalls)].join(" "));
}

/** Search built-in/custom grammar points (up to 6) and comparison matrices (up to 3) for Palette. */
export function searchGrammarForPalette(data: GrammarData, query: string): { points: GrammarPoint[]; matrices: GrammarMatrix[] } {
  const needle = normalizeGrammarSearch(query.trim());
  if (!needle) return { points: [], matrices: [] };
  const points = data.points
    .filter((p) =>
      normalizeGrammarSearch(
        [
          p.title,
          p.fr,
          p.intro,
          p.motto ?? "",
          p.level,
          p.user?.note ?? "",
          ...(p.user?.overlay?.notes ?? []).map((n) => n.text),
          ...(p.user?.overlay?.examples ?? []).flatMap((x) => [x.fr, x.zh]),
          ...pointPitfallSearchTexts(p),
        ].join(" "),
      ).includes(needle),
    )
    .slice(0, 6);
  const matrices = (data.matrices ?? []).filter((m) => matrixPaletteHaystack(m).includes(needle)).slice(0, 3);
  return { points, matrices };
}
