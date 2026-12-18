#!/usr/bin/env bun
import { runCommandLine } from './cli/Main';

await runCommandLine(Bun.argv.slice(2));
