import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { GrammarData } from "./grammar";
import { matrixPaletteHaystack, normalizeGrammarSearch, pitfallSearchTexts, pointPitfallSearchTexts, searchGrammarForPalette } from "./grammar-search";

const data: GrammarData = JSON.parse(readFileSync(new URL("../../public/atlas/grammar.json", import.meta.url), "utf8"));

test("normalizeGrammarSearch strips grammar marks, folds accents/ligatures, and normalizes apostrophes", () => {
  assert.equal(normalizeGrammarSearch("Si {v:j’aurais} su, {p:à} l‘école"), "si j'aurais su, a l'ecole");
  assert.equal(normalizeGrammarSearch("Cœur & Æther `test` ʼok"), "coeur & aether 'test' 'ok");
});

test("pitfallSearchTexts and pointPitfallSearchTexts collect built-in and overlay pitfalls", () => {
  const present = data.points.find((p) => p.id === "present")!;
  assert.ok(pitfallSearchTexts(present.pitfalls).some((t) => t.includes("Ils voyent")));
  assert.deepEqual(pitfallSearchTexts(undefined), []);

  const withOverlay = {
    ...present,
    user: {
      overlay: {
        pitfalls: [{ id: "op-1", wrong: "Je vas au bureau.", right: "Je vais au bureau.", why: "aller 第一人称", created: 1, updatedAt: 1 }],
        updatedAt: 1,
      },
    },
  };
  const texts = pointPitfallSearchTexts(withOverlay);
  assert.ok(texts.some((t) => t.includes("Ils voyent")));
  assert.ok(texts.includes("Je vas au bureau."));
  assert.ok(texts.includes("Je vais au bureau."));
});

test("searchGrammarForPalette finds built-in pitfalls (wrong/right), curly apostrophes, accent folding, overlay pitfalls, and matrix pitfalls", () => {
  assert.deepEqual(searchGrammarForPalette(data, "   "), { points: [], matrices: [] });

  // present built-in pitfall (wrong form)
  const voyent = searchGrammarForPalette(data, "ils voyent");
  assert.ok(voyent.points.some((p) => p.id === "present"), "present should match built-in wrong pitfall");

  // comparatif built-in pitfall (wrong and right forms)
  assert.ok(searchGrammarForPalette(data, "Ce vin est plus bon").points.some((p) => p.id === "comparatif"));
  assert.ok(searchGrammarForPalette(data, "Ce vin est meilleur que l'autre").points.some((p) => p.id === "comparatif"));

  // curly apostrophe + accent folding
  const curly = searchGrammarForPalette(data, "j’aurais");
  assert.ok(curly.points.some((p) => p.id === "plus-que-parfait" || p.id === "cond-passe" || p.id === "hypothese-systeme"));
  const accentFolded = searchGrammarForPalette(data, "Ou est-ce que tu vas");
  assert.ok(accentFolded.points.some((p) => p.id === "interrogation"));

  // overlay pitfalls
  const overlayData: GrammarData = {
    ...data,
    points: data.points.map((p) =>
      p.id === "passif"
        ? {
            ...p,
            user: {
              overlay: {
                pitfalls: [{ id: "op-test", wrong: "Le pont a été construis par eux.", right: "Le pont a été construit par eux.", why: "过去分词拼写", created: 1, updatedAt: 1 }],
                updatedAt: 1,
              },
            },
          }
        : p,
    ),
  };
  assert.ok(searchGrammarForPalette(overlayData, "a ete construis").points.some((p) => p.id === "passif"));
  assert.ok(searchGrammarForPalette(overlayData, "construit par eux").points.some((p) => p.id === "passif"));

  // matrix pitfalls
  const matHit = searchGrammarForPalette(data, "c'est belle");
  assert.ok(matHit.matrices.some((m) => m.id === "mat-cest-ilest"), "mat-cest-ilest should match m.pitfalls");
  assert.ok(searchGrammarForPalette(data, "c’est belle").matrices.some((m) => m.id === "mat-cest-ilest"));
});

test("matrixPaletteHaystack excludes table cells to avoid noisy recalls, and searchGrammarForPalette enforces 6-point / 3-matrix caps", () => {
  const deNeedle = normalizeGrammarSearch("de");
  const matrices = data.matrices ?? [];
  assert.ok(matrices.length >= 12);
  // table-only matrices for "de" must not match matrixPaletteHaystack
  const matVerbesConfus = matrices.find((m) => m.id === "mat-verbes-confus")!;
  assert.equal(matrixPaletteHaystack(matVerbesConfus).includes(deNeedle), false, "table-only 'de' must not pollute mat-verbes-confus palette haystack");
  const matAccordPp = matrices.find((m) => m.id === "mat-accord-pp")!;
  assert.equal(matrixPaletteHaystack(matAccordPp).includes(deNeedle), false, "table-only 'de' must not pollute mat-accord-pp palette haystack");
  // frequent words appearing only inside matrix tables do not trigger unrelated matrices in Palette
  assert.equal(searchGrammarForPalette(data, "aller").matrices.length, 0);
  assert.equal(searchGrammarForPalette(data, "être").matrices.length, 0);

  // result caps: <= 6 points, <= 3 matrices
  const broad = searchGrammarForPalette(data, "de");
  assert.equal(broad.points.length, 6);
  assert.equal(broad.matrices.length, 3);
});
