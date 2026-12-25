import { describe, expect, test } from "bun:test";
import { shownTime } from "../view/playhead.ts";

const FPS = 10;
const playingAt = (currentTime: number) => ({ currentTime, paused: false });

describe("the time of what a video shows", () => {
  test("is a frame's start when the frame shows before the video's clock gets to it", () => {
    expect(shownTime(playingAt(39.991), 40, FPS)).toBe(40);
  });

  test("is the clock's once it is past the frame's start", () => {
    expect(shownTime(playingAt(40.004), 40, FPS)).toBe(40.004);
  });

  test("is where a seek back goes, though the frame from before it is still the latest", () => {
    expect(shownTime(playingAt(31.05), 40, FPS)).toBe(31.05);
  });

  test("is the clock's in a paused video, where a step back lands within a frame of the one on show", () => {
    expect(shownTime({ currentTime: 36.95, paused: true }, 37, FPS)).toBe(36.95);
  });

  test("is the clock's before any frame shows", () => {
    expect(shownTime(playingAt(0), NaN, FPS)).toBe(0);
  });
});
