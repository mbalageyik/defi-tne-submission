import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * TNE_DEPLOYMENTS_FILE: comma-separated deployment documents (SPEC §5) that replace the ones bundled in
 * @tne/sdk for their chain ids. `pnpm dev` and `pnpm e2e` set it to the deployment of their throwaway
 * local chain (<run dir>/deployments/<chainId>.json), which the committed records do not describe.
 * Unset (every other build, GitHub Pages included), the bundled deployments are used as they are.
 */
export function deploymentsOverride(setting: string | undefined): Plugin | undefined {
  const files = (setting ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter((f) => f !== '');
  if (files.length === 0) return undefined;
  const virtualId = '\0tne-deployments-override';
  const bundledIndex = fileURLToPath(new URL('../../packages/sdk/src/deployments/index.ts', import.meta.url));
  return {
    name: 'tne-deployments-override',
    enforce: 'pre',
    resolveId(source, importer) {
      const from = importer?.replaceAll('\\', '/') ?? '';
      return source === './deployments/index.js' && from.endsWith('/packages/sdk/src/deployments.ts') ? virtualId : null;
    },
    load(id) {
      if (id !== virtualId) return null;
      const documents = files.map((file) => {
        this.addWatchFile(file);
        let doc: unknown;
        try {
          doc = JSON.parse(readFileSync(file, 'utf8'));
        } catch (error) {
          throw new Error(`TNE_DEPLOYMENTS_FILE: cannot read ${file}: ${(error as Error).message}`);
        }
        if (typeof (doc as { chainId?: unknown } | null)?.chainId !== 'number') {
          throw new Error(`TNE_DEPLOYMENTS_FILE: ${file} is not a deployment document (no numeric chainId)`);
        }
        return doc;
      });
      return [
        `import { RAW_DEPLOYMENTS as bundled } from ${JSON.stringify(bundledIndex)};`,
        `const overrides = ${JSON.stringify(documents)};`,
        'const replaced = new Set(overrides.map((d) => d.chainId));',
        'export const RAW_DEPLOYMENTS = [...bundled.filter((d) => !replaced.has(d.chainId)), ...overrides];',
      ].join('\n');
    },
  };
}

/** The Atlas faces' latin cuts (docs/DESIGN.md §2.3): every first screen sets text in all three. */
export const PRELOADED_FONTS = /^assets\/(?:funnel-sans|funnel-display|spline-sans-mono)-latin-wght-normal-[\w-]+\.woff2$/;

/** Preload links for the emitted files among `fileNames` that match `pattern`, relative to the page (base './'). */
export function fontPreloadTags(fileNames: readonly string[], pattern: RegExp = PRELOADED_FONTS) {
  return fileNames
    .filter((f) => pattern.test(f))
    .sort()
    .map((f) => ({ tag: 'link', attrs: { rel: 'preload', href: `./${f}`, as: 'font', type: 'font/woff2', crossorigin: true }, injectTo: 'head' as const }));
}

/**
 * Build only: preloads the three faces, so headlines and figures do not reflow when they arrive. Their
 * file names carry a content hash, so the links are written into index.html once the bundle is known.
 */
export function preloadFonts(): Plugin {
  return {
    name: 'tne-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (_html, ctx) => fontPreloadTags(Object.keys(ctx.bundle ?? {})),
    },
  };
}

// Static build for GitHub Pages: a relative base, so the app works from any sub-path, and a HashRouter in
// the app, so deep links need no server rewrites. @tne/sdk is a workspace package consumed as TypeScript
// source (no build step); `dedupe` keeps one copy of the libraries it shares with the app. Styles:
// Tailwind CSS v4 over src/styles/atlas.css (docs/DESIGN.md §10).
export default defineConfig({
  base: './',
  plugins: [deploymentsOverride(process.env['TNE_DEPLOYMENTS_FILE']), react(), tailwindcss(), preloadFonts()],
  resolve: {
    dedupe: ['react', 'react-dom', 'viem', 'wagmi', '@tanstack/react-query'],
  },
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1_500,
  },
});
