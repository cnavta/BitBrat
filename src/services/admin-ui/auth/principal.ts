/**
 * Who is calling (Sprint 75, technical-architecture.md 7.1). Resolution of a request to a principal arrives
 * in BL-013; BL-012 only defines the type the session route and the modules use.
 */
export interface Principal {
  /** 'twitch:12345', 'discord:9876', an api_tokens owner, or 'dev:local'. */
  uid: string;
  displayName?: string;
  method: 'oauth:twitch' | 'oauth:discord' | 'api-token' | 'dev';
  permissions: string[];
}
