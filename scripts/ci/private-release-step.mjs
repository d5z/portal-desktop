import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// File-type GitLab variables keep service URLs, authentication and implementation
// outside the public repository. The adapter is trusted code, just like the CI job.
const [variable, ...args] = process.argv.slice(2);
if (!['MACOS_FINALIZE_SCRIPT', 'RELEASE_UPLOAD_SCRIPT'].includes(variable)) throw new Error('Unknown private release step.');
const file = process.env[variable];
if (!file) throw new Error(`Configure the ${variable} GitLab File variable before enabling this job.`);
const result = spawnSync(process.execPath, ['--input-type=module', '-', ...args], {
  input: readFileSync(file), stdio: ['pipe', 'inherit', 'inherit'], env: process.env,
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
