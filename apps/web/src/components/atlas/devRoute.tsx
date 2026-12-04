/**
 * The development-only gallery of the Atlas primitives (#/__atlas). In a production build
 * `import.meta.env.DEV` is false, the dynamic import below is dropped and no gallery code ships; the
 * route is registered only when this is not null, and nothing links to it. Under Node (unit tests)
 * there is no import.meta.env and no gallery.
 */
import { lazy, type ComponentType } from 'react';

export const AtlasGalleryPage: ComponentType | null = (import.meta.env as { DEV?: boolean } | undefined)?.DEV
  ? lazy(async () => ({ default: (await import('./AtlasGallery.js')).AtlasGallery }))
  : null;
