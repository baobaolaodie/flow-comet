import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
try {
  // Reuse the release-surface parser so block comments and quote styles match CI.
  execFileSync(process.execPath, [fileURLToPath(new URL('./check-bridge-version.mjs', import.meta.url))], { stdio: ['ignore', 'ignore', 'pipe'] });
} catch (error) {
  const detail = error && error.stderr ? String(error.stderr).trim() : String(error);
  fail('scripts/dsh-bridge.mjs version markers are not ' + version + (detail === '' ? '' : ': ' + detail));
}
const badgeVersion = (file) => {
  const match = /version-([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)-[A-Za-z0-9]+\.svg/.exec(read(file));
  return match ? match[1].replace(/--/g, '-') : '';
};
for (const readme of ['README.md', 'README-zh.md']) {
  const badge = badgeVersion(readme);
  if (badge !== version) fail(readme + ' version badge is ' + JSON.stringify(badge || '(missing)') + ', expected ' + version);
}
const currentVersion = (file) => {
  const match = /^\|\s*\*\*(?:Current version|当前版本)\*\*\s*\|\s*v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/m.exec(read(file));
  return match ? match[1] : '';
};
for (const doc of ['docs/VERSIONS.md', 'docs/VERSIONS-zh.md']) {
  const current = currentVersion(doc);
  if (current !== version) fail(doc + ' current version is ' + JSON.stringify(current || '(missing)') + ', expected ' + version);
}
const changelogSection = (file) => {
  const lines = read(file).replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => line.startsWith('## [' + version + ']'));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('## [')) { end = i; break; }
  }
  return lines.slice(start, end).join('\n').trim();
};
const section = changelogSection('CHANGELOG.md');
if (section === null) fail('CHANGELOG.md has no section for ' + version);
if (section === '') fail('CHANGELOG.md section for ' + version + ' is empty');
const zhSection = changelogSection('CHANGELOG-zh.md');
if (zhSection === null) fail('CHANGELOG-zh.md has no section for ' + version);
if (zhSection === '') fail('CHANGELOG-zh.md section for ' + version + ' is empty');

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
const url = 'https://api.github.com/repos/' + repo + '/releases/generate-notes';
const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
const responseText = await response.text();
if (!response.ok) fail('GitHub generate-notes failed (' + response.status + '): ' + responseText.slice(0, 500));
let generated;
try { generated = JSON.parse(responseText); } catch (error) { fail('GitHub generate-notes returned invalid JSON: ' + String(error)); }
const machine = typeof generated.body === 'string' ? generated.body.trim() : '';
if (machine === '') fail('GitHub generated release notes body is empty');
process.stdout.write(section + '\n\n---\n\n' + machine + '\n');