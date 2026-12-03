/** Route helpers shared by pages and the shell (kept out of the page modules so each page loads on its own). */

/** The Index page of one key: `/index/DGT.G2.EUW.D2`. */
export const keyHref = (label: string): string => `/index/${encodeURIComponent(label)}`;

/** decodeURIComponent that never throws (a malformed URL shows "No such key" instead). */
export function safeDecode(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}
