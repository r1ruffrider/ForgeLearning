// Loads the waitlist compliance tests (plan r3.4 PR-2) after the TS resolver. Written 2026-12-13 (UTC+3).
import { register } from "node:module";

register(new URL("./ts-test-loader.mjs", import.meta.url));
await import("./waitlist-compliance.cases.mjs");
