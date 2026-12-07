/** A line for the app log about something that went wrong on the screen. */
export function errorLine(kind: string, err: unknown): string {
  if (!(err instanceof Error)) return `${kind} error: ${String(err)}`;
  const at = err.stack?.split("\n").map((l) => l.trim()).find((l) => l.startsWith("at "));
  return `${kind} error: ${err.message}${at ? ` (${at})` : ""}`;
}
