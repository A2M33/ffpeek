/** Reads ffmpeg filtergraphs into a list of stages and writes them back with taps. */

export class GraphError extends Error {}

/** Reads up to an unquoted character of `stops`, the way ffmpeg's av_get_token does. */
function readToken(text, start, stops) {
  let i = start;
  while (i < text.length && !stops.includes(text[i])) {
    if (text[i] === "\\") i += 2;
    else if (text[i] === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) throw new GraphError(`Missing closing ' in: ${text.slice(i, i + 40)}`);
      i = end + 1;
    } else i++;
  }
  i = Math.min(i, text.length);
  return { token: text.slice(start, i).trim(), end: i };
}

/** Splits a filtergraph into chains of { inputs, name, raw, outputs }, labels only. */
export function parseChains(text) {
  let i = 0;
  let prefix = "";
  const space = () => {
    while (/\s/.test(text[i] ?? "")) i++;
  };
  const labels = () => {
    const found = [];
    for (space(); text[i] === "["; space()) {
      const end = text.indexOf("]", i);
      if (end < 0) throw new GraphError(`Missing closing ] in: ${text.slice(i, i + 40)}`);
      found.push(text.slice(i + 1, end).trim());
      i = end + 1;
    }
    return found;
  };

  space();
  if (text.startsWith("sws_flags=", i)) {
    const end = text.indexOf(";", i);
    if (end < 0) throw new GraphError("sws_flags needs a ; after it");
    prefix = text.slice(i, end + 1);
    i = end + 1;
  }
  const chains = [[]];
  for (space(); i < text.length; space()) {
    const inputs = labels();
    const { token: raw, end } = readToken(text, i, "[],;");
    i = end;
    if (!raw) throw new GraphError(`Expected a filter at: ${text.slice(i, i + 40) || "the end of the graph"}`);
    const outputs = labels();
    chains.at(-1).push({ inputs, raw, name: raw.split(/[=@\s]/, 1)[0], outputs });
    if (i >= text.length) break;
    if (text[i] === ";") chains.push([]);
    else if (text[i] !== ",") throw new GraphError(`Expected , or ; at: ${text.slice(i, i + 40)}`);
    i++;
  }
  if (chains.at(-1).length === 0) chains.pop();
  if (chains.length === 0) throw new GraphError("The filtergraph is empty");
  return { prefix, chains };
}

/** Reads `ffmpeg -filters` into name -> { in, out }, for example { in: "VV", out: "V" }. */
export function parseFilterList(text) {
  const list = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*[A-Z.]{2,3}\s+(\S+)\s+([AVN|]+)->([AVN|]+)\s/.exec(line);
    if (m) list.set(m[1], { in: m[2].replace("|", ""), out: m[3].replace("|", "") });
  }
  return list;
}

/** A filter option by name, or by position for options written without a name. */
function option(raw, names, position) {
  const at = raw.indexOf("=");
  if (at < 0) return undefined;
  const parts = [];
  for (let i = at + 1; i <= raw.length; ) {
    const { token, end } = readToken(raw, i, ":");
    parts.push(token.replace(/'/g, ""));
    i = end + 1;
  }
  for (const part of parts) {
    const m = /^(\w+)=(.*)$/s.exec(part);
    if (m && names.includes(m[1])) return m[2];
  }
  const plain = parts[position];
  return plain !== undefined && !/^\w+=/.test(plain) ? plain : undefined;
}

const number = (value, fallback) => (Number.isInteger(Number(value)) && value !== undefined && value !== "" ? Number(value) : fallback);

/** Media types of the output pads: "V" and "A" letters. */
function outputPads(filter, signature, inputTypes) {
  const { name, raw, outputs } = filter;
  if (!signature.out.includes("N")) return signature.out;
  const own = name.startsWith("a") || inputTypes[0] === "A" ? "A" : "V";
  const labelled = Math.max(outputs.length, 1);
  switch (name) {
    case "split":
    case "asplit":
      return own.repeat(number(option(raw, ["outputs"], 0), 2));
    case "concat":
      return "V".repeat(number(option(raw, ["v"], 1), 1)) + "A".repeat(number(option(raw, ["a"], 2), 0));
    case "ebur128":
      return number(option(raw, ["video"], 0), 0) ? "VA" : "A";
    default:
      return own.repeat(labelled);
  }
}

/** Filters whose first option is the number of inputs, 2 unless set. */
const COUNTED = /^([hvx]stack(_\w+)?|a?mix|amerge|a?interleave|a?streamselect)$/;

/** Media types of the input pads. For filters with a variable number, `given` pads decide. */
function inputPads(filter, signature, given) {
  if (!signature.in.includes("N")) return signature.in;
  if (filter.name === "concat") {
    const segment = "V".repeat(number(option(filter.raw, ["v"], 1), 1)) + "A".repeat(number(option(filter.raw, ["a"], 2), 0));
    return segment.repeat(number(option(filter.raw, ["n"], 0), 2));
  }
  const type = signature.out === "A" || filter.name.startsWith("a") ? "A" : "V";
  const wanted = COUNTED.test(filter.name) ? number(option(filter.raw, ["inputs", "nb_inputs", "n"], 0), 2) : 1;
  return type.repeat(Math.max(given, wanted));
}

/**
 * Turns graphs into stages in the order ffmpeg runs them.
 * `graphs` holds { text, input }: `input` is the stream a -vf or -af graph reads.
 * A stage has inputs [{ pad, type }] and outputs [{ pad, type, label }]; `pad` is a unique
 * name, or a stream such as "0:v", or undefined where ffmpeg picks the stream itself.
 */
export function readStages(graphs, filters) {
  const stages = [];
  let prefix = "";
  graphs.forEach(({ text, input }, g) => {
    const parsed = parseChains(text);
    prefix ||= parsed.prefix;
    const made = new Set(parsed.chains.flat().flatMap((f) => f.outputs));
    const padOf = (label) => (made.has(label) ? `g${g}_${label.replace(/\W/g, (c) => `_${c.codePointAt(0)}_`)}` : label);
    for (const chain of parsed.chains) {
      let open = input && !chain[0].inputs.length && chain === parsed.chains[0] ? [input] : [];
      chain.forEach((filter) => {
        const signature = filters.get(filter.name) ?? { in: "V", out: "V", unknown: true };
        const id = stages.length;
        // Labelled pads come first, then what the filter before left open.
        const given = [...filter.inputs.map(padOf), ...open];
        const types = inputPads(filter, signature, given.length);
        const inputs = [...types].map((type, i) => ({ pad: given[i], type }));
        open = given.slice(types.length);
        const outTypes = outputPads(filter, signature, types);
        const outputs = [...outTypes].map((type, i) => {
          const label = filter.outputs[i];
          const pad = label === undefined ? `s${id}_${i}` : padOf(label);
          if (label === undefined) open.push(pad);
          return { pad, type, label };
        });
        stages.push({ id, graph: g, raw: filter.raw, name: filter.name, inputs, outputs, unknown: Boolean(signature.unknown) && filters.size > 0 });
      });
    }
  });
  return { prefix, stages: sortStages(stages) };
}

/** Orders stages so that each comes after the ones it reads, and notes those as `parents`. */
function sortStages(stages) {
  const maker = new Map(stages.flatMap((s) => s.outputs.map((o) => [o.pad, s])));
  const sorted = [];
  const state = new Map();
  const visit = (stage) => {
    if (state.get(stage) === "done") return;
    if (state.get(stage) === "open") throw new GraphError(`The graph loops back into ${stage.raw}`);
    state.set(stage, "open");
    const parents = [...new Set(stage.inputs.map((i) => maker.get(i.pad)).filter(Boolean))];
    parents.forEach(visit);
    stage.parents = parents.map((p) => p.id);
    stage.depth = Math.max(0, ...parents.map((p) => p.depth)) + 1;
    state.set(stage, "done");
    sorted.push(stage);
  };
  stages.forEach(visit);
  return sorted;
}

/**
 * One graph per -filter_complex that only reads the streams the real one reads, in the same
 * order, so that ffmpeg's log tells which stream it picks for each input without a label.
 * `inputs[n]` is the stage input that ffmpeg calls input n of that graph.
 */
export function writeProbes(stages, graphs) {
  const made = new Set(stages.flatMap((s) => s.outputs.map((o) => o.pad)));
  const probes = [];
  graphs.forEach(({ input }, g) => {
    if (input) return;
    const own = stages.filter((s) => s.graph === g).sort((a, b) => a.id - b.id);
    const inputs = own.flatMap((stage) => stage.inputs.filter((i) => !made.has(i.pad)).map((i) => ({ stage, input: i })));
    const sinks = inputs.map(({ input: i }) => `${i.pad === undefined ? "" : `[${i.pad}]`}${i.type === "A" ? "anullsink" : "nullsink"}`);
    probes.push({ inputs, output: `[probe${g}]`, text: [...sinks, `color=s=16x16:d=0.1[probe${g}]`].join(";") });
  });
  return probes;
}

/** The streams the graph reads directly, such as "0:v", each once. */
export function readStreams(stages) {
  const made = new Set(stages.flatMap((s) => s.outputs.map((o) => o.pad)));
  const streams = new Map();
  for (const { pad, type } of stages.flatMap((s) => s.inputs)) if (pad !== undefined && !made.has(pad)) streams.set(pad, type);
  return [...streams].map(([pad, type]) => ({ pad, type }));
}

/** The stage and everything it reads from. */
export function withAncestors(stages, id) {
  const byId = new Map(stages.map((s) => [s.id, s]));
  const wanted = new Set();
  const add = (i) => {
    if (wanted.has(i)) return;
    wanted.add(i);
    byId.get(i).parents.forEach(add);
  };
  add(id);
  return stages.filter((s) => wanted.has(s.id));
}

const WAVE_SECONDS = 60;

/** Filters that turn one pad into a small picture. `@name` lets the log name the tap. */
function tap(type, key, at) {
  return type === "V"
    ? `${at === undefined ? "" : `trim=start=${at},`}showinfo@${key}=checksum=0,scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease,format=rgba`
    : `atrim=end=${WAVE_SECONDS},aresample@${key},aformat=sample_fmts=flt,astats@${key}=measure_perchannel=none:measure_overall=Peak_level+RMS_level,showwavespic=s=640x160:split_channels=1:colors=0x4cc3ff`;
}

/**
 * Writes a graph in which each output pad of `stages`, and each stream they read, also goes to a
 * picture. Splitting before the tap leaves the original links as they were; the scale and
 * aresample filters in the tap keep its pixel format from reaching back into the graph.
 * Without `at`, a tap passes every frame. With `only`, just those pads get a tap.
 */
export function writeTapped({ prefix, stages, streams = readStreams(stages) }, at, only) {
  const lines = [];
  const taps = [];
  const readBy = new Map();
  stages.forEach((s) => s.inputs.forEach((input, i) => input.pad !== undefined && readBy.set(`${s.id}:${i}`, input.pad)));
  const used = new Set(readBy.values());
  const addTap = (from, type, pad) => {
    if (only && !only.has(pad)) {
      lines.push(`[${from}]${type === "A" ? "anullsink" : "nullsink"}`);
      return;
    }
    const key = `t${taps.length}`;
    lines.push(`[${from}]${tap(type, key, at)}[${key}]`);
    taps.push({ key, pad, type });
  };
  for (const { pad, type } of streams) if (!only || only.has(pad)) addTap(pad, type, pad);
  for (const stage of stages) {
    const inputs = stage.inputs.map((i) => (i.pad === undefined ? "" : `[${i.pad}]`)).join("");
    const outputs = stage.outputs.map((o) => `[${used.has(o.pad) ? `${o.pad}_all` : o.pad}]`).join("");
    lines.push(`${inputs}${stage.raw}${outputs}`);
    for (const { pad, type } of stage.outputs) {
      if (used.has(pad)) {
        lines.push(`[${pad}_all]${type === "A" ? "asplit" : "split"}=2[${pad}][${pad}_tap]`);
        addTap(`${pad}_tap`, type, pad);
      } else addTap(pad, type, pad);
    }
  }
  return { graph: prefix + lines.join(";"), taps };
}
