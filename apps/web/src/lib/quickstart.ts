/**
 * Code samples for the gateway's OpenAI-compatible endpoint (docs/DESIGN.md §6.7): the quickstart
 * snippets, and the placeholder they show where this build names no gateway people can call. A module of
 * its own, so the Overview's code card does not load the API key code of lib/use.ts, which re-exports it.
 */
import { NBSP } from '../components/atlas/basics.js';

/**
 * What code samples (the quickstart, the node commands) put where this build names no gateway people
 * can call on the network (the Demo snapshot, a public network without one): a placeholder to replace,
 * never a local address a visitor's machine does not run (docs/DESIGN.md §6.7).
 */
export const GATEWAY_PLACEHOLDER = 'https://<your-gateway>';

/** The gateway base for code samples: the one people can call on this network (`liveGatewayBase`), else the placeholder. */
export const sampleGateway = (live: string | null): string => live ?? GATEWAY_PLACEHOLDER;

/** The line above code samples that use the placeholder: why, and what to put in its place. */
export function placeholderNote(snapshot: boolean): string {
  // "with pnpm dev." ends the note as one piece: the command never sits alone on the last line.
  return snapshot
    ? `The Demo snapshot replays a gateway it recorded; there is none to call. Put the address of a running gateway in place of ${GATEWAY_PLACEHOLDER}, or run the whole stack on your machine with${NBSP}pnpm dev.`
    : `This build hosts no gateway for this network. Put the address of a running gateway in place of ${GATEWAY_PLACEHOLDER}, or run the whole stack on your machine with${NBSP}pnpm dev.`;
}

export interface Quickstart {
  readonly curl: string;
  readonly javascript: string;
  readonly python: string;
}

/** The longest line a quickstart snippet keeps to (besides the base URL), so it fits the code card from 1024 px. */
export const SNIPPET_WIDTH = 60;

/**
 * Snippets for the gateway at `base` that read the key from $TNE_API_KEY (the key itself never goes
 * into a snippet). `seriesId` pins the series to draw on with X-TNE-Series. Lines stay short
 * (SNIPPET_WIDTH): the request body and the client options take a line each.
 */
export function quickstart(base: string, seriesId?: bigint): Quickstart {
  const series = seriesId === undefined ? undefined : String(seriesId);
  const curl = [
    `curl -N ${base}/v1/chat/completions \\`,
    '  -H "Authorization: Bearer $TNE_API_KEY" \\',
    '  -H "Content-Type: application/json" \\',
    ...(series ? [`  -H "X-TNE-Series: ${series}" \\`] : []),
    "  -d '{",
    '    "model": "auto",',
    '    "stream": true,',
    '    "messages": [{"role": "user", "content": "Hello"}]',
    "  }'",
  ].join('\n');
  const javascript = [
    "import OpenAI from 'openai';",
    '',
    'const client = new OpenAI({',
    `  baseURL: '${base}/v1',`,
    '  apiKey: process.env.TNE_API_KEY,',
    '});',
    'const stream = await client.chat.completions.create(',
    '  {',
    "    model: 'auto',",
    "    messages: [{ role: 'user', content: 'Hello' }],",
    '    stream: true,',
    '  },',
    ...(series ? [`  { headers: { 'X-TNE-Series': '${series}' } },`] : []),
    ');',
    'for await (const chunk of stream) {',
    "  const text = chunk.choices[0]?.delta?.content ?? '';",
    '  process.stdout.write(text);',
    '}',
  ].join('\n');
  const python = [
    'import os',
    'from openai import OpenAI',
    '',
    'client = OpenAI(',
    `    base_url="${base}/v1",`,
    '    api_key=os.environ["TNE_API_KEY"],',
    ')',
    'stream = client.chat.completions.create(',
    '    model="auto",',
    '    messages=[{"role": "user", "content": "Hello"}],',
    '    stream=True,',
    ...(series ? [`    extra_headers={"X-TNE-Series": "${series}"},`] : []),
    ')',
    'for chunk in stream:',
    '    print(chunk.choices[0].delta.content or "", end="")',
  ].join('\n');
  return { curl, javascript, python };
}
