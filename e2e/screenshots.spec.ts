import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { programPath } from "../host/ffmpeg-build.ts";

/** The plugin page's screenshots in Mirador's Plugins gallery. Opt-in: MIRADOR_SCREENSHOTS=1 scripts/e2e.sh e2e/screenshots.spec.ts */
test.skip(process.env.MIRADOR_SCREENSHOTS !== "1", "set MIRADOR_SCREENSHOTS=1 to retake the plugin's screenshots");
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: "light" });

const ffmpeg = programPath("ffmpeg");
const screenshots = process.env.SCREENSHOTS_DIR ?? join(import.meta.dirname, "..", "screenshots");
const miradorDir = process.env.MIRADOR_DIR ?? join(import.meta.dirname, "..", "..", "visualized-claude-sessions");
const pluginDir = process.env.MEDIA_PLUGIN_DIR ?? join(import.meta.dirname, "..");
const profileName = "media";

type Helpers = typeof import("../../visualized-claude-sessions/e2e/helpers.ts");
type TestHostModule = typeof import("../../visualized-claude-sessions/e2e/test-host.ts");
let mirador: Helpers;
let host: InstanceType<TestHostModule["TestHost"]>;

const view = (page: Page) => page.frameLocator(".canvas-panel:visible .canvas-frame.app iframe");
const canvasPanel = (page: Page) => page.locator(".canvas-panel:visible");

/** A calm harbour at dusk: a sun sinking over the sea, its shimmering reflection and a boat drifting across, with a tone under it. */
function colourfulClip(path: string) {
  const horizon = 200;
  const sunX = "(430-5*T)";
  const sunY = "(115+3.5*T)";
  const glow = `exp(-hypot(X-${sunX},Y-${sunY})/(70+0.5*T))`;
  const disc = `if(lt(hypot(X-${sunX},Y-${sunY}),16),1,0)`;
  const reflection = `exp(-abs(X-${sunX}+6*sin(Y/3+T*1.5))/(22+(Y-${horizon})/3))*(0.55+0.45*sin(Y*1.3-T*2.2+X/40))*exp(-(Y-${horizon})/90)`;
  const boatX = "(90+15*T)";
  const bob = `(2*sin(T*1.3))`;
  const hull = `between(Y-${bob},${horizon + 4},${horizon + 16})*lt(abs(X-${boatX}),38-(Y-${horizon + 4})*1.2)`;
  const sail = `between(Y-${bob},${horizon - 58},${horizon + 3})*between(X-${boatX},-2,(Y-${horizon - 58})*0.45)`;
  const boat = `min(1,${hull}+${sail})`;
  const sky = (top: number, low: number, sun: number) => `(${top}+(${low}-${top})*pow(Y/${horizon},1.6)+${sun}*${glow})`;
  const sea = (far: number, near: number, sun: number) => `(${far}+(${near}-${far})*(Y-${horizon})/160+${sun}*${reflection})`;
  const channel = (skyTop: number, skyLow: number, glowGain: number, seaFar: number, seaNear: number, reflectGain: number, boatShade: number) => {
    const scene = `if(lt(Y,${horizon}),${sky(skyTop, skyLow, glowGain)}+${disc}*60,${sea(seaFar, seaNear, reflectGain)})`;
    return `min(255,${scene}*(1-${boat})+${boatShade}*${boat})`;
  };
  const picture = [
    "color=c=black:s=640x360:r=25,format=gbrp",
    `geq=r='${channel(95, 235, 120, 170, 60, 110, 28)}':g='${channel(120, 170, 80, 120, 70, 70, 30)}':b='${channel(170, 150, 20, 140, 100, 20, 38)}'`,
    "gblur=sigma=1.2",
  ].join(",");
  const sources = ["-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", "sine=f=330:r=48000"];
  execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...sources, "-t", "30", "-c:v", "libvpx", "-b:v", "1500k", "-c:a", "libopus", "-b:a", "48k", path]);
}

/** A landscape-like photo: a dusk sky with a low sun over rolling hills. */
function colourfulPhoto(path: string) {
  const ridge = "(560+45*sin(X/170)+28*sin(X/61))";
  const glow = "exp(-hypot(X-850,Y-470)/160)";
  const sky = (top: number, horizon: number) => `min(255,${top}+(${horizon}-${top})*pow(min(Y/${ridge},1),2)+180*${glow})`;
  const ground = (near: number, far: number) => `(${far}+(${near}-${far})*(Y-${ridge})/240)`;
  const channel = (skyTop: number, skyHorizon: number, near: number, far: number) => `if(gt(Y,${ridge}),${ground(near, far)},${sky(skyTop, skyHorizon)})`;
  const picture = ["color=c=black:s=1200x800,format=gbrp", `geq=r='${channel(35, 250, 20, 70)}':g='${channel(80, 150, 40, 60)}':b='${channel(160, 90, 25, 50)}'`, "gblur=sigma=1"].join(",");
  execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", picture, "-frames:v", "1", "-q:v", "2", path]);
}

test.beforeAll(async () => {
  const { TestHost, writeBunProgram } = (await import(join(miradorDir, "e2e", "test-host.ts"))) as TestHostModule;
  mirador = (await import(join(miradorDir, "e2e", "helpers.ts"))) as Helpers;
  host = new TestHost({ fakePrograms: true });
  writeBunProgram(host.fakeProgramsDir, "opencode", join(miradorDir, "e2e", "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts") });
  writeFileSync(join(host.root, "prompts"), "");
  mkdirSync(join(host.dataDir, "plugins"), { recursive: true });
  symlinkSync(pluginDir, join(host.dataDir, "plugins", "media"));
  await host.start();
  colourfulClip(join(host.projectDir, "harbour.webm"));
  colourfulPhoto(join(host.projectDir, "dusk.jpg"));
  mkdirSync(screenshots, { recursive: true });
});
test.afterAll(async () => {
  await host?.stop();
  await host?.cleanUp();
});

async function startWithTheAgent(page: Page) {
  await mirador.signIn(page, host);
  await mirador.addWorkspace(page, host.projectDir);
  const profiles = await mirador.createProfile(page, profileName, "", "", "opencode");
  await profiles.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });
  return startConversation(page);
}

async function startConversation(page: Page) {
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  const conversation = page.url().match(/#\/c\/(.+)$/)![1]!;
  await mirador.sendMessage(page, "Start");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  return conversation;
}

const apply = async (conversation: string, op: Record<string, unknown>) => mirador.callCanvasTool(host, conversation, "apply", { op });
const seek = (page: Page, seconds: number) => view(page).locator("video").evaluate((element: HTMLVideoElement, at: number) => void (element.currentTime = at), seconds);
const save = (page: Page, name: string) => canvasPanel(page).screenshot({ path: join(screenshots, `${name}.png`) });

test("screenshots of the app at work", async ({ page }) => {
  const conversation = await startWithTheAgent(page);

  await test.step("a video with notes on moments", async () => {
    await mirador.callCanvasTool(host, conversation, "app_open", { app: "media", file: "harbour.media.json" });
    await apply(conversation, { op: "source", file: "harbour.webm" });
    await apply(conversation, { op: "mark", at: 8.4, box: { x: 200, y: 90, width: 240, height: 150 }, note: "Too dark here, lift the shadows" });
    await apply(conversation, { op: "mark", at: 19, end: 22, note: "Cut this part, it drags" });
    await apply(conversation, { op: "mark", at: 26.5, note: "Fade the sound out" });
    await expect(view(page).locator(".filmstrip img")).toHaveCount(20, { timeout: 20_000 });
    await seek(page, 8.4);
    await expect(view(page).getByLabel("Current time")).toContainText("0:08.40");
    await page.waitForTimeout(800);
    await save(page, "notes-on-moments");
  });

  await test.step("the same video, trimmed and edited", async () => {
    await apply(conversation, { op: "mark-done", mark: "m1" });
    await apply(conversation, { op: "trim", start: 2, end: 28 });
    await apply(conversation, { op: "cut", start: 19, end: 22 });
    await apply(conversation, { op: "exposure", ev: 0.5, start: 8, end: 14 });
    await apply(conversation, { op: "speed", rate: 0.5, start: 14, end: 17 });
    await apply(conversation, { op: "volume", level: 0, start: 26, end: 28 });
    await seek(page, 15);
    await expect(view(page).locator(".timeline .removed")).not.toHaveCount(0);
    await page.waitForTimeout(800);
    await save(page, "trimmed-timeline");
  });

  await test.step("a photo with a crop and exposure", async () => {
    const photoConversation = await startConversation(page);
    await mirador.callCanvasTool(host, photoConversation, "app_open", { app: "media", file: "dusk.media.json" });
    await apply(photoConversation, { op: "source", file: "dusk.jpg" });
    await apply(photoConversation, { op: "mark", at: 0, box: { x: 600, y: 200, width: 500, height: 300 }, note: "Sky is a bit flat, warm it up" });
    await apply(photoConversation, { op: "exposure", ev: 0.3 });
    await apply(photoConversation, { op: "crop", x: 0, y: 50, width: 1200, height: 675 });
    await expect(view(page).locator(".frame img")).toBeVisible();
    await expect(view(page).locator(".chip")).toHaveCount(2);
    await page.waitForTimeout(800);
    await save(page, "photo-crop-exposure");
  });
});
