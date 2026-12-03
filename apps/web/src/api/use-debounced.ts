import { useEffect, useState } from "react";

/** The value once it has not changed for `delayMs` (typing waits before a search runs). */
export function useDebounced(value: string, delayMs: number): string {
  const [later, setLater] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setLater(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return later;
}
