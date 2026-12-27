/** Writes the result as one HTML file with the pictures inside. */
import { readStreams } from "./graph.js";

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Size, format and rate of a pad in one line. */
export function describe({ type, info }) {
  if (!info) return "";
  if (type === "A") return `${info.rate} Hz ${info.layout} ${info.format}`;
  return [info.size, info.format, info.fps && `${info.fps} fps`, !["1:1", "0:1"].includes(info.sar) && `SAR ${info.sar}`].filter(Boolean).join(" ");
}

const BAD = new Set(["black", "transparent", "no frame", "no sound", "silent", "clipping"]);

function picture(pad, name) {
  if (pad.picture) return `<button class="shot ${pad.type === "A" ? "wave" : ""}" aria-label="Enlarge ${escape(name)}"><img alt="${pad.type === "A" ? "Waveform" : "Frame"} after ${escape(name)}" src="data:image/png;base64,${pad.picture.toString("base64")}"></button>`;
  return `<div class="none">${pad.type === "A" ? "No sound reaches this point" : `No frame reaches this point`}</div>`;
}

function padBlock(pad, name, label) {
  const facts = describe(pad);
  const time = pad.type === "V" && pad.info ? `at ${Number(pad.info.time.toFixed(3))} s` : pad.info && pad.info.peak !== -Infinity ? `peak ${pad.info.peak.toFixed(1)} dB` : "";
  const notes = pad.notes.map((n) => `<span class="note ${BAD.has(n) ? "bad" : ""}">${escape(n)}</span>`).join("");
  return `<div class="pad">${picture(pad, name)}<div class="facts">${label ? `<b>[${escape(label)}]</b> ` : ""}${escape(facts)}${time ? ` <span>${escape(time)}</span>` : ""}</div>${notes ? `<div class="notes">${notes}</div>` : ""}</div>`;
}

function board(result, shot, index) {
  const columns = [[]];
  const streams = readStreams(result.stages);
  const maker = new Map();
  for (const { pad } of streams) {
    if (!shot.pads.has(pad)) continue;
    maker.set(pad, `in-${pad}`);
    columns[0].push(`<article data-id="in-${escape(pad)}"><h2>[${escape(pad)}]</h2>${padBlock(shot.pads.get(pad), pad, "")}</article>`);
  }
  for (const stage of result.stages) {
    const failed = result.failed.get(stage.id);
    const state = failed ? "failed" : result.blocked.has(stage.id) ? "blocked" : "";
    const from = stage.inputs.map((i) => maker.get(i.pad)).filter(Boolean);
    stage.outputs.forEach((o) => maker.set(o.pad, `s${stage.id}`));
    let body = "";
    if (failed) body = `<div class="error"><strong>ffmpeg stops here</strong>${failed.map((l) => `<p>${escape(l)}</p>`).join("")}</div>`;
    else if (state) body = `<div class="none">Not reached: a filter before this one failed</div>`;
    else body = stage.outputs.filter((o) => shot.pads.has(o.pad)).map((o) => padBlock(shot.pads.get(o.pad), stage.name, o.label)).join("");
    (columns[stage.depth] ??= []).push(`<article class="${state}" data-id="s${stage.id}" data-from="${escape(JSON.stringify([...new Set(from)]))}"><h2>${escape(stage.name)}</h2><code>${escape(stage.raw)}</code>${body}</article>`);
  }
  const filled = [...columns].filter((c) => c?.length);
  return `<section class="board" data-shot="${index}" ${index ? "hidden" : ""}><svg aria-hidden="true"></svg>${filled.map((c) => `<div class="column">${c.join("")}</div>`).join("")}</section>`;
}

const CSS = `
:root { color-scheme: light dark; --ground:#f2f5fa; --panel:#fff; --inset:#e4eaf3; --line:#cdd6e4; --trace:#9fb0c9; --ink:#0c1628; --ink-2:#4a5a73; --signal:#0788ad; --link:#1f5bd8; --fault:#c9343a; --check:#d5deeb; }
@media (prefers-color-scheme: dark) { :root { --ground:#0b1222; --panel:#111a2d; --inset:#18233a; --line:#22304b; --trace:#4a5f86; --ink:#e8eef8; --ink-2:#9dafcb; --signal:#4cc3ff; --link:#7fb0ff; --fault:#ff7a7a; --check:#25344f; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--ground); color: var(--ink); font: 15px/1.45 Archivo, system-ui, sans-serif; }
header { position: sticky; left: 0; padding: 20px 24px 0; max-width: 100vw; }
header pre { margin: 0; padding: 12px 14px; background: var(--inset); border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.5 "JetBrains Mono", Consolas, monospace; }
nav { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
nav button { font: inherit; padding: 5px 12px; color: var(--ink); background: var(--panel); border: 1px solid var(--line); border-radius: 4px; cursor: pointer; }
nav button[aria-pressed=true] { border-color: var(--signal); box-shadow: inset 0 0 0 1px var(--signal); }
.warning { margin: 12px 0 0; color: var(--fault); }
.board { position: relative; display: flex; align-items: center; gap: 56px; width: max-content; padding: 24px; }
.board[hidden] { display: none; }
.board svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.board path { fill: none; stroke: var(--trace); stroke-width: 1.5; }
.column { position: relative; display: flex; flex-direction: column; gap: 24px; }
article { width: 288px; padding: 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
article.failed { border-color: var(--fault); box-shadow: 0 0 0 1px var(--fault); }
article.blocked { opacity: .65; }
h2 { margin: 0; font-size: 16px; font-weight: 600; }
code { display: block; margin-top: 2px; color: var(--ink-2); font: 12px/1.45 "JetBrains Mono", Consolas, monospace; overflow-wrap: anywhere; max-height: 7.3em; overflow: auto; }
.pad { margin-top: 10px; }
.shot { display: flex; justify-content: center; width: 100%; padding: 0; border: 0; border-radius: 4px; overflow: hidden; cursor: zoom-in; background: repeating-conic-gradient(var(--check) 0 25%, var(--inset) 0 50%) 0 0/16px 16px; }
.shot.wave { background: #0b1222; }
.shot img { display: block; max-width: 100%; max-height: 320px; }
button:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.none { margin-top: 10px; padding: 28px 12px; text-align: center; color: var(--ink-2); background: var(--inset); border-radius: 4px; }
.facts { margin-top: 6px; font-size: 13px; } .facts span { color: var(--ink-2); }
.notes { display: flex; gap: 6px; margin-top: 6px; }
.note { padding: 1px 8px; font-size: 13px; border: 1px solid var(--trace); border-radius: 4px; }
.note.bad { color: var(--fault); border-color: var(--fault); }
.error { margin-top: 10px; color: var(--fault); overflow-wrap: anywhere; } .error p { margin: 4px 0 0; font-size: 14px; }
dialog { max-width: 96vw; max-height: 96vh; padding: 16px; color: var(--ink); background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
dialog::backdrop { background: rgb(5 9 18 / .7); }
dialog .pair { display: flex; flex-wrap: wrap; gap: 16px; justify-content: center; }
dialog figure { margin: 0; } dialog figcaption { margin-bottom: 6px; font-weight: 600; }
dialog img { display: block; max-width: min(640px, 90vw); max-height: 78vh; background: repeating-conic-gradient(var(--check) 0 25%, var(--inset) 0 50%) 0 0/16px 16px; }
`;

const SCRIPT = `
function draw(board) {
  const svg = board.querySelector("svg"), box = board.getBoundingClientRect();
  svg.replaceChildren();
  const cards = new Map([...board.querySelectorAll("article")].map((a) => [a.dataset.id, a]));
  for (const card of cards.values()) for (const id of JSON.parse(card.dataset.from || "[]")) {
    const a = cards.get(id).getBoundingClientRect(), b = card.getBoundingClientRect();
    const x1 = a.right - box.left, y1 = a.top + a.height / 2 - box.top, x2 = b.left - box.left, y2 = b.top + b.height / 2 - box.top;
    const bend = Math.min(56, x2 - x1) / 2;
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M" + x1 + " " + y1 + "H" + (x2 - bend * 1.6) + "L" + (x2 - bend * .4) + " " + y2 + "H" + x2);
    svg.append(path);
  }
}
const boards = [...document.querySelectorAll(".board")], tabs = [...document.querySelectorAll("nav button")];
const drawAll = () => boards.filter((b) => !b.hidden).forEach(draw);
tabs.forEach((tab, i) => tab.addEventListener("click", () => {
  boards.forEach((b, j) => (b.hidden = i !== j));
  tabs.forEach((t, j) => t.setAttribute("aria-pressed", i === j));
  drawAll();
}));
const dialog = document.querySelector("dialog"), pair = dialog.querySelector(".pair");
const figure = (title, img) => {
  const f = document.createElement("figure"), c = document.createElement("figcaption");
  c.textContent = title;
  f.append(c, img.cloneNode());
  return f;
};
document.addEventListener("click", (e) => {
  const shot = e.target.closest(".shot");
  if (!shot) return e.target === dialog && dialog.close();
  const card = shot.closest("article"), board = card.closest(".board");
  const before = JSON.parse(card.dataset.from || "[]").map((id) => board.querySelector('[data-id="' + CSS.escape(id) + '"]')).filter((c) => c.querySelector("img"));
  pair.replaceChildren(...before.map((c) => figure("Before: " + c.querySelector("h2").textContent, c.querySelector("img"))), figure("After: " + card.querySelector("h2").textContent, shot.querySelector("img")));
  dialog.showModal();
});
addEventListener("load", drawAll);
addEventListener("resize", drawAll);
`;

const quote = (arg) => (/^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg}"`);

export function renderReport(result, command) {
  const times = result.shots.map((s, i) => `<button aria-pressed="${i === 0}">${s.at} s</button>`).join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ffpeek</title>
<style>${CSS}</style>
</head>
<body>
<header><pre>${escape(["ffmpeg", ...command.map(quote)].join(" "))}</pre>${result.shots.length > 1 ? `<nav aria-label="Time">${times}</nav>` : ""}${result.warnings.map((w) => `<p class="warning">${escape(w)}</p>`).join("")}</header>
<main>${result.shots.map((s, i) => board(result, s, i)).join("")}</main>
<dialog aria-label="Before and after"><div class="pair"></div></dialog>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
