// Fails a game repo that still carries the template's sample game ("Slime Smack") or its SAMPLE placeholders.
// A new repo starts as a copy of the template, and main ships to itch.io, so without this check the sample
// game, its title and its store text would show up on the new game's itch.io page.
// The template itself is the sample, so it is exempt.
// Usage: node tools/check_sample.mjs   (tools/verify.sh runs it first)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = (...args) => { try { return execFileSync('git', args, { encoding: 'utf8' }).trim(); } catch { return ''; } };
const repo = process.env.GITHUB_REPOSITORY || git('remote', 'get-url', 'origin');
if (/web-game-template(\.git)?$/i.test(repo)) {
  console.log('template repo: the sample game is allowed here');
  process.exit(0);
}

const PATTERNS = [
  [/slime[\s_-]?smack/i, 'the sample game name'],
  [/\bSAMPLE( GAME\b|:)/, 'a SAMPLE placeholder'],
];
const SKIP = [/^art_sources\//, /(^|\/)vendor\//, /(^|\/)node_modules\//, /^tools\/check_sample\.mjs$/];

const hits = [];
for (const file of git('ls-files').split('\n').filter(Boolean)) {
  if (SKIP.some((re) => re.test(file))) continue;
  let text;
  try { text = readFileSync(file); } catch { continue; }
  if (text.includes(0)) continue; // binary
  text.toString('utf8').split('\n').forEach((line, i) => {
    for (const [re, what] of PATTERNS) if (re.test(line)) hits.push(`${file}:${i + 1}: ${what}: ${line.trim().slice(0, 100)}`);
  });
}
if (hits.length) {
  console.log(`Template leftovers (${hits.length}). Replace the sample game with this game in each place:`);
  for (const h of hits) console.log('  ' + h);
  process.exit(1);
}
console.log('no template leftovers');
