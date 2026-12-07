/** How long to wait before asking a radio that is off again: often at first, when it is probably being switched on, then less. */
export const retryDelay = (elapsedMs: number): number => (elapsedMs < 30_000 ? 3000 : 10_000);
