import { test } from "node:test";
import assert from "node:assert/strict";
import { GraphError, parseChains, parseFilterList, readStages, readStreams, withAncestors, writeProbes, writeTapped } from "../src/graph.js";

const filters = parseFilterList(`
 .. split             V->N       Pass on the input to N video outputs.
 TS overlay           VV->V      Overlay a video source on top of the input.
 T. hue               V->V       Adjust the hue and saturation of the input video.
 .. scale             V->V       Scale the input video size.
 .. hstack            N->V       Stack video inputs horizontally.
 .. concat            N->N       Concatenate audio and video streams.
 .. color             |->V       Provide an uniformly colored input.
 TS volume            A->A       Change input volume.
`);

test("reads ffmpeg's filter list", () => {
  assert.deepEqual(filters.get("overlay"), { in: "VV", out: "V" });
  assert.deepEqual(filters.get("color"), { in: "", out: "V" });
});

test("keeps quoted and escaped separators inside a filter", () => {
  const { chains } = parseChains("drawtext=text='a,b;[c]':x=1\\,2 , hue=s=0;[a][b]overlay[out]");
  assert.deepEqual(chains.map((c) => c.map((f) => f.raw)), [["drawtext=text='a,b;[c]':x=1\\,2", "hue=s=0"], ["overlay"]]);
  assert.deepEqual(chains[1][0].inputs, ["a", "b"]);
});

test("reports broken graphs", () => {
  for (const text of ["", "scale=1:1,,hue", "[a", "drawtext='x"]) assert.throws(() => parseChains(text), GraphError, text);
});

test("connects labelled pads before the open one", () => {
  const { stages } = readStages([{ text: "[0:v]scale=1:1,[1:v]overlay" }], filters);
  assert.deepEqual(stages[1].inputs.map((i) => i.pad), ["1:v", "s0_0"]);
});

test("orders stages by what they read", () => {
  const { stages } = readStages([{ text: "[x]hue[y];[0:v]split=3[x][z][w];[z][y]overlay" }], filters);
  assert.deepEqual(stages.map((s) => s.name), ["split", "hue", "overlay"]);
  assert.deepEqual(stages.map((s) => s.depth), [1, 2, 3]);
  assert.equal(stages[0].outputs.length, 3);
  assert.deepEqual(withAncestors(stages, stages[1].id).map((s) => s.name), ["split", "hue"]);
  assert.throws(() => readStages([{ text: "[a]hue[b];[b]hue[a]" }], filters), /loops/);
});

test("counts concat's pads from its options", () => {
  const { stages } = readStages([{ text: "[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]" }], filters);
  assert.deepEqual(stages[0].inputs.map((i) => i.type).join(""), "VAVA");
  assert.deepEqual(stages[0].outputs.map((o) => o.type).join(""), "VA");
  assert.deepEqual(readStreams(stages).length, 4);
});

test("counts the inputs of hstack without labels", () => {
  const count = (text) => readStages([{ text }], filters).stages[0].inputs.length;
  assert.deepEqual(["hstack", "[0:v]hstack", "hstack=3", "hstack=shortest=1:inputs=4"].map(count), [2, 2, 3, 4]);
});

test("keeps equal labels of two graphs apart", () => {
  const { stages } = readStages([{ text: "[0:v]hue[a];[a]hue" }, { text: "[1:v]hue[a];[a]hue" }], filters);
  assert.equal(new Set(stages.flatMap((s) => s.outputs.map((o) => o.pad))).size, 4);
});

test("probes read the same streams in the order of the text", () => {
  const graphs = [{ text: "[x]hue[y];hue[x];[1:v][y]overlay;volume" }, { text: "hue", input: "0:v:0" }];
  const probes = writeProbes(readStages(graphs, filters).stages, graphs);
  assert.deepEqual(probes.map((p) => p.text), ["nullsink;[1:v]nullsink;anullsink;color=s=16x16:d=0.1[probe0]"]);
});

test("taps used pads through a split and the last pad directly", () => {
  const { graph, taps } = writeTapped(readStages([{ text: "[0:v]scale=1:1,hue" }], filters), 2);
  assert.deepEqual(taps.map((t) => t.pad), ["0:v", "s0_0", "s1_0"]);
  assert.ok(graph.includes("[0:v]scale=1:1[s0_0_all]"));
  assert.ok(graph.includes("[s0_0_all]split=2[s0_0][s0_0_tap]"));
  assert.ok(graph.includes("[s0_0]hue[s1_0]"));
});
