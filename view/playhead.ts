import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { showsFrameAt } from "../shared/time.ts";
import { keepPausedSeeksShowing } from "./paused-seeks.ts";

export interface Playhead {
  time: number;
  playing: boolean;
  duration: number;
}

type FrameCallbackVideo = HTMLVideoElement & { requestVideoFrameCallback?: (callback: VideoFrameRequestCallback) => number; cancelVideoFrameCallback?: (handle: number) => void };

/**
 * Where the video is, as each frame shows where the browser can say so, and on its events otherwise. `onFrame` runs with
 * every new time, so playback can be held inside a trim to the frame.
 */
export function usePlayhead(video: RefObject<HTMLVideoElement | null>, source: string | null, fps: number, onFrame: (time: number) => void): Playhead {
  const [playhead, setPlayhead] = useState<Playhead>({ time: 0, playing: false, duration: 0 });
  const presented = useRef({ count: 0, latestStart: NaN });
  useEffect(() => {
    const element = video.current as FrameCallbackVideo | null;
    if (!element) return;
    let handle = 0;
    const read = () => {
      onFrame(element.currentTime);
      setPlayhead({ time: element.currentTime, playing: !element.paused, duration: Number.isFinite(element.duration) ? element.duration : 0 });
    };
    const eachFrame: VideoFrameRequestCallback = (_now, { mediaTime }) => {
      presented.current = { count: presented.current.count + 1, latestStart: mediaTime };
      read();
      handle = element.requestVideoFrameCallback?.(eachFrame) ?? 0;
    };
    const events = ["loadedmetadata", "timeupdate", "seeked", "play", "pause", "ended"];
    events.forEach((name) => element.addEventListener(name, read));
    handle = element.requestVideoFrameCallback?.(eachFrame) ?? 0;
    return () => {
      events.forEach((name) => element.removeEventListener(name, read));
      element.cancelVideoFrameCallback?.(handle);
    };
  }, [video, source, onFrame]);
  const latestIsAt = useEffectEvent((seconds: number) => showsFrameAt(presented.current.latestStart, seconds, fps));
  useEffect(() => {
    const element = video.current as FrameCallbackVideo | null;
    if (!element?.requestVideoFrameCallback) return;
    presented.current = { count: 0, latestStart: NaN };
    return keepPausedSeeksShowing(element, { count: () => presented.current.count, latestIsAt: (seconds) => latestIsAt(seconds) });
  }, [video, source]);
  return playhead;
}
