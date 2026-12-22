import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { fittedHeight, heightAtShare, resizedHeight, storedShare } from "./picture-height.ts";

const KEYBOARD_STEP = 0.03;
/** A click or double-click may tremble this far without resizing the picture. */
const DRAG_THRESHOLD = 4;
const MEASURING_NOISE = 0.1;

const heightOf = (element: HTMLElement) => element.getBoundingClientRect().height;

function usePaneHeight() {
  const [height, setHeight] = useState(innerHeight);
  useEffect(() => {
    const resized = () => flushSync(() => setHeight(innerHeight));
    addEventListener("resize", resized);
    return () => removeEventListener("resize", resized);
  }, []);
  return height;
}

/** The height of all in `whole` but `part`, kept as it was last while `measures` is off. */
function useRestHeight(whole: RefObject<HTMLElement | null>, part: RefObject<HTMLElement | null>, measures: boolean) {
  const [rest, setRest] = useState<number | null>(null);
  const measure = () => {
    if (!measures || !whole.current || !part.current) return;
    const wholeHeight = heightOf(whole.current);
    const hidden = wholeHeight === 0;
    if (hidden) return;
    const measured = wholeHeight - heightOf(part.current);
    setRest((known) => (known !== null && Math.abs(known - measured) < MEASURING_NOISE ? known : measured));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    const resizes = new ResizeObserver(measure);
    resizes.observe(whole.current!);
    resizes.observe(part.current!);
    return () => resizes.disconnect();
  }, [whole, part, measures]);
  return rest;
}

/** The share of the pane the user gave the picture, kept in the workspace under `key`; null when they gave it none. */
function useKeptShare(key: string) {
  const [share, setShare] = useState(() => storedShare(window.mirador.storage.getItem(key)));
  const keep = (next: number | null) => {
    setShare(next);
    if (next === null) window.mirador.storage.removeItem(key);
    else window.mirador.storage.setItem(key, String(next));
  };
  return [share, keep] as const;
}

/**
 * The page of a picture, between what stands above and below it, over a divider that sizes it: it starts as big as fits
 * in the pane with the rest, and dragging the divider, or the arrow keys on it, give it a share of the pane that is kept
 * for the next `kind` of picture. `measures` is off while the pane shows less around the picture than it does for
 * editing, so that the preview, the source and the render are compared at one size.
 */
export function PictureSplit({ kind, measures, above, picture, children }: { kind: "photo" | "video"; measures: boolean; above: ReactNode; picture: (maxHeight: number) => ReactNode; children: ReactNode }) {
  const whole = useRef<HTMLElement>(null);
  const room = useRef<HTMLDivElement>(null);
  const paneHeight = usePaneHeight();
  const rest = useRestHeight(whole, room, measures);
  const [share, keepShare] = useKeptShare(`picture-share:${kind}`);
  const grabbed = useRef<{ pointerId: number; clientY: number; shown: number; limit: number } | null>(null);
  const [draggedHeight, setDraggedHeight] = useState<number | null>(null);
  const height = draggedHeight ?? (share === null ? fittedHeight(paneHeight, rest) : heightAtShare(paneHeight, share));

  const grab = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || grabbed.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grabbed.current = { pointerId: event.pointerId, clientY: event.clientY, shown: heightOf(room.current!), limit: height };
  };
  const drag = (event: PointerEvent) => {
    const from = grabbed.current;
    if (from?.pointerId !== event.pointerId) return;
    const by = event.clientY - from.clientY;
    if (draggedHeight === null && Math.abs(by) < DRAG_THRESHOLD) return;
    flushSync(() => setDraggedHeight(resizedHeight(from.shown, from.limit, by)));
  };
  const endDrag = (event: PointerEvent) => {
    if (grabbed.current?.pointerId !== event.pointerId) return;
    grabbed.current = null;
    setDraggedHeight(null);
  };
  const letGo = (event: PointerEvent) => {
    if (grabbed.current?.pointerId === event.pointerId && draggedHeight !== null) keepShare(draggedHeight / paneHeight);
    endDrag(event);
  };
  const nudge = (event: KeyboardEvent) => {
    const direction = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    keepShare(resizedHeight(heightOf(room.current!), height, direction * KEYBOARD_STEP * paneHeight) / paneHeight);
  };

  return (
    <main ref={whole}>
      {above}
      <div ref={room}>{picture(height)}</div>
      <div
        className={`divider${draggedHeight === null ? "" : " dragging"}`}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the picture"
        aria-valuenow={paneHeight === 0 ? 0 : Math.min(100, Math.round((height / paneHeight) * 100))}
        title="Drag to resize, double-click to reset"
        tabIndex={0}
        onPointerDown={grab}
        onPointerMove={drag}
        onPointerUp={letGo}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onDoubleClick={() => keepShare(null)}
        onKeyDown={nudge}
      />
      {children}
    </main>
  );
}
