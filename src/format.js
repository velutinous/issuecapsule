// The capsule format: constants and schema checks shared by pack, validate and run.
export const FORMAT = 'issuecapsule/1';
export const ROOT = 'capsule';
export const KINDS = ['evidence', 'executable'];
export const INSTALL_ARGV = ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'];
export const IMAGE_RE = /^mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-(noble|jammy)$/;
export const SEMVER_RE = /^\d+\.\d+\.\d+$/;
// Test-runner flags a capsule may carry. Anything else (e.g. --ui, --debug,
// --headed, --update-snapshots, --config outside the project) is rejected.
export const ALLOWED_TEST_FLAGS = new Set(['--project', '--grep', '--grep-invert', '--trace', '--reporter', '--retries', '--workers', '--timeout', '--config', '--repeat-each', '--max-failures']);
export const EVIDENCE_FILES = ['console.json', 'page-errors.json', 'network.json', 'steps.json', 'screenshot.jpg', 'test-output.txt'];

export function imageFor(playwrightVersion) {
  if (!SEMVER_RE.test(playwrightVersion || '')) return null;
  return `mcr.microsoft.com/playwright:v${playwrightVersion}-noble`;
}

/** Validate the test argv recorded in an executable capsule. Returns a list of problems. */
export function checkTestArgv(argv) {
  const problems = [];
  if (!Array.isArray(argv) || !argv.every((a) => typeof a === 'string')) return ['reproduce.test must be an array of strings'];
  if (argv[0] !== 'npx' || argv[1] !== 'playwright' || argv[2] !== 'test') problems.push('reproduce.test must start with: npx playwright test');
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('-')) {
      const flag = a.split('=')[0];
      if (!ALLOWED_TEST_FLAGS.has(flag)) { problems.push(`test flag not allowed in a capsule: ${flag}`); continue; }
      if (!a.includes('=') && i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        const val = argv[++i];
        if (flag === '--config' && (val.startsWith('/') || val.split('/').includes('..'))) problems.push('--config must be a relative path inside the project');
      }
    } else if (a.startsWith('/') || a.split(/[\\/]/).includes('..')) problems.push(`test path must stay inside the project: ${a}`);
  }
  return problems;
}
