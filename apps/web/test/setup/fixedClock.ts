/**
 * The fixtures (test/fixtures.ts) place their series at 4 Dec 2026 11:00–12:00 UTC, and parts of the app
 * fall back to the wall clock before a block is observed. Pin Date.now to one hour before that window, the
 * fixtures' own "now", so the suite gives the same result on any day.
 */
const FIXTURE_NOW_MS = Date.UTC(2026, 11, 4, 10);
Date.now = () => FIXTURE_NOW_MS;
