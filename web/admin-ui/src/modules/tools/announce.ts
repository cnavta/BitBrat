/**
 * Status changes are announced through the one polite live region the shell provides (technical-architecture.md 8.4).
 * Views never add live regions of their own.
 */
export const STATUS_REGION_ID = 'status-region';

export function announce(message: string): void {
  const region = document.getElementById(STATUS_REGION_ID);
  if (region) region.textContent = message;
}
