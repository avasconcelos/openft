/** How long after the person stops scrolling up the band list goes back to following new messages. */
export const FOLLOW_AGAIN_MS = 20_000;

/** Whether the list scrolls to new messages: `readSince` is when the person last scrolled away from the end (null: they are at the end). */
export const follows = (readSince: number | null, now: number): boolean => readSince === null || now - readSince >= FOLLOW_AGAIN_MS;
