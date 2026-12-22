import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildView } from "../scripts/build-view.ts";
import { NO_EDITS } from "../shared/document.ts";
import { adjacentPhoto, choicesMessage, orderedPhotos } from "../view/ItemsGrid.tsx";
import { boxBetween, frameOnStage, sourcePoint } from "../view/geometry.ts";
import { fittedHeight, heightAtShare, MIN_PICTURE_HEIGHT, resizedHeight, storedShare } from "../view/picture-height.ts";
import { formatTick, rulerTicks } from "../view/scale.ts";
import { thumbnailTimes } from "../view/thumbnails.ts";

describe("the frame on the stage", () => {
  const source = { width: 1920, height: 1080 };

  test("is as large as fits, letterboxed in a tall stage and pillarboxed in a wide one", () => {
    expect(frameOnStage({ width: 800, height: 600 }, source, NO_EDITS, { even: true })).toMatchObject({ left: 0, top: 75, width: 800, height: 450 });
    expect(frameOnStage({ width: 1000, height: 450 }, source, NO_EDITS, { even: true })).toMatchObject({ left: 100, top: 0, width: 800, height: 450 });
  });

  test("is the crop's shape, turned, and puts the crop's corner where the turn takes it", () => {
    const frame = frameOnStage({ width: 1000, height: 1000 }, source, { ...NO_EDITS, crop: { x: 960, y: 0, width: 960, height: 540 }, turn: 90 }, { even: true });
    expect([frame.left, frame.top, frame.width, frame.height].map((pixels) => Math.round(pixels * 1e6) / 1e6 + 0)).toEqual([218.75, 0, 562.5, 1000]);
    const cropCorner = sourcePoint(frame, source, 562.5, 0);
    expect(cropCorner.x).toBeCloseTo(960, 6);
    expect(cropCorner.y).toBeCloseTo(0, 6);
  });
});

describe("the box drawn on the screen", () => {
  const source = { width: 1920, height: 1080 };
  const frame = frameOnStage({ width: 1000, height: 450 }, source, NO_EDITS, { even: true });

  test("is in the source's pixels, whichever way it was dragged, and stays on the picture", () => {
    const [a, b] = [sourcePoint(frame, source, 50, 225), sourcePoint(frame, source, 800 * 0.75, 450)];
    expect(boxBetween(b, a)).toEqual({ x: 120, y: 540, width: 1320, height: 540 });
    expect(sourcePoint(frame, source, -80, -30)).toEqual({ x: 0, y: 0 });
  });

  test("maps back to where it was drawn through the straightening and the turn", () => {
    const straightened = frameOnStage({ width: 900, height: 900 }, source, { ...NO_EDITS, crop: { x: 200, y: 100, width: 1200, height: 800 }, straighten: 7, turn: 270 }, { even: true });
    const point = sourcePoint(straightened, source, 300, 400);
    const back = [straightened.toScreen.a * point.x + straightened.toScreen.c * point.y + straightened.toScreen.e, straightened.toScreen.b * point.x + straightened.toScreen.d * point.y + straightened.toScreen.f];
    expect(back[0]).toBeCloseTo(300, 6);
    expect(back[1]).toBeCloseTo(400, 6);
  });
});

test("the view bundles into one self-contained file with its styles", async () => {
  const outdir = await mkdtemp(join(tmpdir(), "media-view-"));
  try {
    await buildView(outdir);
    expect(await readdir(outdir)).toEqual(["view.js"]);
    const js = await Bun.file(join(outdir, "view.js")).text();
    expect(js).not.toMatch(/\bfrom\s*["']/);
    expect(js).not.toMatch(/\bimport\s*\(/);
    expect(js).toContain(".frame video");
    expect(js).toContain("mirador.onState");
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
}, 60_000);

describe("the timeline's ruler", () => {
  test("names whole steps of the smallest step that fits, and none in the last half step", () => {
    expect(rulerTicks(20, 7)).toEqual([0, 5, 10, 15]);
    expect(rulerTicks(125, 4)).toEqual([0, 60]);
    expect(rulerTicks(0.3, 2)).toEqual([0]);
    expect(rulerTicks(0, 5)).toEqual([]);
  });

  test("names a time to the second, and to the tenth between seconds", () => {
    expect([0, 5, 90, 3720, 1.5].map(formatTick)).toEqual(["0:00", "0:05", "1:30", "1:02:00", "0:01.5"]);
  });
});

test("the filmstrip shows the middle of each equal part of the video", () => {
  expect(thumbnailTimes(10, 4)).toEqual([1.25, 3.75, 6.25, 8.75]);
});

describe("choicesMessage", () => {
  const items = [
    { file: "n/a.wav", label: "A", group: "Narrator", chosen: false },
    { file: "n/b.wav", label: "B", group: "Narrator", chosen: true },
    { file: "c.wav", label: "C", group: null, chosen: true },
  ];

  test("names the chosen file of each group, and adds the note when there is one", () => {
    expect(choicesMessage(items, "  ")).toBe("My choices:\n- Narrator: B (n/b.wav)\n- C (c.wav)");
    expect(choicesMessage(items, " Faster, please. ")).toBe("My choices:\n- Narrator: B (n/b.wav)\n- C (c.wav)\n\nFaster, please.");
  });
});

describe("the picture's height", () => {
  test("fills what the rest of the pane leaves, and keeps most of a pane too short for both", () => {
    expect(fittedHeight(1000, 180)).toBe(820);
    expect(fittedHeight(1000, 180.4)).toBe(819);
    expect(fittedHeight(500, 300)).toBe(310);
    expect(fittedHeight(1000, null)).toBe(620);
  });

  test("follows the pane at the share the user gave it, but never gets too small to see", () => {
    expect(heightAtShare(1000, 0.4)).toBe(400);
    expect(heightAtShare(500, 0.4)).toBe(200);
    expect(heightAtShare(500, 0.1)).toBe(MIN_PICTURE_HEIGHT);
  });

  test("changes by as much as the user asks, from what is shown, down to the smallest", () => {
    expect(resizedHeight(500, 500, -80)).toBe(420);
    expect(resizedHeight(500, 500, 80)).toBe(580);
    expect(resizedHeight(500, 500, -450)).toBe(MIN_PICTURE_HEIGHT);
  });

  test("asked for more where the pane's width holds it back, keeps the room it had to grow in a wider pane", () => {
    expect(resizedHeight(400, 700, 30)).toBe(700);
    expect(resizedHeight(400, 700, 350)).toBe(750);
    expect(resizedHeight(400, 700, -30)).toBe(370);
  });

  test("takes only a usable share from the storage", () => {
    expect(storedShare("0.45")).toBe(0.45);
    expect([null, "", "0", "-1", "tall", "Infinity"].map(storedShare)).toEqual([null, null, null, null, null, null]);
  });
});

describe("lightbox photo stepping", () => {
  const items = [
    { file: "a.jpg", label: "First", group: "One", chosen: false },
    { file: "clip.webm", label: "Clip", group: "One", chosen: false },
    { file: "b.png", label: "Second", group: "Two", chosen: false },
    { file: "c.webp", label: "Third", group: "One", chosen: false },
    { file: "voice.wav", label: "Voice", group: "Two", chosen: false },
  ];

  test("follows the grid's grouped order, skips audio and video, and wraps around", () => {
    expect(orderedPhotos(items).map(({ file }) => file)).toEqual(["a.jpg", "c.webp", "b.png"]);
    expect(adjacentPhoto(items, "a.jpg", 1)?.file).toBe("c.webp");
    expect(adjacentPhoto(items, "a.jpg", -1)?.file).toBe("b.png");
    expect(adjacentPhoto(items, "b.png", 1)?.file).toBe("a.jpg");
    expect(adjacentPhoto(items, "missing.jpg", 1)).toBeNull();
  });

  test("returns null when there is fewer than two photos", () => {
    expect(adjacentPhoto([items[0]!, items[1]!], "a.jpg", 1)).toBeNull();
  });
});
