#!/usr/bin/env node
import { guardedExec } from './rollup-cli-guard.mjs';

guardedExec('vitest');
