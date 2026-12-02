import assert from "node:assert/strict";
import { axisRange, donutArcs, shortNumber, topSlices } from "../src/chartMath.ts";
assert.deepEqual(axisRange([0, 0]), { lo: 0, hi: 1, ticks: [0, 1] });
{ const a = axisRange([120, 480, 905]); assert.equal(a.lo, 0); assert.ok(a.hi >= 905 && a.hi <= 1100); assert.ok(a.ticks.length >= 3 && a.ticks.length <= 8); assert.equal(a.ticks[0], 0); }
{ const a = axisRange([-500, 300]); assert.ok(a.lo <= -500 && a.hi >= 300 && a.ticks.includes(0)); }
{ const a = axisRange([-900, -100]); assert.equal(a.hi, 0); assert.ok(a.lo <= -900); }
assert.equal(shortNumber(1_250_000), "1.3M"); assert.equal(shortNumber(-4500), "-4.5K"); assert.equal(shortNumber(980), "980"); assert.equal(shortNumber(2_000_000_000), "2B");
const s = [{ label: "A", value: 50 }, { label: "B", value: 30 }, { label: "C", value: 10 }, { label: "D", value: 5 }, { label: "E", value: 3 }, { label: "F", value: 2 }, { label: "G", value: 0 }, { label: "H", value: -4 }];
assert.deepEqual(topSlices(s, 6).map(x => x.label), ["A", "B", "C", "D", "E", "F"], "zero and negative slices are dropped, six positives fit");
assert.deepEqual(topSlices(s, 5).map(x => x.label), ["A", "B", "C", "D", "Other"]); assert.equal(topSlices(s, 5).at(-1)!.value, 5, "E (3) and F (2) fold into Other");
{ const arcs = donutArcs([{ label: "A", value: 75 }, { label: "B", value: 25 }], 80, 80, 74, 44); assert.equal(arcs.length, 2); assert.deepEqual(arcs.map(a => a.pct), [75, 25]); assert.match(arcs[0].path, /^M[\d.]+,[\d.]+A74,74 0 1 1/, "75% is a large arc"); assert.match(arcs[1].path, / 0 0 1 /, "25% is a small arc"); }
assert.equal(donutArcs([{ label: "A", value: 10 }], 80, 80, 74, 44).length, 1); assert.match(donutArcs([{ label: "A", value: 10 }], 80, 80, 74, 44)[0].path, /Z$/);
assert.deepEqual(donutArcs([], 80, 80, 74, 44), []); assert.deepEqual(donutArcs([{ label: "A", value: 0 }], 80, 80, 74, 44), []);
console.log("chart tests passed");
