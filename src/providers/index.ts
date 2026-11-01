import type { ProviderAdapter } from '../orchestrate/types.js';
import { openlibrary } from './openlibrary.js';
import { gutenberg } from './gutenberg.js';
import { aria } from './aria.js';
import { googlebooks } from './googlebooks.js';
import { duckduckgo } from './duckduckgo.js';

export const PROVIDERS: ProviderAdapter[] = [openlibrary, gutenberg, aria, googlebooks, duckduckgo];
export const providerById = new Map(PROVIDERS.map((p) => [p.id, p]));
