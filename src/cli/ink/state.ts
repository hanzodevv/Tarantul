/**
 * Legacy import path. The renderer-agnostic slices and reducers now live in
 * `cli/tui/state.ts`; this module re-exports them so the Ink UI and its tests
 * keep working unchanged until the legacy UI is removed (M4).
 */
export * from "../tui/state.js";
