import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CommandError, readCommand } from "./command.js";
import { GraphError, readStreams } from "./graph.js";
import { peek } from "./peek.js";
import { describe, renderReport } from "./report.js";

const HELP = `ffpeek: see the frame after each filter in an ffmpeg command

Usage
  ffpeek [options] ffmpeg -i in.mp4 -vf "scale=640:-2,hue=s=0" out.mp4

Put ffpeek in front of your command. It reads the inputs and filters, writes
ffpeek.html, and leaves the output file of your command alone.

Options
  --at <times>       Times to look at, in seconds or as ffmpeg writes them:
                     2 or 0,2.5,1:30 or 500ms (default 1)
  -o, --out <file>   Report file (default ffpeek.html)
  --open             Open the report in the browser
  --timeout <s>      Stop ffmpeg after this many seconds (default 120)
  -h, --help         Show this help
  --version          Show the version

Set FFMPEG to use another ffmpeg.`;

/** Seconds from a time as ffmpeg takes it: 2.5, 2.5s, 500ms, 200us, 1:30 or 00:01:30.5. NaN if it is none of these. */
export function readTime(text) {
  const plain = /^(\d+\.?\d*|\.\d+)(s|ms|us)?$/.exec(text.trim());
  if (plain) return Number(plain[1]) / { s: 1, ms: 1e3, us: 1e6 }[plain[2] ?? "s"];
  const clock = /^(?:(\d+):)?([0-5]?\d):([0-5]?\d(?:\.\d*)?)$/.exec(text.trim());
  return clock ? Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : NaN;
}

export function readOptions(args) {
  const options = { times: [1], out: "ffpeek.html", open: false, timeout: 120 };
  let i = 0;
  const value = () => {
    if (i + 1 >= args.length) throw new CommandError(`${args[i]} needs a value`);
    return args[++i];
  };
  for (; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--at") {
      const text = value();
      options.times = text.split(",").map(readTime);
      if (options.times.some((t) => !Number.isFinite(t))) throw new CommandError(`--at takes times such as 2, 0,2.5 or 1:30. Got: ${text}`);
    } else if (arg === "-o" || arg === "--out") options.out = value();
    else if (arg === "--open") options.open = true;
    else if (arg === "--timeout") {
      options.timeout = Number(value());
      if (!(options.timeout > 0)) throw new CommandError("--timeout takes a number of seconds");
    } else if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "--version") options.version = true;
    else break;
  }
  if (args[i] === "--") i++;
  let command = args.slice(i);
  if (/^ffmpeg(\.exe)?$/i.test(path.basename((command[0] ?? "").replace(/\\/g, "/")))) {
    if (/[\\/]/.test(command[0])) options.ffmpeg = command[0];
    command = command.slice(1);
  }
  return { ...options, command };
}

function openFile(file) {
  const [command, args] = process.platform === "win32" ? ["explorer.exe", [file]] : [process.platform === "darwin" ? "open" : "xdg-open", [file]];
  spawn(command, args, { detached: true, stdio: "ignore" }).on("error", () => undefined).unref();
}

const short = (text, width) => (text.length > width ? `${text.slice(0, width - 1)}…` : text);

/** The same facts as the report, as text. */
export function summary(result) {
  const lines = [];
  for (const shot of result.shots) {
    if (result.shots.length > 1) lines.push(`${lines.length ? "\n" : ""}at ${shot.at} s`);
    const row = (name, p) => lines.push(`  ${short(name, 40).padEnd(41)} ${describe(p).padEnd(34)} ${p.notes.join(", ")}`.trimEnd());
    for (const { pad } of readStreams(result.stages)) if (shot.pads.has(pad)) row(`[${pad}]`, shot.pads.get(pad));
    for (const stage of result.stages) {
      const name = stage.raw.replace(/\s+/g, " ");
      if (result.failed.has(stage.id)) {
        lines.push(`  ${short(name, 40).padEnd(41)} FAILED`, ...result.failed.get(stage.id).map((l) => `      ${l}`));
      } else if (result.blocked.has(stage.id)) lines.push(`  ${short(name, 40).padEnd(41)} not reached`);
      else {
        for (const o of stage.outputs) if (shot.pads.has(o.pad)) row(stage.outputs.length > 1 ? `${short(name, 26)} [${o.label ?? o.pad}]` : name, shot.pads.get(o.pad));
      }
    }
  }
  return lines.join("\n");
}

export async function main(args) {
  try {
    const options = readOptions(args);
    if (options.version) {
      console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
      return 0;
    }
    if (options.help || options.command.length === 0) {
      console.log(HELP);
      return options.help ? 0 : 2;
    }
    const { inputs, graphs, maps, output } = readCommand(options.command);
    const result = await peek({ ffmpeg: options.ffmpeg ?? process.env.FFMPEG ?? "ffmpeg", inputs, graphs, maps, output, times: options.times, timeout: options.timeout * 1000 });
    const out = path.resolve(options.out);
    writeFileSync(out, renderReport(result, options.command));
    console.log(summary(result));
    for (const w of result.warnings) console.log(`\n! ${w}`);
    console.log(`\nReport: ${out}`);
    if (options.open) openFile(out);
    return result.failed.size || result.warnings.length ? 1 : 0;
  } catch (error) {
    const expected = error instanceof CommandError || error instanceof GraphError || !(error instanceof TypeError || error instanceof ReferenceError);
    console.error(`ffpeek: ${expected ? error.message : error.stack}`);
    return 2;
  }
}
