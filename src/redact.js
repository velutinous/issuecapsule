// Redaction pipeline. Detectors find likely secrets and personal data; a Redactor
// replaces each distinct value with a stable placeholder such as
// [REDACTED:jwt#1], so the same value always gets the same placeholder inside one
// capsule and reviewers can still follow it across files. Automated redaction is
// imperfect: it reduces risk, it does not remove the need to review.
import os from 'node:os';

export const RULES_VERSION = 3;

function luhn(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/**
 * Each detector: kind, severity (high = credential, medium = personal data), regex
 * with the sensitive part in group `v` (or the whole match), optional check.
 */
export const DETECTORS = [
  { kind: 'private-key', severity: 'high', re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g },
  { kind: 'aws-access-key-id', severity: 'high', re: /\b(?<v>(?:AKIA|ASIA)[0-9A-Z]{16})\b/g },
  { kind: 'aws-secret-key', severity: 'high', re: /aws_?secret_?access_?key["'\s:=]+(?<v>[A-Za-z0-9/+=]{40})/gi },
  { kind: 'github-token', severity: 'high', re: /\b(?<v>(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255}))\b/g },
  { kind: 'anthropic-key', severity: 'high', re: /\b(?<v>sk-ant-[A-Za-z0-9_-]{20,})/g },
  { kind: 'openai-key', severity: 'high', re: /\b(?<v>sk-(?:proj-)?[A-Za-z0-9_-]{32,})/g },
  { kind: 'stripe-key', severity: 'high', re: /\b(?<v>(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,})/g },
  { kind: 'slack-token', severity: 'high', re: /\b(?<v>xox[abposr]-[A-Za-z0-9-]{10,})/g },
  { kind: 'google-api-key', severity: 'high', re: /\b(?<v>AIza[0-9A-Za-z_-]{35})/g },
  { kind: 'npm-token', severity: 'high', re: /\b(?<v>npm_[A-Za-z0-9]{36})\b/g },
  { kind: 'jwt', severity: 'high', re: /\b(?<v>eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g },
  { kind: 'bearer-token', severity: 'high', re: /\bBearer\s+(?<v>[A-Za-z0-9._~+/-]{12,}=*)/g },
  { kind: 'url-credentials', severity: 'high', re: /\b[a-z][a-z0-9+.-]*:\/\/(?<v>[^\s:/@]+:[^\s/@]+)@/gi },
  {
    kind: 'secret-assignment', severity: 'high',
    re: /\b[A-Za-z0-9_-]*(?:api[_-]?key|secret|token|passwd|password|pwd|auth)[A-Za-z0-9_-]*["']?\s*[:=]\s*["']?(?<v>[^\s"',;&]{8,})/gi,
    // Skip code references (process.env.X, demoToken, config.apiKey): real secrets
    // almost always contain digits or are long random strings.
    check: (v) => !/^(?:process\.env|import\.meta|true|false|null|undefined|\[REDACTED)/i.test(v) && !/^<[A-Z_]+>$/.test(v)
      && !(/^[A-Za-z_$][A-Za-z_$.]*[)\]}]?$/.test(v) && v.length < 24),
  },
  { kind: 'email', severity: 'medium', re: /\b(?<v>[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g },
  {
    kind: 'card-number', severity: 'medium', re: /\b(?<v>(?:\d[ -]?){12,18}\d)\b/g,
    check: (v) => { const d = v.replace(/[ -]/g, ''); return d.length >= 13 && d.length <= 19 && luhn(d); },
  },
];

const PLACEHOLDER_RE = /\[REDACTED:[a-z0-9-]+#\d+\]/;

export class Redactor {
  /**
   * @param {{projectDir?: string, literals?: Array<{value: string, label: string}>, home?: string}} [opts]
   */
  constructor(opts = {}) {
    this.projectDir = opts.projectDir;
    this.home = opts.home ?? os.homedir();
    /** @type {Map<string, {placeholder: string, kind: string, occurrences: number}>} */
    this.values = new Map();
    this.counters = new Map();
    this.literals = (opts.literals || [])
      .filter((l) => typeof l.value === 'string' && l.value.length >= 6)
      .sort((a, b) => b.value.length - a.value.length);
  }

  placeholderFor(value, kind) {
    let entry = this.values.get(value);
    if (!entry) {
      const n = (this.counters.get(kind) || 0) + 1;
      this.counters.set(kind, n);
      entry = { placeholder: `[REDACTED:${kind}#${n}]`, kind, occurrences: 0 };
      this.values.set(value, entry);
    }
    entry.occurrences++;
    return entry.placeholder;
  }

  /** Redact a string. Returns the redacted string. */
  text(input) {
    if (input === null || input === undefined) return input;
    let s = String(input);
    // 1. Known secret values (from env files / configured env vars) first: exact matches.
    for (const lit of this.literals) {
      if (s.includes(lit.value)) s = s.split(lit.value).join(this.placeholderFor(lit.value, lit.label));
    }
    // 2. Pattern detectors.
    for (const d of DETECTORS) {
      s = s.replace(d.re, (...args) => {
        const match = args[0];
        const groups = args[args.length - 1];
        const v = (groups && typeof groups === 'object' && groups.v) || match;
        if (PLACEHOLDER_RE.test(v)) return match;
        if (d.check && !d.check(v)) return match;
        return match.replace(v, this.placeholderFor(v, d.kind));
      });
    }
    // 3. Local paths: unnumbered placeholders, they identify the machine, not a secret.
    if (this.projectDir && this.projectDir.length > 1) s = s.split(this.projectDir).join('<PROJECT>');
    if (this.home && this.home.length > 1) s = s.split(this.home).join('<HOME>');
    s = s.replace(/\/(?:home|Users)\/[^/\s"'<>]+/g, '<HOME>').replace(/[A-Z]:\\Users\\[^\\\s"'<>]+/gi, '<HOME>');
    return s;
  }

  /** Deep-redact every string inside a JSON-like value. */
  value(v) {
    if (typeof v === 'string') return this.text(v);
    if (Array.isArray(v)) return v.map((x) => this.value(x));
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = this.value(x);
      return out;
    }
    return v;
  }

  summary() {
    return [...this.values.values()].map(({ placeholder, kind, occurrences }) => ({ placeholder, kind, occurrences }));
  }
}

/**
 * Scan text for sensitive content without changing it. Used for the export preview.
 * Returns findings with a masked excerpt only (the value itself is never echoed).
 */
export function scanText(text, { literals = [] } = {}) {
  const findings = [];
  const lines = String(text).split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const lit of literals) {
      if (lit.value && lit.value.length >= 6 && line.includes(lit.value)) {
        findings.push({ line: i + 1, kind: lit.label, severity: 'high', excerpt: mask(line, lit.value) });
      }
    }
    for (const d of DETECTORS) {
      d.re.lastIndex = 0;
      let m;
      while ((m = d.re.exec(line))) {
        const v = (m.groups && m.groups.v) || m[0];
        if (d.check && !d.check(v)) continue;
        findings.push({ line: i + 1, kind: d.kind, severity: d.severity, excerpt: mask(line, v) });
        if (m[0].length === 0) d.re.lastIndex++;
      }
    }
  });
  // private keys span lines
  if (/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text) && !findings.some((f) => f.kind === 'private-key')) {
    findings.push({ line: lines.findIndex((l) => l.includes('PRIVATE KEY-----')) + 1, kind: 'private-key', severity: 'high', excerpt: '-----BEGIN … PRIVATE KEY----- [masked]' });
  }
  return findings;
}

function mask(line, value) {
  const shown = value.length > 8 ? `${value.slice(0, 3)}…${'•'.repeat(6)}` : '•'.repeat(6);
  const out = line.split(value).join(shown);
  return out.length > 160 ? `${out.slice(0, 157)}…` : out;
}

/** Parse a dotenv-style file into {name: value} (no expansion, no evaluation). */
export function parseDotenv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const SECRETISH_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE|API_?KEY|ACCESS_?KEY|CREDENTIAL|SESSION|COOKIE|AUTH|DSN|DATABASE_URL|CONN)/i;

/** Values worth redacting verbatim: secret-looking env vars and anything in .env files. */
export function literalsFromEnv(env = process.env, dotenvFiles = {}) {
  const lits = [];
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && v.length >= 8 && SECRETISH_NAME.test(k) && v !== 'proxy-injected') lits.push({ value: v, label: 'env-secret' });
  }
  for (const vars of Object.values(dotenvFiles)) {
    for (const v of Object.values(vars)) if (typeof v === 'string' && v.length >= 8) lits.push({ value: v, label: 'env-file-value' });
  }
  return lits;
}
