export const MIN_PICTURE_HEIGHT = 120;

/** In a pane too short for everything, the picture keeps this much of it and the note is scrolled to. */
const LEAST_FITTED_SHARE = 0.62;

/** The height that leaves room in the pane for the rest: all that stands above and below the picture, once measured. */
export const fittedHeight = (paneHeight: number, rest: number | null) => Math.floor(Math.max(paneHeight * LEAST_FITTED_SHARE, rest === null ? 0 : paneHeight - rest));

/** The height at the share of the pane the user dragged the picture to. */
export const heightAtShare = (paneHeight: number, share: number) => Math.max(MIN_PICTURE_HEIGHT, paneHeight * share);

/**
 * The height asked for by resizing a picture shown `shown` tall, which `limit` allowed. A picture as wide as the pane is
 * shown below its limit, and asking for more there never lowers it: the picture still grows once the pane is wider.
 */
export const resizedHeight = (shown: number, limit: number, by: number) => Math.max(MIN_PICTURE_HEIGHT, by > 0 ? Math.max(limit, shown + by) : shown + by);

/** A share as the view's storage keeps it, or null when it keeps none that can be used. */
export function storedShare(stored: string | null) {
  const share = Number(stored);
  return Number.isFinite(share) && share > 0 ? share : null;
}
