# ffpeek

See the frame after each filter in an ffmpeg command, and find the filter that breaks it.

![An ffpeek report: the input, each filter with its frame, and a fade at the end marked black](docs/report.png)

This command puts a blurred copy of a phone clip behind the clip. The output turned black, and the last card shows why: `fade=out` starts at 4 seconds, two seconds before the frame you are looking at.

## Install

You need [Node.js](https://nodejs.org) 20 or newer, and ffmpeg on your `PATH`.

```sh
npm install -g ffpeek
```

## Use

Put `ffpeek` in front of your ffmpeg command:

```sh
ffpeek --at 6 --open ffmpeg -i phone.mp4 -filter_complex "[0:v]scale=1280:720,hue=s=0[v]" -map "[v]" out.mp4
```

ffpeek reads the inputs and the filters, runs them, and writes `ffpeek.html`. It never writes the output file of your command. Click a frame in the report to see it next to the frame before the filter.

You get the same facts in the terminal:

```
  [0:v]                                     1080x1920 yuv420p 30 fps
  scale=1280:720                            1280x720 yuv420p 30 fps SAR 81:256
  scale=-2:640                              360x640 yuv420p 30 fps
  hstack                                    FAILED
      Input 1 height 640 does not match input 0 height 720.
```

| Option | |
|---|---|
| `--at 2` or `--at 0,2.5,1:30` | Times to look at, in seconds or as ffmpeg writes them (`00:01:30.5`, `500ms`). The default is 1. With more than one time, the report has a button for each |
| `-o report.html` | Where to write the report |
| `--open` | Open the report in your browser |
| `--timeout 300` | Stop ffmpeg after this many seconds. The default is 120 |

Set the `FFMPEG` environment variable to use another ffmpeg.

ffpeek exits with 0 if all filters ran and the encoder takes the result, 1 if ffmpeg failed or timed out, and 2 if it could not read the command.

## What it marks

- `black`, `transparent`: the whole frame is.
- `unchanged`: the filter left this frame as it was. A `fade` that has not started looks like this.
- `ends at 0.48 s`: the stream stops before the time you asked for, so you see its last frame.
- `next frame at 10 s`: the stream has no frame at the time you asked for, so you see a later one. You get this after `trim=10:12` without `setpts=PTS-STARTPTS`.
- `one frame`: a still image.
- `silent`, `clipping`: no sound, or a peak at 0 dB or above. Sound shows as a waveform of its first 60 seconds.

If ffmpeg refuses the command, ffpeek adds the filters one by one until it finds the one that fails. You still get the frames before it.

![A report where hstack failed because its inputs have different heights](docs/failed.png)

## Errors after the last filter

Your filters can all run while the encoder refuses their result. To find that, ffpeek encodes one test frame with the size, pixel format and options of your command, and shows the reason:

```
  scale=-1:480                              853x480 yuv420p 30 fps SAR 2560:2559
  -c:v libx264 -crf 20 small.mp4            FAILED
      width not divisible by 2 (853x480)
```

It also catches a format that can't hold the codec (H.264 in `.webm`), a profile that can't hold the pixel format, and `-c copy` together with a filter. The test frame goes to a temporary folder.

## How it works

ffpeek rewrites the filtergraph: each output goes through `split`, one copy continues to the next filter and the other becomes a small PNG. A `scale` filter sits before each PNG, so the conversion to RGB does not change the pixel formats inside your graph. The tests compare those formats with a plain ffmpeg run.

## Limits

- It reads `-vf`, `-af`, `-filter:v:1`, `-filter_complex`, `-lavfi` and graphs in files (`-/vf graph.txt`). With `-vf` it looks at the first video stream, or at the one you chose with `-map`. A plain `-filter` needs `:v` or `:a`.
- ffmpeg decodes from the start of the input up to `--at`. For a late moment in a long file, put `-ss` before `-i`.
- The encoder check covers video, in commands with one output file.
- Frames on a GPU (`scale_cuda`, `overlay_qsv` and similar) need a `hwdownload` before ffpeek can show them.
- If an input has no label, as in `-filter_complex overlay`, ffmpeg picks the stream. The report shows which one (`[1:0]` is the first stream of the second input). This needs ffmpeg 7.0 or newer; with an older one that input has no card.

## Develop

```sh
npm test
```

The tests run your ffmpeg on small generated clips. ffpeek has no dependencies.

## License

MIT
