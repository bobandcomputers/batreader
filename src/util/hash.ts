import { createHash, createHash as _ch } from 'node:crypto';

export function sha1Hex(...parts: string[]): string {
  return createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 12);
}
export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 16);
}
export function hashKey(...parts: string[]): string {
  return _ch('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 24);
}
