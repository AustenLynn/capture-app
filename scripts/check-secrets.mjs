// Secret guard: fail if a privileged key or other secret-looking string is present
// in the given files/directories (the exported JS bundle, the git-tracked sources).
//
//   node scripts/check-secrets.mjs --git            # every git-tracked file (CI: a fresh checkout has nothing else)
//   node scripts/check-secrets.mjs --all            # tracked + untracked-but-not-ignored files — run THIS
//                                                   # locally before committing: it sees new files that
//                                                   # `--git` will only see once they are added
//   node scripts/check-secrets.mjs dist [more…]     # files / directories
//
// Test fixtures that LOOK like secrets must be assembled at runtime (see
// test/checkSecrets.test.mjs) — a literal one makes `--git` fail in CI.
//
// What counts as a finding (kept precise on purpose — a guard that cries wolf gets
// disabled):
//   · a JWT whose payload says role=service_role (the Supabase service-role key),
//     or any Supabase JWT whose role is not "anon"
//   · a new-style Supabase secret key (sb_secret_…)
//   · a PEM private key block
//   · GitHub / Expo / AWS / Google access tokens
//   · an assignment of a real-looking value to *SERVICE_ROLE*KEY / EXPO_TOKEN
// The anon/publishable key and the Supabase URL are public by design and allowed.
// Findings print the file, the rule and a REDACTED preview — never the secret.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const JWT = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;

const RULES = [
  { id: 'supabase-secret-key', re: /sb_secret_[A-Za-z0-9_-]{16,}/g },
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'service-role-assignment', re: /SERVICE_ROLE(?:_KEY)?["']?\s*[:=]\s*["']?[A-Za-z0-9._-]{24,}/gi },
  { id: 'expo-token-assignment', re: /EXPO_TOKEN["']?\s*[:=]\s*["']?[A-Za-z0-9_-]{24,}/g },
];

function jwtRole(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return payload && typeof payload === 'object' ? { role: payload.role, iss: payload.iss } : null;
  } catch {
    return null;
  }
}

const redact = (s) => (s.length <= 12 ? '***' : `${s.slice(0, 6)}…${s.slice(-2)} (${s.length} chars)`);

// Returns [{ rule, preview }] for one blob of text.
export function scanText(text) {
  const findings = [];
  for (const m of text.matchAll(JWT)) {
    const info = jwtRole(m[0]);
    if (!info) continue;                                  // not a decodable JWT
    if (info.role === 'service_role') findings.push({ rule: 'supabase-service-role-jwt', preview: redact(m[0]) });
    else if (info.iss === 'supabase' && info.role !== 'anon')
      findings.push({ rule: `supabase-jwt-role-${String(info.role)}`, preview: redact(m[0]) });
  }
  for (const { id, re } of RULES) {
    for (const m of text.matchAll(re)) findings.push({ rule: id, preview: redact(m[0]) });
  }
  return findings;
}

function* walk(path) {
  const st = statSync(path);
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) {
      if (name === 'node_modules' || name === '.git') continue;
      yield* walk(join(path, name));
    }
  } else if (st.isFile()) {
    yield path;
  }
}

export function scanFile(path) {
  // latin1 keeps every byte: ASCII secrets stay greppable inside Hermes bytecode
  // (.hbc), where string literals are stored verbatim.
  const buf = readFileSync(path);
  const out = scanText(buf.toString('latin1'));
  // Hermes stores strings containing non-ASCII characters as UTF-16LE — cover that too.
  if (buf.includes(0)) out.push(...scanText(buf.toString('utf16le')), ...scanText(buf.subarray(1).toString('utf16le')));
  return out;
}

function main(argv) {
  const files = [];
  for (const arg of argv) {
    if (arg === '--git' || arg === '--all') {
      const ls = arg === '--all' ? ['ls-files', '-z', '--cached', '--others', '--exclude-standard'] : ['ls-files', '-z'];
      const listed = execFileSync('git', ls, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      files.push(...listed.split('\0').filter(Boolean));
    } else {
      files.push(...walk(arg));
    }
  }
  if (files.length === 0) {
    console.error('check-secrets: nothing to scan (pass --git, --all and/or paths)');
    return 2;
  }
  let bad = 0;
  for (const f of files) {
    let found;
    try { found = scanFile(f); } catch { continue; }      // deleted-but-tracked, unreadable…
    for (const x of found) {
      bad++;
      console.error(`SECRET  ${f}  [${x.rule}]  ${x.preview}`);
      if (process.env.GITHUB_ACTIONS) console.log(`::error file=${f}::Secret-looking string (${x.rule})`);
    }
  }
  if (bad) {
    console.error(`\ncheck-secrets: ${bad} finding(s) in ${files.length} file(s). ` +
      'Rotate the key NOW if it was ever pushed, then remove it.');
    return 1;
  }
  console.log(`check-secrets: OK — ${files.length} file(s) scanned, no secrets found.`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
