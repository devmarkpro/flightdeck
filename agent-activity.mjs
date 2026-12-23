#!/usr/bin/env node
// Kept so harness hooks registered before the hook moved to core/ keep
// working. Point new hooks at core/activity/agent-activity.mjs. Remove after
// one release.
import "./core/activity/agent-activity.mjs";
