import { test } from "node:test";
import assert from "node:assert/strict";
import { CommandError, readCommand } from "../src/command.js";
import { readOptions } from "../src/cli.js";

test("keeps input options and drops the output", () => {
  const r = readCommand(["-y", "-v", "quiet", "-ss", "5", "-i", "a.mp4", "-loop", "1", "-i", "b.png", "-filter_complex", "overlay", "-c:v", "libx264", "out.mp4"]);
  assert.deepEqual(r.inputs, ["-ss", "5", "-i", "a.mp4", "-loop", "1", "-i", "b.png"]);
  assert.deepEqual(r.graphs, [{ text: "overlay", input: undefined }]);
});

test("gives -vf and -af their stream", () => {
  const r = readCommand(["-i", "a.mkv", "-map", "0:v:1", "-vf", "hue", "-af", "volume=2", "o.mkv"]);
  assert.deepEqual(r.graphs.map((g) => g.input), ["0:v:1", "0:a:0"]);
});

test("reads a graph from a file", () => {
  assert.equal(readCommand(["-i", "a", "-/filter_complex", "g.txt", "o"], (p) => `from ${p}`).graphs[0].text, "from g.txt");
});

test("needs filters", () => {
  assert.throws(() => readCommand(["-i", "a.mp4", "o.mp4"]), CommandError);
});

test("splits its own options from the command", () => {
  const o = readOptions(["--at", "0,2.5", "C:\\ff\\ffmpeg.exe", "-i", "a"]);
  assert.deepEqual([o.times, o.ffmpeg, o.command], [[0, 2.5], "C:\\ff\\ffmpeg.exe", ["-i", "a"]]);
  assert.throws(() => readOptions(["--at", "1,,2"]), CommandError);
});
