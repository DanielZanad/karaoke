import type { NavigateFunction } from 'react-router';

/**
 * Shows the TV stage in full screen. Browsers only allow full screen right
 * after a click, so it is asked for here and not by the page that opens.
 */
export function openStage(navigate: NavigateFunction, partyId: string): void {
  void document.documentElement.requestFullscreen?.().catch(() => undefined);
  navigate(`/party/${partyId}/stage`);
}

/** Ends the full screen that `openStage` started (not a page's own). */
export function leaveStageFullscreen(): void {
  if (document.fullscreenElement === document.documentElement) void document.exitFullscreen().catch(() => undefined);
}
