/**
 * Small opening helpers shared by the Storage card entries.
 *
 * The timing itself lives in the shared opening module so every entry follows
 * the same half-second silence, two-second minimum and eight-second deadline.
 * This file only holds the presentation gate used by entries whose card is
 * mounted by their own read state.
 */

import { useEffect, useState } from "react";
import { CARD_OPENING_REVEAL_MS } from "../../shared/ui/card-opening";

/**
 * Whether one already started opening has crossed its silent first half
 * second. A read that settles inside that window opens its card directly;
 * only a slower one paints the compact loading card.
 */
export function useOpeningReveal(pending: boolean): boolean {
  const [revealed, setRevealed] = useState(false);
  const [wasPending, setWasPending] = useState(pending);
  if (wasPending !== pending) {
    setWasPending(pending);
    setRevealed(false);
  }
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => setRevealed(true), CARD_OPENING_REVEAL_MS);
    return () => clearTimeout(timer);
  }, [pending]);
  return pending && revealed;
}
