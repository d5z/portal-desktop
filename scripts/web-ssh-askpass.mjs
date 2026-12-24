#!/usr/bin/env node
import { webCredentials } from './web-deploy-profile.mjs';

// OpenSSH reads the answer from stdout. Never put a password in argv or the child environment.
const environment = process.env.WEB_SSH_PROFILE;
const target = process.env.WEB_SSH_TARGET;
if (!environment || !target || !/password:\s*$/i.test(process.argv[2] || '')) process.exit(1);
const profile = webCredentials(environment);
const prefix = 'WEB_' + environment.toUpperCase() + '_';
const password = profile[prefix + 'SSH_PASSWORD'];
if (target !== profile[prefix + 'DEPLOY_TARGET'] || !password) process.exit(1);
process.stdout.write(password + '\n');
