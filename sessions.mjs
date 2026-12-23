#!/usr/bin/env node
// Kept so hooks and links made before the indexer moved to core/ keep working.
// New installs link core/sessions/indexer.mjs directly. Remove after one
// release.
import { main } from "./core/sessions/indexer.mjs";

await main();
