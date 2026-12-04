/**
 * The few Atlas constants the shell needs at first paint (docs/DESIGN.md §2.3, §2.4): the no-break space
 * and the minus sign, and the breakpoints. Kept apart from tokens.ts (which re-exports them) so the shell
 * reads them without loading the palette tables, which the pages' charts bring with them.
 */

/** Tailwind's breakpoints (min-width, px) as atlas.css sets them. */
export const BREAKPOINTS = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1440 } as const;
export type Breakpoint = keyof typeof BREAKPOINTS;

/** `(min-width: 1024px)` for matchMedia. */
export const minWidth = (bp: Breakpoint): string => `(min-width: ${BREAKPOINTS[bp]}px)`;

/**
 * U+2212 MINUS SIGN, for negative figures (the hyphen is shorter and reads as a dash). Source files
 * write it as `MINUS` or the escape, never pasted (docs/DESIGN.md §2.3; test/copy.test.ts).
 */
export const MINUS = '\u2212';

/**
 * U+00A0 NO-BREAK SPACE: glues a separator or a unit to the word before it ("Sheet 2{NBSP}· Market").
 * Invisible in source, so always written as `NBSP` or the escape, never pasted.
 */
export const NBSP = '\u00a0';
