#!/usr/bin/env node
import { cli } from '../src/cli.js';

// Exit quietly when output is piped into a command that stops reading (e.g. `| head`).
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (e) => { if (e.code === 'EPIPE') process.exit(process.exitCode ?? 0); throw e; });
}
await cli(process.argv.slice(2));
