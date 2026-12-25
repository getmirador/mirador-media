import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { exifFacts, exifOf } from "../host/exif.ts";
import { programPath } from "../host/ffmpeg-build.ts";

const ffmpeg = programPath("ffmpeg");
const ffprobe = programPath("ffprobe");

const miradorDir = process.env.MIRADOR_DIR ?? join(import.meta.dirname, "..", "..", "visualized-claude-sessions");
const pluginDir = process.env.MEDIA_PLUGIN_DIR ?? join(import.meta.dirname, "..");
const profileName = "media";

/** Mirador's test host and helpers, from its checkout: loaded in the hooks, as Playwright also imports this file in a process that never runs them. */
type Helpers = typeof import("../../visualized-claude-sessions/e2e/helpers.ts");
type TestHostModule = typeof import("../../visualized-claude-sessions/e2e/test-host.ts");
let mirador: Helpers;
let host: InstanceType<TestHostModule["TestHost"]>;

const prompts = () => readFileSync(join(host.root, "prompts"), "utf8");
const appFrame = (page: Page) => page.locator(".canvas-panel:visible .canvas-frame.app iframe");
const view = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-frame.app iframe");

/**
 * A 45 second clip of ffmpeg's test pattern, long enough to mark the moment the acceptance names, 0:39, with a tone. The
 * tone stops short of the end, so that Opus's padding doesn't make the clip a few milliseconds longer.
 */
function testClip(path: string) {
  const sources = ["-f", "lavfi", "-i", "testsrc2=s=320x240:r=10:d=45", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=44.5"];
  execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...sources, "-c:v", "libvpx", "-b:v", "300k", "-c:a", "libopus", path]);
}

/** A photo of the test pattern, 320×240, as a camera would write it. */
const testPhoto = (path: string) => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240", "-frames:v", "1", "-q:v", "2", path]);

const durationOf = (path: string) => Number(execFileSync(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], { encoding: "utf8" }));

test.beforeAll(async () => {
  const { TestHost, writeBunProgram } = (await import(join(miradorDir, "e2e", "test-host.ts"))) as TestHostModule;
  mirador = (await import(join(miradorDir, "e2e", "helpers.ts"))) as Helpers;
  host = new TestHost({ fakePrograms: true });
  writeBunProgram(host.fakeProgramsDir, "opencode", join(miradorDir, "e2e", "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts") });
  writeFileSync(join(host.root, "prompts"), "");
  mkdirSync(join(host.dataDir, "plugins"), { recursive: true });
  symlinkSync(pluginDir, join(host.dataDir, "plugins", "media"));
  await host.start();
  testClip(join(host.projectDir, "clip.webm"));
  testPhoto(join(host.projectDir, "photo.jpg"));
  copyFileSync(join(pluginDir, "tests", "fixtures", "odd.heic"), join(host.projectDir, "IMG_2.HEIC"));
});
test.afterAll(async () => {
  await host?.stop();
  await host?.cleanUp();
});

/** The fake agent offers no model to pick, so this is Mirador's startConversation without that wait. */
async function startConversation(page: Page) {
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  return page.url().match(/#\/c\/(.+)$/)![1]!;
}

/** Signs in, adds the project and the fake agent's profile unless an earlier test did, and starts a conversation with it. */
async function startWithTheAgent(page: Page) {
  await mirador.signIn(page, host);
  const [newConversation, addProject] = [page.getByRole("button", { name: "+ New conversation" }), page.getByRole("button", { name: "+ Add a project directory" })];
  await expect(newConversation.or(addProject)).toBeVisible();
  if (await addProject.isVisible()) {
    await mirador.addWorkspace(page, host.projectDir);
    const profiles = await mirador.createProfile(page, profileName, "", "", "opencode");
    await profiles.getByRole("button", { name: "Close" }).click();
  }
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });
  const conversation = await startConversation(page);
  await mirador.sendMessage(page, "Start");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  return conversation;
}

/** A video just swapped in is black until it loads, while its time already reads as asked. */
async function untilTheVideoShowsItsTime(page: Page) {
  await expect.poll(() => view(page).locator("video").evaluate((video: HTMLVideoElement) => !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)).toBe(true);
  await mirador.untilFramePainted(page, appFrame(page));
}

/** Drags across the frame between two points given as fractions of it, as the user draws a box. */
async function drawBox(page: Page, from: [number, number], to: [number, number]) {
  const frame = (await view(page).locator(".frame").boundingBox())!;
  const at = ([x, y]: [number, number]) => [frame.x + frame.width * x, frame.y + frame.height * y] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]));
  await page.mouse.move(...at(to));
  await page.mouse.up();
}

/** Drags a finger across the view between two points given as fractions of the element, as Chrome's touch input does. */
async function swipe(page: Page, element: ReturnType<ReturnType<typeof view>["locator"]>, from: [number, number], to: [number, number]) {
  const bounds = (await element.boundingBox())!;
  const touchAt = ([x, y]: [number, number]) => [{ x: bounds.x + bounds.width * x, y: bounds.y + bounds.height * y }];
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchAt(from) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchAt([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchAt(to) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await touch.detach();
}

interface Sample {
  time: number;
  /** The frame on show since the sample before, so the view has had time to draw it. A busy browser shows frames later than the clock says. */
  frame: number | undefined;
  rate: number;
  level: number | null;
  filter: string;
}

type RecordingWindow = Window & { shownFrames?: number[]; playheads?: number[]; samples?: Sample[]; soundLevel?: () => number };

/** Listens to whatever a page plays through Web Audio, for soundLevel to say how loud it is now. */
function tapTheSound() {
  const connect = AudioNode.prototype.connect as (this: AudioNode, destination: AudioNode, ...rest: number[]) => AudioNode;
  AudioNode.prototype.connect = function (this: AudioNode, destination: AudioNode, ...rest: number[]) {
    if (destination instanceof AudioDestinationNode) {
      const analyser = this.context.createAnalyser();
      connect.call(this, analyser);
      const samples = new Float32Array(analyser.fftSize);
      (window as RecordingWindow).soundLevel = () => {
        analyser.getFloatTimeDomainData(samples);
        return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
      };
    }
    return connect.call(this, destination, ...rest);
  } as typeof AudioNode.prototype.connect;
}

/**
 * Records the time of every frame the video shows from now on, and every 50 ms its time, speed, sound level and filter,
 * until it pauses, for playback to read.
 */
const recordPlayback = (page: Page) =>
  view(page)
    .locator("video")
    .evaluate((element: HTMLVideoElement) => {
      const recording = window as RecordingWindow;
      const [shown, samples]: [number[], Sample[]] = [(recording.shownFrames = []), (recording.samples = [])];
      const playheads: number[] = (recording.playheads = []);
      const slider = document.querySelector('[role="slider"][aria-label="Time"]')!;
      new MutationObserver(() => playheads.push(Number(slider.getAttribute("aria-valuenow")))).observe(slider, { attributeFilter: ["aria-valuenow"] });
      const each = (_now: number, frame: { mediaTime: number }) => {
        shown.push(frame.mediaTime);
        element.requestVideoFrameCallback(each);
      };
      element.requestVideoFrameCallback(each);
      let frame: number | undefined;
      const sampling = setInterval(() => {
        samples.push({ time: element.currentTime, frame, rate: element.playbackRate, level: recording.soundLevel?.() ?? null, filter: document.querySelector(".frame canvas")?.getAttribute("data-filter") ?? "none" });
        frame = shown.at(-1);
      }, 50);
      element.addEventListener("pause", () => clearInterval(sampling), { once: true });
    });

const playback = (page: Page) =>
  view(page)
    .locator("video")
    .evaluate(() => ({ shownFrames: (window as RecordingWindow).shownFrames!, playheads: (window as RecordingWindow).playheads!, samples: (window as RecordingWindow).samples! }));

const between = (samples: Sample[], from: number, to: number) => samples.filter(({ time }) => time > from && time < to);

const sizeOf = (path: string) =>
  execFileSync(ffprobe, ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", path], { encoding: "utf8" }).trim();

/**
 * The frame as the pane shows it, shrunk to 24×32 cells of their average colour, so that two pictures compare coarsely.
 * Chrome can lose a click that comes right after a screenshot, before the pane has painted again.
 */
async function frameCells(page: Page) {
  const shot = await view(page).locator(".frame").screenshot();
  await mirador.untilFramePainted(page, appFrame(page));
  return execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vf", "scale=24:32:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { input: shot });
}

function correlation(a: number[], b: number[]) {
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const [meanA, meanB] = [mean(a), mean(b)];
  const spread = (values: number[], average: number) => Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0));
  return a.reduce((sum, value, index) => sum + (value - meanA) * (b[index]! - meanB), 0) / (spread(a, meanA) * spread(b, meanB));
}

/** How wide the filmstrip's first frame was grabbed, at the thumbnails' height of 72 px: it has the shown file's shape. */
const thumbnailWidth = (page: Page) => view(page).locator(".filmstrip img").first().evaluate((img: HTMLImageElement) => img.naturalWidth);

/** The moment the filmstrip's last frame shows: the middle of the last of its 20 parts of the shown file. */
const lastThumbnailAt = async (page: Page) => Number(await view(page).locator(".filmstrip img").last().getAttribute("data-at"));

const channel = (cells: Buffer, which: number) => [...cells].filter((_, index) => index % 3 === which);

/** How alike two pictures' layouts are, as the least correlation of their red, green and blue. */
/**
 * The mean difference of two pictures' cells, channel by channel, out of 255. The render is encoded again, so a preview
 * as the render made it still differs by a few: under 10, where Chrome's CSS brightness() on a video differed by 28.
 */
const difference = (a: Buffer, b: Buffer) => a.reduce((sum, value, index) => sum + Math.abs(value - b[index]!), 0) / a.length;

const likeness = (a: Buffer, b: Buffer) => Math.min(...[0, 1, 2].map((which) => correlation(channel(a, which), channel(b, which))));

test("mark 0:39 with a box and send 'too dark here'; the agent trims, cuts, slows, mutes and brightens it, the pane previews that, and the render can be compared", async ({ page }) => {
  await page.addInitScript(tapTheSound);
  const conversation = await startWithTheAgent(page);

  await test.step("the agent opens the video in the app, which reads its size, length and frame rate", async () => {
    expect(await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "clip.media.json" })).toContain("No video or photo yet.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "source", file: "clip.webm" } })).toContain("Opened clip.webm.");
    await expect(view(page).locator("header")).toContainText("clip.webm");
    await expect(view(page).locator(".facts")).toHaveText("320×240 · 10 fps · 0:45.00");
    expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("Video: clip.webm, 320×240, 10 fps, 0:45.00, with sound.");
    await expect(view(page).locator(".timeline .label")).toHaveText(["Video", "Marks"]);
    await expect(view(page).locator(".timeline .tick-label")).not.toHaveCount(0);
    await expect(view(page).locator(".filmstrip img")).toHaveCount(20, { timeout: 20_000 });
    expect(await thumbnailWidth(page)).toBe(96);
    expect(await lastThumbnailAt(page)).toBeCloseTo((19.5 / 20) * 45, 0);
  });

  await test.step("the user marks 0:39 with a box and sends what's wrong there, without a picture", async () => {
    await view(page).locator("video").evaluate((element: HTMLVideoElement) => void (element.currentTime = 39.05));
    await expect(view(page).getByLabel("Current time")).toHaveText("0:39.05 / 0:45.00");
    await drawBox(page, [0.25, 0.25], [0.75, 0.75]);
    await expect(view(page).locator(".composer .when")).toHaveText("at 0:39.05");
    await expect(view(page).getByLabel("Current time")).toHaveAttribute("title", "Frame 390");
    await expect(view(page).getByRole("button", { name: "Clear the box" })).toHaveText("▢ 160×120 ×");
    await view(page).getByLabel("What's wrong here").fill("too dark here");
    await view(page).getByRole("button", { name: "Send to the agent" }).click();
    await expect(view(page).locator(".composer [role=status]")).toHaveText("Sent to the agent as m1.");
    await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
    await expect.poll(prompts).toContain(
      "About clip.media.json, open in Media (app_state reads it, apply changes it):\n\nIn clip.webm at 0:39.05 (frame 390), in the box x 80, y 60, 160×120 px of the 320×240 frame: too dark here\n\n(Mark m1, made on the frame at 0:39.05 as shot. To see it, take that frame from clip.webm, as with ffmpeg.)",
    );
    await expect(page.locator(".timeline:visible .message.user").last().locator(".message-images img")).toHaveCount(0);
    expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("- m1 at 0:39.05, box x 80, y 60, 160×120 px: too dark here");
    await expect(view(page).locator(".box")).toHaveCount(1);
  });

  await test.step("the agent trims, cuts, slows, mutes and brightens it, and the pane previews all of it at once", async () => {
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "trim", start: 30, end: 42 } })).toContain("Trimmed to 0:30.00–0:42.00.");
    await expect(view(page).locator(".timeline .removed.trim")).toHaveCount(2);
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "cut", start: 33, end: 35 } })).toContain("Cut 0:33.00–0:35.00 out.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "exposure", ev: 1 } })).toContain("Set the exposure to +1.00 EV.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "mark-done", mark: "m1" } })).toContain("Marked m1 done.");
    await expect(view(page).locator(".chip")).toHaveText(["Exposure +1.00 EV×"]);
    await expect(view(page).locator(".timeline .removed")).toHaveCount(3);
    await expect(view(page).locator(".timeline .removed.cut")).toHaveAttribute("title", "Cut: 0:33.00–0:35.00");
    await expect(view(page).locator(".timeline .mark.done .pin")).toHaveText("1");
    expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("The result is 0:10.00 long, in 2 pieces.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "speed", rate: 0.5, start: 35, end: 36 } })).toContain("Set the speed to 0.5× from 0:35.00 to 0:36.00.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "volume", level: 0, start: 38, end: 42 } })).toContain("Set the volume to 0% (muted) from 0:38.00 to 0:42.00.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "exposure", ev: 2, start: 40, end: 42 } })).toContain("Set the exposure to +2.00 EV from 0:40.00 to 0:42.00.");
    await expect(view(page).locator(".chip")).toHaveText(["Exposure +1.00 EV×"]);
    expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("The result is 0:11.00 long, in 2 pieces.");
    await expect(view(page).locator(".frame canvas")).toHaveAttribute("data-filter", "brightness(2)");
    await expect(view(page).locator(".timeline .label")).toHaveText(["Video", "Exposure", "Speed", "Volume", "Marks"]);
    await expect(view(page).locator(".timeline .bar")).toHaveText(["+2.00 EV", "0.5×", "0% (muted)"]);
    await expect(view(page).getByLabel("m1 done")).toBeChecked();

    await view(page).locator("video").evaluate((element: HTMLVideoElement) => void (element.currentTime = 32.5));
    await expect(view(page).getByLabel("Current time")).toHaveText("0:32.50 / 0:45.00");
    await recordPlayback(page);
    await view(page).getByRole("button", { name: "Play" }).click();
    await expect(view(page).getByLabel("Current time")).toHaveText("0:42.00 / 0:45.00", { timeout: 20_000 });
    await expect(view(page).getByRole("button", { name: "Play" })).toBeVisible();
    const { shownFrames, playheads, samples } = await playback(page);
    const framesOfTheCut = shownFrames.filter((time) => time > 32.95 && time < 34.95);
    expect(framesOfTheCut.length, `only the frame that tells playback is in the cut: ${framesOfTheCut}`).toBeLessThanOrEqual(1);
    expect(playheads.filter((time) => time >= 33 && time < 35)).toEqual([]);
    expect(playheads.some((time) => time > 36)).toBe(true);
    expect(shownFrames.some((time) => time > 32.5 && time < 33)).toBe(true);
    expect(shownFrames.some((time) => time >= 35 && time < 36)).toBe(true);
    const slowed = between(samples, 35.1, 35.9);
    expect(slowed.length).toBeGreaterThan(5);
    expect(new Set(slowed.map(({ rate }) => rate))).toEqual(new Set([0.5]));
    expect(new Set(between(samples, 36.2, 41.8).map(({ rate }) => rate))).toEqual(new Set([1]));
    const [loud, muted] = [between(samples, 36.2, 37.8), between(samples, 38.3, 41.8)];
    expect([loud.length, muted.length].every((count) => count > 5)).toBe(true);
    expect(Math.min(...loud.map(({ level }) => level!))).toBeGreaterThan(0.01);
    expect(Math.max(...muted.map(({ level }) => level!))).toBeLessThan(0.002);
    expect(new Set(between(samples, 36.2, 39.8).map(({ filter }) => filter))).toEqual(new Set(["brightness(2)"]));
    const brightened = samples.filter(({ frame, time }) => frame !== undefined && frame >= 40 && time < 41.8);
    expect(brightened.length).toBeGreaterThan(5);
    expect(new Set(brightened.map(({ filter }) => filter))).toEqual(new Set(["brightness(4)"]));
  });

  await test.step("a seek after the play shows its frame where the browser decodes it, without playing again", async () => {
    const video = view(page).locator("video");
    await video.evaluate((element: HTMLVideoElement) => {
      const counted = window as unknown as { playsSinceSeek: number };
      counted.playsSinceSeek = 0;
      element.addEventListener("play", () => (counted.playsSinceSeek += 1));
    });
    const track = (await view(page).getByRole("slider", { name: "Time" }).boundingBox())!;
    await page.mouse.click(track.x + track.width * (31 / 45), track.y + track.height / 2);
    await expect(view(page).getByLabel("Current time")).toHaveText(/^0:3[01]\.\d\d \/ 0:45\.00$/);
    await page.waitForTimeout(600);
    expect(await video.evaluate(() => (window as unknown as { playsSinceSeek: number }).playsSinceSeek)).toBe(0);
    await expect(view(page).getByRole("button", { name: "Play" })).toBeVisible();
  });

  await test.step("the agent crops, turns and straightens the frame, and the user draws a box on the frame as the pane shows it", async () => {
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "crop", x: 80, y: 60, width: 160, height: 120 } })).toContain("Cropped to x 80, y 60, 160×120 px.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "turn", degrees: 90 } })).toContain("Turned 90° clockwise.");
    await expect.poll(async () => view(page).locator(".frame").boundingBox().then((frame) => +(frame!.width / frame!.height).toFixed(2))).toBe(0.75);
    await drawBox(page, [0, 0], [1, 0.5]);
    await expect(view(page).getByRole("button", { name: "Clear the box" })).toHaveText("▢ 80×120 ×");
    await view(page).getByRole("button", { name: "Clear the box" }).click();
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "straighten", degrees: 5 } })).toContain("Straightened 5.0° clockwise.");
    await expect(view(page).locator(".chip")).toHaveText(["Exposure +1.00 EV×", "Crop 160×120×", "Straighten 5.0°×", "Turn 90°×"]);
    expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("The result is 0:11.00 long, in 2 pieces. Its frame is 120×160.");
    await view(page).getByRole("button", { name: "Source" }).click();
    await expect.poll(async () => view(page).locator(".frame").boundingBox().then((frame) => +(frame!.width / frame!.height).toFixed(2))).toBe(1.33);
    await view(page).getByRole("button", { name: "Preview" }).click();
  });

  await test.step("the agent renders, and the user compares the rendered file with the source", async () => {
    expect(await mirador.callCanvasTool(host, conversation, "app_run", { task: "render" })).toMatch(
      /^Rendered clip\.edited\.webm \(edits: trim 0:30\.00–0:42\.00; cut 0:33\.00–0:35\.00; exposure \+1\.00 EV, \+2\.00 EV from 0:40\.00 to 0:42\.00; speed 0\.5× from 0:35\.00 to 0:36\.00; volume 0% \(muted\) from 0:38\.00 to 0:42\.00; crop x 80, y 60, 160×120 px; straightened 5\.0° clockwise; turned 90° clockwise\) in \d+ s; the user can compare it with clip\.webm in the app\.$/,
    );
    const rendered = join(host.projectDir, "clip.edited.webm");
    expect(existsSync(rendered)).toBe(true);
    expect(durationOf(rendered)).toBeCloseTo(11, 0);
    expect(sizeOf(rendered)).toBe("120x160");
    await view(page).locator("video").evaluate((element: HTMLVideoElement) => void (element.currentTime = 36));
    await view(page).getByRole("button", { name: "Rendered" }).click();
    await expect(view(page).getByLabel("Current time")).toHaveText(/^0:05\.00 \/ 0:11\.\d\d$/);
    await expect(view(page).locator(".frame canvas")).toHaveCount(0);
    expect(await view(page).locator("video").evaluate((element: HTMLVideoElement) => element.playbackRate)).toBe(1);
    await expect(view(page).locator(".timeline .label")).toHaveText(["Video"]);
    await expect(view(page).locator(".filmstrip img")).toHaveCount(20, { timeout: 20_000 });
    expect(await thumbnailWidth(page)).toBe(54);
    expect(await lastThumbnailAt(page)).toBeCloseTo((19.5 / 20) * durationOf(rendered), 0);
    await view(page).getByRole("button", { name: "Source" }).click();
    await expect(view(page).getByLabel("Current time")).toHaveText("0:36.00 / 0:45.00");
    await expect(view(page).locator(".chips-note")).toHaveText("As shot · Preview shows the edits");
    await expect(view(page).locator(".chip")).toHaveCount(0);
  });

  await test.step("the preview shows the frame as the render made it", async () => {
    await view(page).getByRole("button", { name: "Preview" }).click();
    await view(page).locator("video").evaluate((element: HTMLVideoElement) => void (element.currentTime = 37.05));
    await expect(view(page).getByLabel("Current time")).toHaveText("0:37.05 / 0:45.00");
    await untilTheVideoShowsItsTime(page);
    const previewed = await frameCells(page);
    await view(page).getByRole("button", { name: "Rendered" }).click();
    await expect(view(page).getByRole("button", { name: "Rendered" })).toHaveAttribute("aria-pressed", "true");
    await expect(view(page).getByLabel("Current time")).toHaveText(/^0:06\.05 \/ 0:11\.\d\d$/);
    await expect.poll(async () => likeness(previewed, await frameCells(page)), { timeout: 10_000 }).toBeGreaterThan(0.9);
    expect(difference(previewed, await frameCells(page))).toBeLessThan(15);
  });
});

test("mark a box on a photo and send 'sky too bright'; the agent brightens, crops and turns it, and the render can be compared", async ({ page }) => {
  const conversation = await startWithTheAgent(page);

  await test.step("the agent opens the photo, which shows without time", async () => {
    expect(await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "photo.media.json" })).toContain("No video or photo yet.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "source", file: "photo.jpg" } })).toContain("Opened photo.jpg.");
    await expect(page.locator(".canvas-panel:visible .app-toggle", { hasText: "Media" })).toHaveAttribute("aria-pressed", "true");
    await expect(view(page).locator(".facts")).toHaveText("320×240");
    expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("Photo: photo.jpg, 320×240.");
    await expect(view(page).locator(".frame img")).toBeVisible();
    await expect(view(page).getByLabel("Current time")).toHaveCount(0);
    await expect(view(page).getByRole("button", { name: "Start a range here" })).toHaveCount(0);
    await mirador.untilFramePainted(page, appFrame(page));
  });

  await test.step("the user draws a box on the photo and sends what's wrong there, without a picture", async () => {
    await drawBox(page, [0.25, 0.25], [0.75, 0.75]);
    await expect(view(page).getByRole("button", { name: "Clear the box" })).toHaveText("▢ 160×120 ×");
    const note = view(page).getByLabel("What's wrong here");
    await expect(note).toHaveAttribute("rows", "2");
    await note.fill("sky too bright");
    await note.press("Shift+Enter");
    await note.pressSequentially("on the left");
    await note.press("Shift+Enter");
    await note.pressSequentially("keep the clouds");
    await expect(note).toHaveValue("sky too bright\non the left\nkeep the clouds");
    await expect(note).toHaveAttribute("rows", "3");
    await note.press("Enter");
    await expect(view(page).locator(".composer [role=status]")).toHaveText("Sent to the agent as m1.");
    await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
    await expect.poll(prompts).toContain(
      "About photo.media.json, open in Media (app_state reads it, apply changes it):\n\nIn photo.jpg, in the box x 80, y 60, 160×120 px of the 320×240 photo: sky too bright\non the left\nkeep the clouds\n\n(Mark m1, made on the photo as shot. To see it, open photo.jpg.)",
    );
    await expect(page.locator(".timeline:visible .message.user").last().locator(".message-images img")).toHaveCount(0);
    expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("- m1 box x 80, y 60, 160×120 px: sky too bright\non the left\nkeep the clouds");
    await expect(note).toHaveValue("");
    expect(await view(page).locator(".marks .note").evaluate((element: HTMLElement) => element.innerText)).toBe("sky too bright\non the left\nkeep the clouds");
    await expect(view(page).locator(".box")).toHaveCount(1);
  });

  await test.step("the agent can't trim a photo, but brightens, crops it to the pixel and turns it, and the pane previews that", async () => {
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "trim", start: 0, end: 1 } })).toContain("photo.jpg is a photo: trim works on a video's time.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "exposure", ev: 1 } })).toContain("Set the exposure to +1.00 EV.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "crop", x: 80, y: 60, width: 161, height: 121 } })).toContain("Cropped to x 80, y 60, 161×121 px.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "turn", degrees: 90 } })).toContain("Turned 90° clockwise.");
    await expect(view(page).locator(".chip")).toHaveText(["Exposure +1.00 EV×", "Crop 161×121×", "Turn 90°×"]);
    expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("Its frame is 121×161.");
    await expect(view(page).locator(".frame img")).toHaveCSS("filter", "brightness(2)");
    await expect.poll(async () => view(page).locator(".frame").boundingBox().then((frame) => +(frame!.width / frame!.height).toFixed(3))).toBe(+(121 / 161).toFixed(3));
  });

  await test.step("the agent renders the photo as a JPEG, and the preview shows it as the render made it", async () => {
    expect(await mirador.callCanvasTool(host, conversation, "app_run", { task: "render" })).toMatch(
      /^Rendered photo\.edited\.jpg \(edits: exposure \+1\.00 EV; crop x 80, y 60, 161×121 px; turned 90° clockwise\) in \d+ s; the user can compare it with photo\.jpg in the app\.$/,
    );
    expect(sizeOf(join(host.projectDir, "photo.edited.jpg"))).toBe("121x161");
    await expect(view(page).locator(".task-result")).toHaveText("Rendered photo.edited.jpg.Compare it");
    const previewed = await frameCells(page);
    await view(page).getByRole("button", { name: "Compare it" }).click();
    await expect(view(page).getByRole("button", { name: "Rendered" })).toHaveAttribute("aria-pressed", "true");
    await expect(view(page).locator(".frame img")).toHaveCSS("filter", "none");
    await expect.poll(async () => likeness(previewed, await frameCells(page)), { timeout: 10_000 }).toBeGreaterThan(0.9);
    await view(page).getByRole("button", { name: "Source" }).click();
    await expect(view(page).locator(".chips-note")).toHaveText("As shot · Preview shows the edits");
    await expect.poll(async () => view(page).locator(".frame").boundingBox().then((frame) => +(frame!.width / frame!.height).toFixed(2))).toBe(1.33);
  });

  await test.step("the user takes the turn off with its chip and ticks the mark off, and the agent reads both", async () => {
    await view(page).getByRole("button", { name: "Preview" }).click();
    await view(page).getByRole("button", { name: "Take off the turn" }).click();
    await expect(view(page).locator(".chip")).toHaveText(["Exposure +1.00 EV×", "Crop 161×121×"]);
    await expect.poll(async () => view(page).locator(".frame").boundingBox().then((frame) => +(frame!.width / frame!.height).toFixed(3))).toBe(+(161 / 121).toFixed(3));
    await expect(view(page).getByRole("button", { name: "Rendered (older)" })).toBeVisible();
    await view(page).getByLabel("m1 done").click();
    await expect(view(page).getByLabel("m1 done")).toBeChecked();
    await expect(view(page).locator(".marks li.done")).toHaveCount(1);
    const state = await mirador.callCanvasTool(host, conversation, "app_state", {});
    expect(state).toContain("Its frame is 161×121.");
    expect(state).toContain("- m1 box x 80, y 60, 160×120 px: sky too bright\non the left\nkeep the clouds (done)");
    expect(state).toContain("user: Turned back to as shot.");
  });

  await test.step("the pane is in Mirador's theme, and changes with it", async () => {
    const colours = () => view(page).locator("html").evaluate((element) => [getComputedStyle(element).backgroundColor, getComputedStyle(element).color]);
    await expect.poll(colours).toEqual(["rgb(255, 255, 255)", "rgb(26, 27, 32)"]);
    await mirador.chooseInSettings(page, "Theme", "Dark");
    await expect.poll(colours).toEqual(["rgb(18, 19, 23)", "rgb(228, 229, 233)"]);
  });
});

test("an iPhone's HEIC photo opens upright, though no browser shows HEIC, and renders as a JPEG", async ({ page }) => {
  const conversation = await startWithTheAgent(page);
  expect(await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "heic.media.json" })).toContain("No video or photo yet.");
  expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "source", file: "IMG_2.HEIC" } })).toContain("Opened IMG_2.HEIC.");
  await expect(view(page).locator(".facts")).toHaveText("25×33");
  await expect.poll(() => view(page).locator(".frame img").evaluate((image: HTMLImageElement) => `${image.naturalWidth}×${image.naturalHeight}`)).toBe("25×33");
  expect(await mirador.callCanvasTool(host, conversation, "app_run", { task: "render" })).toMatch(/^Rendered IMG_2\.edited\.jpg \(edits: none\) in \d+ s; the user can compare it with IMG_2\.HEIC in the app\.$/);
  expect(sizeOf(join(host.projectDir, "IMG_2.edited.jpg"))).toBe("25x33");
  expect(exifFacts(exifOf(readFileSync(join(host.projectDir, "IMG_2.edited.jpg")))!)).toMatchObject({ orientation: 1, size: null });
  await view(page).getByRole("button", { name: "Compare it" }).click();
  await expect.poll(() => view(page).locator(".frame img").evaluate((image: HTMLImageElement) => `${image.naturalWidth}×${image.naturalHeight}`)).toBe("25×33");
});

test("app_open on the video itself starts its document beside it, which shows the video at once", async ({ page }) => {
  const conversation = await startWithTheAgent(page);
  const opened = await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "clip.webm" });
  expect(opened).toContain("Media is open on clip.media.json, the document for clip.webm; the user sees it in the canvas.");
  expect(opened).toContain("Video: clip.webm");
  await expect(view(page).locator(".facts")).toHaveText("320×240 · 10 fps · 0:45.00");
  expect(JSON.parse(readFileSync(join(host.projectDir, "clip.media.json"), "utf8")).source.file).toBe("clip.webm");
  expect(await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "notes.txt" })).toContain("notes.txt isn't a video or photo");
});

test("a photo opened right after a video in the same conversation shows without the video's timeline, and nothing throws", async ({ page }) => {
  const conversation = await startWithTheAgent(page);
  copyFileSync(join(host.projectDir, "clip.webm"), join(host.projectDir, "before-photo.webm"));
  await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "before-photo.webm" });
  await expect(view(page).locator(".facts")).toHaveText("320×240 · 10 fps · 0:45.00");
  await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "after-video.media.json" });
  await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "source", file: "photo.jpg" } });
  await expect(view(page).locator(".facts")).toContainText("320×240");
  await expect(view(page).locator(".filmstrip")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await page.locator(".frame-errors:visible").allTextContents()).toEqual([]);
});

const divider = (page: Page) => view(page).getByRole("separator", { name: "Resize the picture" });
const pictureBox = async (page: Page) => (await view(page).locator(".frame").boundingBox())!;
const paneOf = (page: Page) => view(page).locator("html").evaluate((html) => ({ height: innerHeight, content: html.scrollHeight }));

const expectPictureHeight = (page: Page, expected: number) =>
  expect.poll(async () => Math.abs((await pictureBox(page)).height - expected), { message: `how far the picture is from ${expected} px tall` }).toBeLessThanOrEqual(2);

/** Opens the app on a photo or video and waits until it is drawn in its own shape. */
async function openPicture(page: Page, conversation: string, file: string, [width, height]: [number, number]) {
  await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file });
  await expect(view(page).locator(".facts")).toContainText(`${width}×${height}`);
  await expect(view(page).locator(".composer")).toBeVisible();
  await expect.poll(() => pictureBox(page).then((frame) => +(frame.width / frame.height).toFixed(2))).toBe(+(width / height).toFixed(2));
  await mirador.untilFramePainted(page, appFrame(page));
}

/** Drags the divider down, or up for a negative distance, and holds still for a few more moves before letting go. */
async function dragDivider(page: Page, by: number) {
  const { x, y, width, height } = (await divider(page).boundingBox())!;
  const [middle, start] = [x + width / 2, y + height / 2];
  await page.mouse.move(middle, start);
  await page.mouse.down();
  await page.mouse.move(middle, start + by / 2);
  for (const sideways of [0, 5, 10, 15]) await page.mouse.move(middle + sideways, start + by);
  await page.mouse.up();
}

/** A photo taller than wide, which the pane's height holds back. */
const tallPhoto = (name: string) => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=800x1000", "-frames:v", "1", "-q:v", "2", join(host.projectDir, name)]);

test("the picture starts as big as fits; the divider under it resizes it, the size is kept, and a double-click resets it", async ({ page }) => {
  tallPhoto("tall.jpg");
  const conversation = await startWithTheAgent(page);
  await openPicture(page, conversation, "tall.jpg", [800, 1000]);
  const { height: paneHeight } = await paneOf(page);
  const expectToFillThePane = async () => {
    await expect.poll(() => paneOf(page)).toEqual({ height: paneHeight, content: paneHeight });
    expect((await pictureBox(page)).height).toBeGreaterThan(paneHeight * 0.7);
  };
  await expectToFillThePane();

  await test.step("the source and the render show at the preview's size", async () => {
    await mirador.callCanvasTool(host, conversation, "app_run", { task: "render" });
    await expect(view(page).locator(".task-result")).toContainText("Rendered tall.edited.jpg.");
    await expectToFillThePane();
    const { height: previewed } = await pictureBox(page);
    await view(page).getByRole("button", { name: "Rendered" }).click();
    await expect(view(page).locator(".composer")).toHaveCount(0);
    await expectPictureHeight(page, previewed);
    await view(page).getByRole("button", { name: "Source" }).click();
    await expect(view(page).locator(".composer")).toBeVisible();
    await expectPictureHeight(page, previewed);
    await view(page).getByRole("button", { name: "Preview" }).click();
    await expectPictureHeight(page, previewed);
  });

  await test.step("dragging the divider and its arrow keys resize the picture, and a box still lands where it is drawn", async () => {
    const { height: before } = await pictureBox(page);
    await dragDivider(page, -200);
    await expectPictureHeight(page, before - 200);
    await drawBox(page, [0.25, 0.25], [0.75, 0.75]);
    await expect(view(page).getByRole("button", { name: "Clear the box" })).toHaveText(/^▢ (399|400|401)×(499|500|501) ×$/);
    await dragDivider(page, 80);
    await expectPictureHeight(page, before - 120);
    await divider(page).press("ArrowUp");
    await expectPictureHeight(page, before - 120 - paneHeight * 0.03);
    await divider(page).press("ArrowDown");
    await expectPictureHeight(page, before - 120);
    await dragDivider(page, -600);
    await expectPictureHeight(page, 120);
    await dragDivider(page, 180);
    await expectPictureHeight(page, 300);
  });

  await test.step("the size is kept for the next photo and after a reload, and videos have a size of their own", async () => {
    tallPhoto("tall-too.jpg");
    await openPicture(page, conversation, "tall-too.jpg", [800, 1000]);
    await expectPictureHeight(page, 300);
    await page.reload();
    await page.locator(".canvas-panel:visible .app-toggle", { hasText: "Media" }).click();
    await expect(view(page).locator(".facts")).toContainText("800×1000");
    await expectPictureHeight(page, 300);
    copyFileSync(join(host.projectDir, "clip.webm"), join(host.projectDir, "sized.webm"));
    await openPicture(page, conversation, "sized.webm", [320, 240]);
    const { height: video } = await pictureBox(page);
    expect(video).toBeGreaterThan(400);
    await dragDivider(page, -100);
    await expectPictureHeight(page, video - 100);
    await openPicture(page, conversation, "tall.jpg", [800, 1000]);
    await expectPictureHeight(page, 300);
    await openPicture(page, conversation, "sized.webm", [320, 240]);
    await expectPictureHeight(page, video - 100);
    await openPicture(page, conversation, "tall.jpg", [800, 1000]);
  });

  await test.step("a double-click goes back to as big as fits, though the hand trembles", async () => {
    const { x, y, width, height } = (await divider(page).boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down({ clickCount: 1 });
    await page.mouse.move(x + width / 2, y + height / 2 + 3);
    await page.mouse.up({ clickCount: 1 });
    await expectPictureHeight(page, 300);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expectToFillThePane();
  });
  expect(await page.locator(".frame-errors:visible").allTextContents()).toEqual([]);
});

test("a picture bigger than the pane shrinks by as much as the divider is dragged, from the end of the scrolled pane", async ({ page }) => {
  tallPhoto("scrolled.jpg");
  const conversation = await startWithTheAgent(page);
  await openPicture(page, conversation, "scrolled.jpg", [800, 1000]);
  await divider(page).dblclick();
  await expect.poll(() => paneOf(page).then(({ height, content }) => content - height)).toBe(0);
  const { height: fitted } = await pictureBox(page);
  await dragDivider(page, 90);
  await expectPictureHeight(page, fitted + 90);
  await view(page).locator("html").evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => view(page).locator("html").evaluate(() => scrollY)).toBeGreaterThan(80);
  await dragDivider(page, -40);
  await expectPictureHeight(page, fitted + 50);
});

test("a video as wide as the pane, dragged bigger, grows once the pane is wider", async ({ page }) => {
  copyFileSync(join(host.projectDir, "clip.webm"), join(host.projectDir, "wide.webm"));
  const conversation = await startWithTheAgent(page);
  await openPicture(page, conversation, "wide.webm", [320, 240]);
  await divider(page).dblclick();
  const { width: paneWidth } = (await divider(page).boundingBox())!;
  await expect.poll(async () => (await pictureBox(page)).width).toBeCloseTo(paneWidth, 0);
  const { height: asWideAsThePane } = await pictureBox(page);
  await dragDivider(page, 120);
  await expectPictureHeight(page, asWideAsThePane);
  await page.setViewportSize({ width: 2100, height: 1000 });
  await expect.poll(async () => (await pictureBox(page)).height).toBeGreaterThan(asWideAsThePane + 60);
});

test("a video written again, as by a new render of it, plays anew in the view once the agent reads it again", async ({ page }) => {
  const conversation = await startWithTheAgent(page);
  const shortClip = (seconds: number) => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=160x120:r=10:d=${seconds}`, join(host.projectDir, "take.webm")]);
  shortClip(2);
  await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "take.webm" });
  await expect(view(page).locator(".facts")).toHaveText("160×120 · 10 fps · 0:02.00");
  const playedLength = () => view(page).locator("video").first().evaluate((video: HTMLVideoElement) => Math.round(video.duration));
  await expect.poll(playedLength).toBe(2);

  shortClip(3);
  expect(await mirador.callCanvasTool(host, conversation, "app_run", { task: "probe" })).toBe("take.webm is 160×120, 0:03.00 long.");
  await expect(view(page).locator(".facts")).toHaveText("160×120 · 10 fps · 0:03.00");
  await expect.poll(playedLength).toBe(3);
});

/** A second of a tone, as a take of a voice would be. */
const testTone = (path: string, frequency: number) => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=f=${frequency}:d=1`, path]);

test("the agent lists takes and a clip to choose from; they play in place, one at a time; one per group is chosen, and the one picked is what the note to the agent is about", async ({ page }) => {
  mkdirSync(join(host.projectDir, "takes"), { recursive: true });
  testTone(join(host.projectDir, "takes", "low.wav"), 220);
  testTone(join(host.projectDir, "takes", "high.mp3"), 880);
  const conversation = await startWithTheAgent(page);
  expect(await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "takes.media.json" })).toContain("Or list files for the user to play and choose from");
  const items = [{ file: "takes/low.wav", label: "Low", group: "Narrator" }, { file: "takes/high.mp3", group: "Narrator" }, { file: "clip.webm", label: "Clip", group: "Video" }];
  expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "items", items } })).toContain("Listed 3 files in 2 groups to choose from.");
  expect(await mirador.callCanvasTool(host, conversation, "app_state", {})).toContain("Narrator:\n- Low (takes/low.wav)\n- takes/high.mp3\nVideo:\n- Clip (clip.webm)");

  await expect(view(page).getByRole("heading")).toHaveText(["Narrator", "Video"]);
  await expect(view(page).locator(".item .pick strong")).toHaveText(["Low", "high.mp3", "Clip"]);
  const [low, high] = [view(page).locator("audio").nth(0), view(page).locator("audio").nth(1)];
  await expect.poll(() => low.evaluate((audio: HTMLAudioElement) => Math.round(audio.duration))).toBe(1);
  await expect.poll(() => view(page).locator("video").evaluate((video: HTMLVideoElement) => Math.round(video.duration))).toBe(45);
  await expect(view(page).getByText("Play or pick one to write about it")).toBeVisible();
  await expect(view(page).getByRole("button", { name: "Send my choices" })).toBeDisabled();
  await expect(view(page).getByRole("button", { name: "Send to the agent" })).toBeDisabled();
  await view(page).getByRole("button", { name: "Choose Clip for Video" }).click();
  await expect(view(page).getByRole("button", { name: "Send my choices" })).toBeEnabled();
  await view(page).getByLabel("A note with your choices").fill("keep it short");
  await view(page).getByLabel("A note with your choices").press("Enter");
  await expect.poll(prompts).toContain("My choices:\n- Video: Clip (clip.webm)\n\nkeep it short");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });

  await low.evaluate((audio: HTMLAudioElement) => audio.play());
  await expect(view(page).locator(".pick", { hasText: "Low" })).toHaveAttribute("aria-pressed", "true");
  await high.evaluate((audio: HTMLAudioElement) => audio.play());
  await expect.poll(() => low.evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(true);
  await expect(view(page).locator(".pick", { hasText: "high.mp3" })).toHaveAttribute("aria-pressed", "true");

  await view(page).getByRole("button", { name: "Choose high.mp3 for Narrator" }).click();
  await expect(view(page).getByRole("button", { name: "Choose high.mp3 for Narrator" })).toHaveText("✓ Chosen");
  await view(page).getByRole("button", { name: "Choose Low for Narrator" }).click();
  await expect(view(page).getByRole("button", { name: "Choose Low for Narrator" })).toHaveAttribute("aria-pressed", "true");
  await expect(view(page).getByRole("button", { name: "Choose high.mp3 for Narrator" })).toHaveAttribute("aria-pressed", "false");
  await expect(view(page).locator(".item.chosen .pick strong")).toHaveText(["Low", "Clip"]);
  const state = await mirador.callCanvasTool(host, conversation, "app_state", {});
  expect(state).toContain("- Low (takes/low.wav) (chosen)\n- takes/high.mp3\n");
  expect(state).toMatch(/\d+\. user: Chose Low for Narrator\./);
  await view(page).getByRole("button", { name: "Send my choices" }).click();
  await expect(view(page).locator(".composer [role=status]")).toHaveText("Sent your choices to the agent.");
  await expect.poll(prompts).toContain("My choices:\n- Narrator: Low (takes/low.wav)\n- Video: Clip (clip.webm)");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });

  await view(page).locator(".pick", { hasText: "Low" }).click();
  await view(page).getByLabel("What about Low").fill("warmer than the others");
  await view(page).getByLabel("What about Low").press("Enter");
  await expect(view(page).locator(".composer [role=status]")).toHaveText("Sent to the agent, about Low.");
  await expect.poll(prompts).toContain("About Low (takes/low.wav): warmer than the others");
});

test("clicking a listed photo shows it larger, steps between photos with arrows or keys, chooses it there and closes", async ({ page }) => {
  const largePhoto = (path: string) => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=960x720", "-frames:v", "1", "-q:v", "2", path]);
  largePhoto(join(host.projectDir, "photo-a.jpg"));
  largePhoto(join(host.projectDir, "photo-b.jpg"));
  const conversation = await startWithTheAgent(page);
  expect(await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "gallery.media.json" })).toContain("No video or photo yet.");
  const items = [
    { file: "photo-a.jpg", label: "Option A", group: "First" },
    { file: "clip.webm", label: "Clip", group: "First" },
    { file: "photo-b.jpg", label: "Option B", group: "Second" },
  ];
  expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "items", items } })).toContain("Listed 3 files in 2 groups to choose from.");

  const thumb = view(page).getByRole("button", { name: "Show Option A larger" });
  await expect(thumb).toBeVisible();
  const thumbBox = (await thumb.boundingBox())!;
  await thumb.click();

  const dialog = view(page).getByRole("dialog", { name: "Option A" });
  await expect(dialog).toBeVisible();
  await expect(view(page).locator(".items-body")).toHaveAttribute("inert", "");
  await expect(dialog.locator(".lightbox-count")).toHaveText("1 / 2");
  const bigBox = (await dialog.locator("img").boundingBox())!;
  expect(bigBox.width).toBeGreaterThan(thumbBox.width);
  expect(bigBox.height).toBeGreaterThan(thumbBox.height);

  await dialog.getByRole("button", { name: "Next photo" }).click();
  await expect(view(page).getByRole("dialog", { name: "Option B" })).toBeVisible();
  await expect(view(page).locator(".lightbox-count")).toHaveText("2 / 2");
  await view(page).getByRole("dialog", { name: "Option B" }).getByRole("button", { name: "Choose Option B for Second" }).click();
  await expect(view(page).getByRole("dialog", { name: "Option B" }).getByRole("button", { name: "Choose Option B for Second" })).toHaveText("✓ Chosen");

  await page.keyboard.press("ArrowLeft");
  await expect(view(page).getByRole("dialog", { name: "Option A" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view(page).getByRole("dialog")).toHaveCount(0);
  await expect(thumb).toBeFocused();
  await expect(view(page).locator(".item.chosen .pick strong")).toHaveText(["Option B"]);

  await thumb.click();
  await expect(view(page).getByRole("dialog", { name: "Option A" })).toBeVisible();
  const stage = (await view(page).locator(".lightbox-stage").boundingBox())!;
  await page.mouse.click(stage.x + 8, stage.y + 8);
  await expect(view(page).getByRole("dialog")).toHaveCount(0);
});

test.describe("on a touchscreen, as on the phone", () => {
  test.use({ hasTouch: true });

  test("a finger scrubs the video, draws a box, and a tap sends and removes the mark", async ({ page }) => {
    const conversation = await startWithTheAgent(page);
    expect(await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "touch.media.json" })).toContain("No video or photo yet.");
    expect(await mirador.callCanvasTool(host, conversation, "apply", { op: { op: "source", file: "clip.webm" } })).toContain("Opened clip.webm.");
    await expect(view(page).locator(".facts")).toHaveText("320×240 · 10 fps · 0:45.00");

    await swipe(page, view(page).locator(".tracks"), [0.1, 0.5], [0.5, 0.5]);
    await expect(view(page).getByLabel("Current time")).toHaveText(/^0:22\.\d\d \/ 0:45\.00$/);

    await swipe(page, view(page).locator(".overlay"), [0.25, 0.25], [0.75, 0.75]);
    await expect(view(page).getByRole("button", { name: "Clear the box" })).toHaveText("▢ 160×120 ×");
    await view(page).getByLabel("What's wrong here").fill("shaky here");
    await view(page).getByRole("button", { name: "Send to the agent" }).tap();
    await expect(view(page).locator(".composer [role=status]")).toHaveText("Sent to the agent as m1.");
    await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });

    const remove = view(page).getByRole("button", { name: "Remove m1" });
    await expect(remove).toBeVisible();
    await remove.tap();
    await expect(view(page).getByRole("list", { name: "Marks" })).toHaveCount(0);
  });
});
