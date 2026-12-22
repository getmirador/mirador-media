const SEEK_SHOWS_WITHIN_MS = 250;

/** The parts of a video element that seeking while paused depends on. */
export type SeekableVideo = Pick<HTMLVideoElement, "paused" | "seeking" | "currentTime" | "muted" | "play" | "pause" | "addEventListener" | "removeEventListener">;

/** What the video's frame callbacks tell of the frames it presented. */
export interface PresentedFrames {
  count: () => number;
  /** Whether the latest one is the frame at this time. */
  latestIsAt: (seconds: number) => boolean;
}

/**
 * After the user plays and pauses a video in the desktop app's WebKit, a seek while paused decodes no frame until the
 * video plays again: the time moves and the picture stays. So once after each such pause, a seek that shows no new frame
 * plays the video muted for an instant, and seeks again to where it was asked to go, which then shows. A seek's frame may
 * come before its seeked event, so frames are counted from the seek's start. On a busy page it comes even before the
 * seeking event, so a seek whose frame is the latest one needs nothing; that frame may be the one from before the seek
 * too, so the next seek is still watched. Returns the function that stops it.
 */
export function keepPausedSeeksShowing(video: SeekableVideo, frames: PresentedFrames, wait = SEEK_SHOWS_WITHIN_MS) {
  let armed = false;
  let replaying = false;
  let check: ReturnType<typeof setTimeout> | undefined;
  let shownWhenSeekStarted = 0;

  const replay = async (target: number) => {
    replaying = true;
    const muted = video.muted;
    video.muted = true;
    try {
      await video.play();
      video.pause();
      video.currentTime = target;
    } catch {
      replaying = false;
    } finally {
      video.muted = muted;
    }
  };
  const played = () => {
    if (!replaying) armed = false;
  };
  const paused = () => {
    if (replaying) replaying = false;
    else armed = true;
  };
  const seekStarted = () => {
    shownWhenSeekStarted = frames.count();
  };
  const sought = () => {
    if (!armed || replaying || !video.paused || video.seeking) return;
    const target = video.currentTime;
    const shownBefore = shownWhenSeekStarted;
    clearTimeout(check);
    check = setTimeout(() => {
      if (!armed || replaying || !video.paused || video.seeking || video.currentTime !== target) return;
      const showedNewFrame = frames.count() !== shownBefore;
      if (!showedNewFrame && frames.latestIsAt(target)) return;
      armed = false;
      if (!showedNewFrame) void replay(target);
    }, wait);
  };

  video.addEventListener("play", played);
  video.addEventListener("pause", paused);
  video.addEventListener("seeking", seekStarted);
  video.addEventListener("seeked", sought);
  return () => {
    clearTimeout(check);
    video.removeEventListener("play", played);
    video.removeEventListener("pause", paused);
    video.removeEventListener("seeking", seekStarted);
    video.removeEventListener("seeked", sought);
  };
}
