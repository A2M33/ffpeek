/** Takes the inputs and the filters out of an ffmpeg command line. */
import { readFileSync } from "node:fs";
import { readOutput } from "./encode.js";

export class CommandError extends Error {}

const COMPLEX = /^-(filter_complex|lavfi)$/;
const FROM_FILE = /^-(\/filter_complex|\/lavfi|filter_complex_script)$/;
/** -vf, -af, -filter:v:1, the same with -/ to read a file, and the older -filter_script:v. */
const SIMPLE = /^-(\/?)(?:([va])f|filter(_script)?(?::(.*))?)$/;
/** Global options that would change the log this tool reads. */
const DROP_WITH_VALUE = /^-(v|loglevel|progress|stats_period)$/;
const DROP = /^-(y|n|report|hide_banner|nostdin|stats|nostats)$/;

/** The stream type and index a -vf, -af or -filter option is for, and whether its value is a file. */
function readSimple(arg) {
  const m = SIMPLE.exec(arg);
  if (!m) return undefined;
  const spec = /^([vVa])(?::(\d+))?$/.exec(m[2] ?? m[4] ?? "");
  if (!spec) throw new CommandError(`ffpeek can't tell which stream ${arg} is for. Use -filter:v or -filter:a, with an index if you need one, such as -filter:v:1.`);
  return { type: spec[1].toLowerCase(), index: Number(spec[2] ?? 0), file: Boolean(m[1] || m[3]) };
}

export function readCommand(args, readFile = (path) => readFileSync(path, "utf8")) {
  const graphs = [];
  const rest = [];
  const maps = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const value = () => {
      if (i + 1 >= args.length) throw new CommandError(`${arg} needs a value`);
      return args[++i];
    };
    const simple = readSimple(arg);
    if (COMPLEX.test(arg)) graphs.push({ text: value() });
    else if (FROM_FILE.test(arg)) graphs.push({ text: readFile(value()) });
    else if (simple) graphs.push({ text: simple.file ? readFile(value()) : value(), simple });
    else if (DROP_WITH_VALUE.test(arg)) value();
    else if (DROP.test(arg)) continue;
    else if (arg === "-i") rest.push(arg, value());
    else {
      if (arg === "-map") maps.push(args[i + 1] ?? "");
      rest.push(arg);
    }
  }
  if (graphs.length === 0) throw new CommandError("No filters found. ffpeek reads -vf, -af and -filter_complex.");
  // Everything after the last input belongs to the output file, which ffpeek never writes.
  const last = rest.lastIndexOf("-i");
  const inputs = last < 0 ? [] : rest.slice(0, last + 2);
  for (const graph of graphs) {
    if (!graph.simple) continue;
    if (inputs.length === 0) throw new CommandError("The command has no -i input");
    const { type, index } = graph.simple;
    const mapped = maps.filter((m) => new RegExp(`^\\d+:${type}(:\\d+)?\\??$`).test(m));
    graph.input = mapped[index]?.replace("?", "") ?? `0:${type}:${index}`;
  }
  // Maps of whole streams. The ones in brackets are outputs of the graph.
  return { inputs, graphs: graphs.map(({ text, input }) => ({ text, input })), maps: maps.filter((m) => /^-?\d/.test(m)), output: readOutput(rest.slice(inputs.length)) };
}
