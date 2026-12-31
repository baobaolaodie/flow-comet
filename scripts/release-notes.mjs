import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const fail = (message) => { console.error('release-notes: ' + message); process.exit(1); };
const read = (file) => fs.readFileSync(path.resolve(file), 'utf8');
const args = process.argv.slice(2);
let tag = '';
let previous = '';
let repo = process.env.GITHUB_REPOSITORY ?? '';
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--tag') tag = args[++i] ?? '';
  else if (arg === '--previous') previous = args[++i] ?? '';
  else if (arg === '--repo') repo = args[++i] ?? '';
  else if (!arg.startsWith('--') && tag === '') tag = arg;
  else fail('usage: node scripts/release-notes.mjs <vX.Y.Z> [--previous <tag>] [--repo <owner/repo>]');
}
if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) fail('expected a version tag like v1.9.0, got: ' + JSON.stringify(tag));
const version = tag.slice(1);

// Every recorded version surface has to agree before a release is built.
const pkg = JSON.parse(read('package.json'));
if (pkg.version !== version) fail('package.json version ' + JSON.stringify(pkg.version) + ' != ' + version);
const installed = read('.flow-comet/skills/flow-comet/INSTALLED_VERSION').trim();
if (installed !== version) fail('INSTALLED_VERSION ' + JSON.stringify(installed) + ' != ' + version);
const bridge = read('scripts/dsh-bridge.mjs');
if (!bridge.includes('// BRIDGE_VERSION: ' + version) || !bridge.includes("export const version = '" + version + "';")) fail('scripts/dsh-bridge.mjs version markers are not ' + version);
const escapedVersion = version.replace(/-/g, '--');
for (const readme of ['README.md', 'README-zh.md']) {
  const text = read(readme);
  if (!text.includes('version-' + escapedVersion + '-') && !text.includes('version-' + version + '-')) fail(readme + ' version badge is not ' + version);
}
for (const doc of ['docs/VERSIONS.md', 'docs/VERSIONS-zh.md']) {
  if (!read(doc).includes('v' + version)) fail(doc + ' does not record v' + version);
}
const changelog = read('CHANGELOG.md').replace(/\r\n/g, '\n');
const lines = changelog.split('\n');
const start = lines.findIndex((line) => line.startsWith('## [' + version + ']'));
if (start < 0) fail('CHANGELOG.md has no section for ' + version);
let end = lines.length;
for (let i = start + 1; i < lines.length; i += 1) {
  if (lines[i].startsWith('## [')) { end = i; break; }
}
const changelogSection = lines.slice(start, end).join('\n').trim();
if (changelogSection === '') fail('CHANGELOG.md section for ' + version + ' is empty');

if (!previous) {
  try {
    const describe = execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', tag + '^{commit}^'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (describe !== '' && describe !== tag) previous = describe;
  } catch {}
}
if (!repo) fail('GITHUB_REPOSITORY (or --repo owner/repo) is required');
const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? '';
if (token === '') fail('GITHUB_TOKEN or GH_TOKEN is required to generate release notes');

const headers = {
  Authorization: 'Bearer ' + token,
  Accept: 'application/vnd.github+json',
  'Content-Type': 'application/json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'flow-comet-release-notes',
};
const payload = { tag_name: tag };
if (previous !== '') payload.previous_tag_name = previous;
const response = await fetch('https://api.github.com/repos/' + repo + '/releases/generate-notes', {
  method: 'POST',
  headers,
  body: JSON.stringify(payload),
});
const responseText = await response.text();
if (!response.ok) fail('GitHub generate-notes failed (' + response.status + '): ' + responseText.slice(0, 500));
let generated;
try { generated = JSON.parse(responseText); } catch (error) { fail('GitHub generate-notes returned invalid JSON: ' + String(error)); }
const machine = typeof generated.body === 'string' ? generated.body.trim() : '';
if (machine === '') fail('GitHub generated release notes body is empty');

process.stdout.write(changelogSection + '\n\n---\n\n' + machine + '\n');