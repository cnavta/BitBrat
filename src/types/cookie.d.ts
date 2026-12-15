/**
 * Types for `cookie` 0.7.x (it ships none; same approach as js-yaml.d.ts). Only what the platform uses.
 */
declare module 'cookie' {
  export interface CookieParseOptions {
    decode?: (value: string) => string;
  }
  export interface CookieSerializeOptions {
    domain?: string;
    encode?: (value: string) => string;
    expires?: Date;
    httpOnly?: boolean;
    maxAge?: number;
    partitioned?: boolean;
    path?: string;
    priority?: 'low' | 'medium' | 'high';
    sameSite?: boolean | 'lax' | 'strict' | 'none';
    secure?: boolean;
  }
  export function parse(str: string, options?: CookieParseOptions): Record<string, string | undefined>;
  export function serialize(name: string, value: string, options?: CookieSerializeOptions): string;
}
