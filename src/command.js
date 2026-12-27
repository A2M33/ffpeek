/** Takes the inputs and the filters out of an ffmpeg command line. */
import { readFileSync } from "node:fs";

export class CommandError extends Error {}

const COMPLEX = /^-(filter_complex|lavfi)$/;
const FROM_FILE = /^-(\/filter_complex|\/lavfi|filter_complex_script)$/;
const SIMPLE_VIDEO = /^-(vf|filter:v(:0)?)$/;
const SIMPLE_AUDIO = /^-(af|filter:a(:0)?)$/;
/** Global options that would change the log this tool reads. */
const DROP_WITH_VALUE = /^-(v|loglevel|progress|stats_period)$/;
const DROP = /^-(y|n|report|hide_banner|nostdin|stats|nostats)$/;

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
    if (COMPLEX.test(arg)) graphs.push({ text: value() });
    else if (FROM_FILE.test(arg)) graphs.push({ text: readFile(value()) });
    else if (SIMPLE_VIDEO.test(arg)) graphs.push({ text: value(), simple: "v" });
    else if (SIMPLE_AUDIO.test(arg)) graphs.push({ text: value(), simple: "a" });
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
    graph.input = maps.find((m) => new RegExp(`^\\d+:${graph.simple}(:\\d+)?\\??$`).test(m))?.replace("?", "") ?? `0:${graph.simple}:0`;
  }
  return { inputs, graphs: graphs.map(({ text, input }) => ({ text, input })) };
}
