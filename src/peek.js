/** Runs ffmpeg with taps and collects what each stage gave. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readStages, readStreams, withAncestors, writeProbes, writeTapped, parseFilterList } from "./graph.js";
import { checkOutput } from "./encode.js";
import { decodePng, emptyKind, looksSame } from "./png.js";

function run(ffmpeg, args, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let log = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (log += d));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error.code === "ENOENT" ? new Error(`Could not find ${ffmpeg}. Install ffmpeg or set FFMPEG to its path.`) : error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, log, timedOut });
    });
  });
}

/** ffmpeg's error lines, without addresses and the names of ffpeek's own taps. */
export function errorLines(log) {
  const lines = log.split(/\r?\n/).filter((l) => /\[(error|fatal)\]/.test(l));
  const clean = lines.map((l) => l.replace(/\[(error|fatal)\]:?\s*/, "").replace(/^(\[[^\]]* @ [^\]]*\]\s*)+/, "").trim());
  return [...new Set(clean)].filter((l) => l && !/^(Conversion failed|Error (opening output|binding|sending|while filtering|initializing complex|initializing a simple|reinitializing|configuring|parsing filterchain|parsing a filter)|Task finished|Terminating thread|Failed to configure output pad|Nothing was written|Could not open encoder before EOF|Error initializing filters|Error while opening encoder|Error selecting an encoder|Cannot open libx265|Could not write header|Error : )/.test(l)).slice(0, 6);
}

/** Why ffmpeg failed. A crash leaves no tagged error, so then show its last words and the exit code. */
export function failureLines({ log, code }) {
  const lines = errorLines(log);
  if (lines.length) return lines;
  const untagged = [...new Set(log.split(/\r?\n/).filter((l) => /error/i.test(l) && !/^\[/.test(l)))].slice(-3);
  const crashed = code === null || code > 255;
  return [...untagged, crashed ? "ffmpeg crashed in this filter" : `ffmpeg gave no reason (exit code ${code})`];
}

/** What the log says about one tap. */
export function readTap(log, { key, type }, last = false) {
  const lines = log.split(/\r?\n/).filter((l) => l.includes(`@${key} @`));
  const find = (pattern) => lines.map((l) => pattern.exec(l)).find(Boolean);
  if (type === "V") {
    const frames = lines.map((l) => /pts_time:\s*(\S+).*? fmt:(\S+).*? sar:(\S+) s:(\d+x\d+)/.exec(l)).filter(Boolean);
    const frame = last ? frames.at(-1) : frames[0];
    const rate = find(/frame_rate: (\d+)\/(\d+)/);
    if (!frame) return undefined;
    const fps = rate && Number(rate[2]) ? Math.round((Number(rate[1]) / Number(rate[2])) * 100) / 100 : undefined;
    return { time: Number(frame[1]), format: frame[2], sar: frame[3].replace("/", ":"), size: frame[4], fps: fps || undefined, count: frames.length };
  }
  const source = find(/chl:(.+?) fmt:(\S+) r:(\d+)Hz ->/);
  const peak = find(/Peak level dB:\s*(\S+)/);
  if (!source) return undefined;
  return { layout: source[1], format: source[2], rate: Number(source[3]), peak: peak && peak[1] !== "-inf" ? Number(peak[1]) : -Infinity };
}

/**
 * Fills in the streams ffmpeg picks for inputs without a label. ffmpeg takes the first stream that
 * nothing else uses, and -map counts as a use, so `maps` matter. Returns the filter that finds no
 * stream, if any. Before 7.0 ffmpeg does not log its choice, and the inputs stay as they are.
 */
async function pickStreams(ffmpeg, inputs, stages, graphs, maps, timeout) {
  const failed = new Map();
  const probes = writeProbes(stages, graphs);
  if (!probes.some((p) => p.inputs.some(({ input }) => input.pad === undefined))) return failed;
  const args = [...probes.flatMap((p) => ["-filter_complex", p.text]), ...[...probes.map((p) => p.output), ...maps].flatMap((m) => ["-map", m])];
  const { log } = await run(ffmpeg, ["-hide_banner", "-nostdin", "-nostats", "-v", "level+verbose", ...inputs, ...args, "-t", "0.1", "-f", "null", "-"], timeout);
  for (const [, graph, index, stream] of log.matchAll(/\[fc#(\d+) @ [^\]]*\] \[verbose\] Binding unlabeled input (\d+) to input stream (\d+:\d+)/g)) {
    const found = probes[graph]?.inputs[index];
    if (found) found.input.pad = stream;
  }
  const none = /\[fc#(\d+) @ [^\]]*\] \[fatal\] Cannot find an? .*unlabeled input pad/.exec(log);
  const open = none && probes[none[1]]?.inputs.find(({ input }) => input.pad === undefined);
  if (open) failed.set(open.stage.id, [`ffmpeg finds no unused ${open.input.type === "A" ? "audio" : "video"} stream for an input of ${open.stage.name} that has no label. Label it, for example [0:${open.input.type.toLowerCase()}]${open.stage.name}.`]);
  return failed;
}

async function peekOnce(ffmpeg, inputs, graph, at, timeout, only) {
  const folder = mkdtempSync(path.join(tmpdir(), "ffpeek-"));
  try {
    const { graph: text, taps } = writeTapped(graph, at, only);
    const file = (key) => path.join(folder, `${key}.png`);
    const outputs = taps.flatMap(({ key }) => ["-map", `[${key}]`, ...(at === undefined ? ["-fps_mode", "passthrough"] : ["-frames:v", "1"]), "-update", "1", "-c:v", "png", "-f", "image2", file(key)]);
    const result = await run(ffmpeg, ["-hide_banner", "-nostdin", "-nostats", "-y", "-v", "level+verbose", ...inputs, "-filter_complex", text, ...outputs], timeout);
    const pads = new Map();
    for (const t of taps) {
      const info = readTap(result.log, t, at === undefined);
      const picture = existsSync(file(t.key)) && statSync(file(t.key)).size > 0 ? readFileSync(file(t.key)) : undefined;
      pads.set(t.pad, { type: t.type, info, picture });
    }
    return { ...result, pads };
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Stages that end before the chosen time have no frame there. Shows their last one instead:
 * for a still image that is the image itself.
 */
async function addLastFrames(ffmpeg, inputs, graph, pads, timeout) {
  const missing = new Set([...pads].filter(([, p]) => p.type === "V" && !p.picture).map(([pad]) => pad));
  if (missing.size === 0) return;
  const needed = new Set();
  for (const s of graph.stages) {
    if ([...s.inputs, ...s.outputs].some((x) => missing.has(x.pad))) withAncestors(graph.stages, s.id).forEach((x) => needed.add(x.id));
  }
  const part = { prefix: graph.prefix, stages: graph.stages.filter((s) => needed.has(s.id)) };
  const last = await peekOnce(ffmpeg, inputs, part, undefined, timeout, missing);
  if (last.timedOut) return;
  for (const [pad, p] of last.pads) if (p.picture && p.info) pads.set(pad, { ...p, ended: p.info.count > 1 ? p.info.time : 0 });
}

/** Adds "black", "unchanged" and similar notes to the pads. */
function addNotes(stages, pads, at) {
  const decoded = new Map();
  for (const [pad, p] of pads) {
    p.notes = [];
    if (p.type === "A") {
      if (!p.info || !p.picture) p.notes.push("no sound");
      else if (p.info.peak === -Infinity) p.notes.push("silent");
      else if (p.info.peak >= 0) p.notes.push("clipping");
    } else if (!p.picture) p.notes.push("no frame");
    else {
      try {
        decoded.set(pad, decodePng(p.picture));
      } catch {
        p.picture = undefined;
        p.notes.push("no frame");
        continue;
      }
      if (p.ended !== undefined) p.notes.push(p.info.count > 1 ? `ends at ${Number(p.ended.toFixed(2))} s` : "one frame");
      // The first frame from `at` on is at most one frame away, unless the stream has a gap there.
      else if (p.info && p.info.time - at > 1.5 / (p.info.fps ?? 1)) p.notes.push(`next frame at ${Number(p.info.time.toFixed(2))} s`);
      const empty = emptyKind(decoded.get(pad));
      if (empty) p.notes.push(empty);
    }
  }
  const passThrough = new Set(["split", "null", "copy", "setpts", "fps", "settb", "trim", "select", "concat"]);
  for (const stage of stages) {
    const before = stage.inputs.find((i) => i.type === "V");
    if (!before || passThrough.has(stage.name)) continue;
    for (const { pad } of stage.outputs) {
      const [a, b] = [pads.get(before.pad), pads.get(pad)];
      const same = decoded.has(before.pad) && decoded.has(pad) && a.info?.size === b.info?.size && a.info?.format === b.info?.format && a.info?.time === b.info?.time;
      if (same && looksSame(decoded.get(before.pad), decoded.get(pad))) b.notes.push("unchanged");
    }
  }
}

/** Finds the first filter ffmpeg can't run, by growing the graph one stage at a time. */
async function findFailures(ffmpeg, inputs, graph, at, timeout) {
  const failed = new Map();
  const blocked = new Set();
  for (const stage of graph.stages) {
    if (stage.parents.some((p) => failed.has(p) || blocked.has(p))) {
      blocked.add(stage.id);
      continue;
    }
    const part = { prefix: graph.prefix, stages: withAncestors(graph.stages, stage.id) };
    const result = await peekOnce(ffmpeg, inputs, part, at, timeout);
    if (result.code !== 0 && !result.timedOut) failed.set(stage.id, stage.unknown ? [`This ffmpeg has no filter named ${stage.name}. Check the spelling, or use a build that includes it.`] : failureLines(result));
  }
  return { failed, blocked };
}

/**
 * Peeks at a command at one or more times.
 * `output` is what readOutput found; without it, only the filters are checked.
 * Returns the stages plus, per time, the pads with pictures, facts and notes.
 */
export async function peek({ ffmpeg, inputs, graphs, maps = [], output, times, timeout = 120000 }) {
  const list = await run(ffmpeg, ["-hide_banner", "-filters"], 20000);
  const graph = readStages(graphs, parseFilterList(list.out));
  const failed = await pickStreams(ffmpeg, inputs, graph.stages, graphs, maps, timeout);
  const blocked = new Set();
  for (const s of graph.stages) if (s.parents.some((p) => failed.has(p) || blocked.has(p))) blocked.add(s.id);
  const working = () => ({ ...graph, streams: readStreams(graph.stages), stages: graph.stages.filter((s) => !failed.has(s.id) && !blocked.has(s.id)) });
  let usable = working();
  const shots = [];
  const warnings = [];
  for (const at of times) {
    let result = await peekOnce(ffmpeg, inputs, usable, at, timeout);
    if (result.code !== 0 && !result.timedOut) {
      const found = await findFailures(ffmpeg, inputs, usable, at, timeout);
      if (found.failed.size === 0) warnings.push(...failureLines(result));
      for (const [id, lines] of found.failed) failed.set(id, lines);
      for (const id of found.blocked) blocked.add(id);
      usable = working();
      if (found.failed.size && usable.stages.length + usable.streams.length) result = await peekOnce(ffmpeg, inputs, usable, at, timeout);
    }
    if (result.timedOut) warnings.push(`ffmpeg was still running after ${timeout / 1000} s at ${at} s, so ffpeek stopped it. Some stages may be missing.`);
    else await addLastFrames(ffmpeg, inputs, usable, result.pads, timeout);
    addNotes(usable.stages, result.pads, at);
    shots.push({ at, pads: result.pads });
  }
  const pads = shots.find((s) => s.pads.size)?.pads ?? new Map();
  const refused = await checkOutput({ output, stages: usable.stages, pads, run: (args) => run(ffmpeg, args, timeout), explain: failureLines });
  const ends = refused.map(({ lines, ...stage }, i) => {
    const id = graph.stages.length + i;
    failed.set(id, lines);
    return { ...stage, id };
  });
  return { stages: [...graph.stages, ...ends], failed, blocked, shots, warnings: [...new Set(warnings)] };
}
