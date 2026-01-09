#!/usr/bin/env node
// Lotus MCP for Claude Code CLI - opens browser in system browser
process.env.LOTUS_PLATFORM = "cli";
import("../dist/index.js");
