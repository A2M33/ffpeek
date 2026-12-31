import { test } from "node:test";
import assert from "node:assert/strict";
import { CommandError, readCommand } from "../src/command.js";
import { readOptions, readTime } from "../src/cli.js";

test("keeps input options and drops the output", () => {
  const r = readCommand(["-y", "-v", "quiet", "-ss", "5", "-i", "a.mp4", "-loop", "1", "-i", "b.png", "-filter_complex", "overlay", "-c:v", "libx264", "out.mp4"]);
  assert.deepEqual(r.inputs, ["-ss", "5", "-i", "a.mp4", "-loop", "1", "-i", "b.png"]);
  assert.deepEqual(r.graphs, [{ text: "overlay", input: undefined }]);
});

test("gives -vf and -af their stream", () => {
  const r = readCommand(["-i", "a.mkv", "-map", "0:v:1", "-vf", "hue", "-af", "volume=2", "o.mkv"]);
  assert.deepEqual(r.graphs.map((g) => g.input), ["0:v:1", "0:a:0"]);
});

test("reads -filter with a stream index", () => {
  const input = (...args) => readCommand(["-i", "a", "-i", "b", ...args, "o"]).graphs[0].input;
  assert.equal(input("-filter:v", "hue"), "0:v:0");
  assert.equal(input("-filter:a:2", "volume=2"), "0:a:2");
  assert.equal(input("-map", "0:v", "-map", "1:v?", "-map", "0:a", "-filter:v:1", "hue"), "1:v");
  assert.throws(() => input("-filter", "hue"), /which stream -filter is for/);
  assert.throws(() => input("-filter:0", "hue"), CommandError);
});

test("keeps the maps of streams, not of graph outputs", () => {
  assert.deepEqual(readCommand(["-i", "a", "-lavfi", "hue[v]", "-map", "[v]", "-map", "0:a?", "o"]).maps, ["0:a?"]);
});

test("reads -vf and -filter from a file", () => {
  for (const option of ["-/vf", "-/filter:v", "-filter_script:v"]) {
    const { graphs, inputs } = readCommand(["-i", "a", option, "g.txt", "o"], (p) => `from ${p}`);
    assert.deepEqual([graphs, inputs], [[{ text: "from g.txt", input: "0:v:0" }], ["-i", "a"]], option);
  }
});

test("reads a graph from a file", () => {
  assert.equal(readCommand(["-i", "a", "-/filter_complex", "g.txt", "o"], (p) => `from ${p}`).graphs[0].text, "from g.txt");
});

test("reads the output file and the options that decide what it takes", () => {
  const output = (...args) => readCommand(["-i", "a", "-vf", "hue", ...args]).output;
  const r = output("-map", "0:v", "-an", "-c:v", "libx264", "-crf", "18", "-movflags", "+faststart", "dir/o.mp4");
  assert.deepEqual([r.name, r.codec, r.args], ["o.mp4", "libx264", ["-c:v", "libx264", "-crf", "18"]]);
  assert.equal(output("-c:v", "libx264", "-c", "copy", "o.mp4").codec, "copy");
  assert.equal(output("-c:a", "copy", "o.mp4").codec, undefined);
  assert.equal(output("-f", "flv", "rtmp://host/live?key=1").name, "output");
  for (const args of [["a.mp4", "-c:v", "libx265", "b.mp4"], ["-vn", "o.mka"], ["-f", "sdl", "window"], ["-c:v:1", "copy", "o.mkv"], ["o"], ["-"]]) assert.equal(output(...args), undefined, args.join(" "));
});

test("needs filters", () => {
  assert.throws(() => readCommand(["-i", "a.mp4", "o.mp4"]), CommandError);
});

test("reads times as ffmpeg writes them", () => {
  const times = { 2: 2, ".5": 0.5, "2.5s": 2.5, "500ms": 0.5, "200us": 0.0002, "1:30": 90, "00:01:23.5": 83.5, "100:00:00": 360000 };
  for (const [text, seconds] of Object.entries(times)) assert.equal(readTime(text), seconds, text);
  for (const text of ["", "-1", "1:60", "60:00", "1:2:3:4", "2m", "1e3", "abc"]) assert.ok(Number.isNaN(readTime(text)), text);
  assert.deepEqual(readOptions(["--at", "0,1:30, 500ms"]).times, [0, 90, 0.5]);
});

test("splits its own options from the command", () => {
  const o = readOptions(["--at", "0,2.5", "C:\\ff\\ffmpeg.exe", "-i", "a"]);
  assert.deepEqual([o.times, o.ffmpeg, o.command], [[0, 2.5], "C:\\ff\\ffmpeg.exe", ["-i", "a"]]);
  assert.throws(() => readOptions(["--at", "1,,2"]), CommandError);
});
