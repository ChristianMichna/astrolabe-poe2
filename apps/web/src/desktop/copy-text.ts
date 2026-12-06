import { getDesktopBridge } from "./bridge";

/**
 * Puts text on the clipboard. In the desktop app the main process does it: the app window refuses
 * every permission, so the Clipboard API fails there. In a normal browser the Clipboard API is
 * used. Rejects with the reason when the text could not be copied.
 */
export async function copyText(text: string): Promise<void> {
  const bridge = getDesktopBridge();
  if (bridge !== undefined) {
    const result = await bridge.copyText(text);
    if (!result.ok) throw new Error(result.message);
    return;
  }
  await navigator.clipboard.writeText(text);
}
