/** How long each half of a blink lasts. */
export const BLINK_MS = 600;

/**
 * Switches `data-blink` on the page twice a second, for what blinks during a contact (TX on air, the step in
 * progress); only while one runs. A CSS animation that never ends makes WebKit compose every frame, 60 a second; this makes two.
 * Nothing blinks for someone who asked the system for less motion. Returns a function that stops it.
 */
export function startBlink(root: { toggleAttribute: (name: string, on?: boolean) => boolean }, reduced: boolean, every = BLINK_MS): () => void {
  if (reduced) return () => {};
  const id = setInterval(() => root.toggleAttribute("data-blink"), every);
  return () => {
    clearInterval(id);
    root.toggleAttribute("data-blink", false);
  };
}
