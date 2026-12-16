import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPsychFit } from "../../src/lib/domain/psych.ts";

const minimums = [
  { scale: "Tolerancia a la presión", min: 60 },
  { scale: "Honestidad", min: 70 },
  { scale: "Liderazgo", min: 50 },
];

test("empareja escalas sin acentos ni mayúsculas y calcula el ajuste", () => {
  const r = buildPsychFit(minimums, [], [
    { scale: "TOLERANCIA A LA PRESION", score: 72 },
    { scale: "honestidad", score: 65 },
    { scale: "Liderazgo", score: null },
  ]);
  assert.equal(r.rows.length, 2);
  assert.equal(r.fitPct, 50);
  assert.equal(r.suggested, "fit_with_reservations");
  assert.deepEqual(r.rows[0], { scale: "Tolerancia a la presión", min: 60, score: 72, ok: true, blocking: false });
});

test("una bloqueante por debajo sugiere no recomendable", () => {
  const r = buildPsychFit(minimums, [{ scale: "Tolerancia a la presión", min: 45 }], [{ scale: "Tolerancia a la presión", score: 40 }, { scale: "Honestidad", score: 90 }]);
  assert.equal(r.suggested, "not_recommended");
  assert.equal(r.rows[0].blocking, true);
});

test("todo cumple sugiere apto; sin escalas comparables no hay ajuste", () => {
  assert.equal(buildPsychFit(minimums, [], [{ scale: "Honestidad", score: 80 }]).suggested, "fit");
  const none = buildPsychFit(minimums, [], []);
  assert.equal(none.fitPct, null);
  assert.equal(none.suggested, null);
});
