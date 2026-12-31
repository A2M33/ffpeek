// Runs the installed ffmpeg on generated video. Set FFMPEG to test another build.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readCommand } from "../src/command.js";
import { main } from "../src/cli.js";
import { peek } from "../src/peek.js";
import { renderReport } from "../src/report.js";

const ffmpeg = process.env.FFMPEG ?? "ffmpeg";
let folder, clip, logo;
before(() => {
  folder = mkdtempSync(path.join(tmpdir(), "ffpeek-test-"));
  clip = path.join(folder, "clip.mkv");
  logo = path.join(folder, "logo.png");
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10:d=3", "-f", "lavfi", "-i", "sine=440:d=3", "-pix_fmt", "yuv420p", "-c:v", "ffv1", "-c:a", "pcm_s16le", clip]);
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=40x20", "-frames:v", "1", logo]);
});
after(() => rmSync(folder, { recursive: true, force: true }));

async function look(args, times = [1]) {
  const result = await peek({ ffmpeg, ...readCommand(args), times, timeout: 30000 });
  const stage = (name) => result.stages.find((s) => s.name === name);
  const pad = (name, shot = 0) => result.shots[shot].pads.get(stage(name)?.outputs[0].pad ?? name);
  return { ...result, stage, pad };
}

test("shows size, format and notes per stage", async () => {
  const r = await look(["-i", clip, "-i", logo, "-filter_complex", "[0:v]scale=160:-2,format=rgb24,hue=h=0[a];[a][1:v]overlay,fade=in:st=2:d=1[v]", "-map", "[v]", "out.mp4"]);
  assert.deepEqual([r.failed.size, r.warnings], [0, []]);
  assert.equal(r.pad("scale").info.size, "160x90");
  assert.deepEqual(r.pad("fade").notes, ["black"]);
  assert.deepEqual(r.pad("1:v").notes, ["one frame"]);
  assert.ok(r.pad("1:v").picture);
  assert.ok(!existsSync("out.mp4"));
});

test("leaves the pixel formats as ffmpeg picks them", async () => {
  const graph = (probe) => `[0:v]scale=160:-2${probe("scale")},format=rgb24,hue=h=0${probe("hue")}[a];[a][1:v]overlay${probe("overlay")},negate`;
  const plain = spawnSync(ffmpeg, ["-hide_banner", "-i", clip, "-i", logo, "-filter_complex", graph((n) => `,showinfo@${n}`), "-frames:v", "1", "-f", "null", "-"], { encoding: "utf8" }).stderr;
  const r = await look(["-i", clip, "-i", logo, "-filter_complex", graph(() => ""), "x"]);
  for (const name of ["scale", "hue", "overlay"]) assert.equal(r.pad(name).info.format, new RegExp(`showinfo@${name} .*? fmt:(\\S+)`).exec(plain)[1], name);
});

test("looks at more than one time", async () => {
  const r = await look(["-i", clip, "-vf", "fade=in:st=1:d=1", "x"], [0.5, 2.5]);
  assert.deepEqual(r.pad("fade", 0).notes, ["black"]);
  assert.deepEqual(r.pad("fade", 1).notes, ["unchanged"]);
});

test("shows the last frame of a stage that ended", async () => {
  const r = await look(["-i", clip, "-vf", "trim=0:0.5,negate", "x"]);
  assert.deepEqual(r.pad("negate").notes, ["ends at 0.4 s"]);
});

test("says when the frame comes from later than the chosen time", async () => {
  const r = await look(["-i", clip, "-vf", "fps=5,trim=2:3,negate,setpts=PTS-STARTPTS", "x"], [0.5]);
  assert.deepEqual(r.pad("fps").notes, []);
  assert.deepEqual(r.pad("negate").notes, ["next frame at 2 s"]);
  assert.deepEqual(r.pad("setpts").notes, []);
});

test("names the filter that fails and keeps the ones before it", async () => {
  const r = await look(["-i", clip, "-i", logo, "-filter_complex", "[0:v]negate[a];[a][1:v]hstack,vflip", "x"]);
  assert.deepEqual([...r.failed.keys()], [r.stage("hstack").id]);
  assert.match(r.failed.get(r.stage("hstack").id).join(" "), /height/);
  assert.deepEqual([...r.blocked], [r.stage("vflip").id]);
  assert.ok(r.pad("negate").picture);
  assert.match(renderReport(r, ["-i", "<b>"]), /ffmpeg stops here/);
  assert.ok(!renderReport(r, ["-i", "<b>"]).includes("<b>&"), "the command is escaped");
});

test("says when ffmpeg does not have the filter", async () => {
  const r = await look(["-i", clip, "-vf", "negate,nosuchfilter=2", "x"]);
  assert.match(r.failed.get(r.stage("nosuchfilter").id).join(" "), /no filter named nosuchfilter/);
  assert.ok(r.pad("negate").picture);
});

/** The inputs of a filter, as ffmpeg numbers them. */
const picked = (r, name) => r.stage(name).inputs.map((i) => i.pad);
const version = Number(/version n?(\d+)/.exec(execFileSync(ffmpeg, ["-version"], { encoding: "utf8" }))?.[1] ?? 99);
const logsChoice = { skip: version < 7 && "ffmpeg logs the streams it picks since 7.0" };

test("shows the streams ffmpeg picks for inputs without a label", logsChoice, async () => {
  const r = await look(["-i", clip, "-i", logo, "-filter_complex", "overlay;volume=2", "x"]);
  assert.deepEqual([picked(r, "overlay"), picked(r, "volume")], [["0:0", "1:0"], ["0:1"]]);
  assert.equal(r.pad("0:0").info.size, "320x180");
  assert.equal(r.pad("1:0").info.size, "40x20");
  assert.equal(r.pad("overlay").info.size, "320x180");
});

test("picks a stream that no label before it uses", logsChoice, async () => {
  const r = await look(["-i", clip, "-i", logo, "-filter_complex", "[0:v]negate[a];hue=s=0[b];[a][b]overlay", "x"]);
  assert.deepEqual(picked(r, "hue"), ["1:0"]);
  const late = await look(["-i", clip, "-i", logo, "-filter_complex", "hue=s=0[b];[0:v]negate[a];[a][b]overlay", "x"]);
  assert.deepEqual(picked(late, "hue"), ["0:0"]);
});

test("names the filter that has no stream left", logsChoice, async () => {
  const r = await look(["-i", clip, "-filter_complex", "overlay,negate", "x"]);
  assert.match(r.failed.get(r.stage("overlay").id).join(" "), /no unused video stream/);
  assert.deepEqual([...r.blocked], [r.stage("negate").id]);
  assert.ok(r.pad("0:0").picture);
});

test("reads the second video stream", async () => {
  const r = await look(["-i", clip, "-i", logo, "-map", "0:v", "-map", "1:v", "-filter:v:1", "negate", "x"]);
  assert.equal(r.pad("negate").info.size, "40x20");
});

test("shows the input when the first filter fails", async () => {
  const r = await look(["-i", clip, "-vf", "crop=9999:9999,negate", "x"]);
  assert.ok(r.failed.has(r.stage("crop").id));
  assert.ok(r.pad("0:v:0").picture);
});

test("measures sound", async () => {
  const r = await look(["-i", clip, "-af", "volume=0,aresample=22050", "x"]);
  assert.deepEqual(r.pad("volume").notes, ["silent"]);
  assert.equal(r.pad("aresample").info.rate, 22050);
  assert.ok(r.pad("0:a:0").picture);
});

test("stops on endless sources", async () => {
  const r = await look(["-loop", "1", "-i", logo, "-filter_complex", "[0]setsar=1;anullsrc,volume=2", "x"]);
  assert.deepEqual([r.failed.size, r.warnings], [0, []]);
});

test("says when the encoder refuses the size the filters give", { skip: !/libx264/.test(execFileSync(ffmpeg, ["-v", "error", "-encoders"], { encoding: "utf8" })) && "needs libx264" }, async () => {
  const refusal = async (...args) => {
    const r = await look(["-i", clip, ...args]);
    const end = r.stages.find((s) => s.outputs.length === 0);
    return end && r.failed.get(end.id).join(" ");
  };
  assert.match(await refusal("-vf", "scale=213:-2", "-c:v", "libx264", "o.mp4"), /width not divisible by 2.*write -2 instead of -1/);
  assert.match(await refusal("-filter_complex", "[0:v]scale=99:99[v]", "-map", "[v]", "-c:v", "libx264", "o.mp4"), /not divisible by 2/);
  assert.match(await refusal("-vf", "negate", "-c:v", "libx264", "o.webm"), /WebM/);
  assert.match(await refusal("-vf", "negate", "-c", "copy", "o.mkv"), /can't filter it/);
  assert.match(await refusal("-vf", "negate", "-c:v", "nosuch", "o.mkv"), /Unknown encoder/);
  assert.equal(await refusal("-vf", "scale=212:-2", "-c:v", "libx264", "o.mp4"), undefined);
  assert.equal(await refusal("-vf", "scale=213:-2,format=yuv444p", "-c:v", "libx264", "o.mp4"), undefined);
  assert.equal(await refusal("-vf", "scale=213:-2", "o%03d.png"), undefined);
  assert.equal(await refusal("-af", "volume=2", "-c:v", "copy", "o.mkv"), undefined);
});

test("writes the report and sets the exit code", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const out = path.join(folder, "r.html");
  assert.equal(await main(["-o", out, "ffmpeg", "-i", clip, "-vf", "negate", "x"]), 0);
  assert.match(readFileSync(out, "utf8"), /data:image\/png;base64/);
  assert.equal(await main(["-o", out, "ffmpeg", "-i", clip, "-vf", "nosuchfilter", "x"]), 1);
  assert.equal(await main(["ffmpeg", "-i", clip, "x"]), 2);
});
