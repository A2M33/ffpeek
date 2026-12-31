/** Checks that the output file of the command can take the video the filters give. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Output options without a value. */
const FLAG = /^-(an|vn|sn|dn|shortest|copyts|start_at_zero|bitexact|autorotate|autoscale|ignore_unknown|copy_unknown|xerror|benchmark|benchmark_all|re|psnr|no\w+)$/;
/** Options that decide whether the encoder and the file format take a frame. */
const CODEC = /^-(?:(?:c|codec)(?::v)?|vcodec)$/;
const KEPT = /^-(?:(?:pix_fmt|profile|level|preset|tune|crf|qp|b|r|s|strict)(?::v)?|tag:v|vtag|f|x26[45]-params)$/;
/** Options for one of several streams, such as -c:v:1. */
const ONE_STREAM = /^-(?:c|codec|pix_fmt|profile|level|preset|tune|crf|qp|b|r|s|tag):(?:v:)?\d/;
/** Formats that are files. Others may open a window, a device or a connection. */
const FILE_FORMAT = /^(mp4|mov|ipod|matroska|webm|flv|mpegts|avi|gif|apng|webp|image2|hls|segment|dash|mxf|ogg|rawvideo|null)$/;

/**
 * Reads the arguments after the last input. Returns { args, codec, name, text }, or undefined
 * when there is no single output file with video that a test run can stand in for.
 */
export function readOutput(tail) {
  const args = [];
  let codec, format, file;
  for (let i = 0; i < tail.length; i++) {
    const arg = tail[i];
    if (!/^-./.test(arg)) {
      if (i < tail.length - 1) return undefined; // more than one output
      file = arg;
    } else if (arg === "-vn" || ONE_STREAM.test(arg)) return undefined;
    else if (!FLAG.test(arg)) {
      const value = tail[++i];
      if (CODEC.test(arg)) codec = value; // the last one wins in ffmpeg too
      else if (KEPT.test(arg)) args.push(arg, value);
      if (arg === "-f") format = value;
    }
  }
  if (file === undefined || (format && !FILE_FORMAT.test(format))) return undefined;
  const elsewhere = file === "-" || /^\w{2,}:/.test(file);
  const name = elsewhere ? "output" : path.basename(file.replace(/\\/g, "/"));
  if (!format && !path.extname(name)) return undefined;
  if (codec) args.unshift("-c:v", codec);
  return { args, codec, name, text: [...args, file].join(" ") };
}

/** The outputs of the graph that no filter reads. */
function finalPads(stages) {
  const read = new Set(stages.flatMap((s) => s.inputs.map((i) => i.pad)));
  return stages.flatMap((stage) => stage.outputs.filter((o) => o.type === "V" && !read.has(o.pad)).map((o) => ({ stage, pad: o.pad })));
}

const COPY = "-c copy takes the video as it is in the input, so ffmpeg can't filter it. Choose an encoder, for example -c:v libx264.";
const ODD = "Most H.264 and H.265 video needs an even width and height. In scale, write -2 instead of -1, or end with crop=trunc(iw/2)*2:trunc(ih/2)*2.";

/**
 * Encodes one plain frame of the same size and pixel format as each end of the graph, with the
 * options of the command, into a temporary folder. Returns a stage for each one that fails, with
 * the reason in `lines`. `run(args)` runs ffmpeg and `explain(result)` gives its error lines.
 */
export async function checkOutput({ output, stages, pads, run, explain }) {
  const refused = [];
  if (!output) return refused;
  for (const { stage, pad } of finalPads(stages)) {
    const { info } = pads.get(pad) ?? {};
    if (!info) continue;
    let lines;
    if (output.codec === "copy") lines = [COPY];
    else {
      const folder = mkdtempSync(path.join(tmpdir(), "ffpeek-"));
      try {
        const source = `color=s=${info.size}:r=${info.fps ?? 25},format=${info.format}`;
        const result = await run(["-hide_banner", "-nostdin", "-nostats", "-y", "-v", "level+verbose", "-f", "lavfi", "-i", source, "-frames:v", "1", ...output.args, path.join(folder, output.name)]);
        if (result.code === 0 || result.timedOut) continue;
        lines = explain(result);
        if (info.size.split("x").some((n) => n % 2) && lines.some((l) => /divisible by 2|chroma subsampling/.test(l))) lines.push(ODD);
      } finally {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
      }
    }
    refused.push({ name: output.name, raw: output.text, inputs: [{ pad, type: "V" }], outputs: [], parents: [stage.id], depth: stage.depth + 1, lines });
  }
  return refused;
}
