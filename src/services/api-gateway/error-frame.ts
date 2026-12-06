/**
 * Error frame api-gateway sends when an inbound frame fails (Sprint 72, BL-019, D15e).
 * When the inbound frame parsed and carried `metadata.id`, the error frame echoes it, so a client
 * (ApiGatewayClient, brat tool import) can fail the matching request at once instead of timing out.
 */
export interface GatewayErrorFrame {
  type: 'chat.error';
  payload: { message: string };
  metadata: { timestamp: string; id?: string };
}

export function buildErrorFrame(message: string, frameId?: string, now: Date = new Date()): GatewayErrorFrame {
  return {
    type: 'chat.error',
    payload: { message },
    metadata: { timestamp: now.toISOString(), ...(frameId && { id: frameId }) },
  };
}
