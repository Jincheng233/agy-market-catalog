#!/usr/bin/env node
// Syncs `OFFICIAL_MARKETPLACE_SLUGS` in `scripts/lib/constants.mjs` from the official
// Antigravity Marketplace documentation (`https://antigravity.google/docs/marketplace.md`
// or a local markdown file via `--from-file <path>`).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

export const OFFICIAL_MARKETPLACE_DOCS_URL = 'https://antigravity.google/docs/marketplace.md';

const MARKETPLACE_PLUGIN_DEEP_LINK_RE =
  /antigravity:\/\/customizations\/marketplaces\/antigravity-plugins-(?:official|partners)\/plugins\/([A-Za-z0-9][A-Za-z0-9_-]*)/gi;

const VALID_SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const IGNORED_PLACEHOLDER_SLUGS = new Set(['http', 'https', 'plugin-name', 'slug']);

const CONSTANTS_SET_RE = /export const OFFICIAL_MARKETPLACE_SLUGS = new Set\(\[[\s\S]*?\]\);/;

/**
 * Extracts all unique official & partner plugin slugs from Antigravity `marketplace.md`.
 * Strictly matches `antigravity://customizations/marketplaces/antigravity-plugins-(official|partners)/plugins/<slug>`
 * deep links so CLI example lines (e.g. `agy plugin install https://github.com/...`) never leak junk slugs.
 */
export function extractOfficialMarketplaceSlugs(markdownText) {
  const text = String(markdownText || '');
  const slugs = new Set();
  const re = new RegExp(MARKETPLACE_PLUGIN_DEEP_LINK_RE.source, MARKETPLACE_PLUGIN_DEEP_LINK_RE.flags);
  let match;
  while ((match = re.exec(text)) !== null) {
    const slug = String(match[1] || '').trim().toLowerCase();
    if (!slug || IGNORED_PLACEHOLDER_SLUGS.has(slug)) continue;
    if (!VALID_SLUG_RE.test(slug)) continue;
    slugs.add(slug);
  }
  return [...slugs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function extractCurrentSlugsFromConstants(constantsSource) {
  const m = CONSTANTS_SET_RE.exec(String(constantsSource || ''));
  if (!m) {
    throw new Error('ERR_CONSTANTS_SLUGS_BLOCK_NOT_FOUND: Could not locate OFFICIAL_MARKETPLACE_SLUGS in constants.mjs');
  }
  const slugs = [];
  const itemRe = /'([^']+)'/g;
  let im;
  while ((im = itemRe.exec(m[0])) !== null) {
    slugs.push(im[1]);
  }
  return slugs;
}

export function formatOfficialSlugsBlock(slugs = []) {
  const sorted = [...new Set(slugs.map((s) => String(s).trim().toLowerCase()).filter(Boolean))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const lines = sorted.map((s) => `  '${s}',`);
  return `export const OFFICIAL_MARKETPLACE_SLUGS = new Set([\n${lines.join('\n')}\n]);`;
}

export function replaceOfficialSlugsInConstants(constantsSource, slugs) {
  const normalized = String(constantsSource || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!CONSTANTS_SET_RE.test(normalized)) {
    throw new Error('ERR_CONSTANTS_SLUGS_BLOCK_NOT_FOUND: Could not locate OFFICIAL_MARKETPLACE_SLUGS in constants.mjs');
  }
  const prevSlugs = extractCurrentSlugsFromConstants(normalized);
  const prevSet = new Set(prevSlugs);
  const nextSlugs = [...new Set(slugs.map((s) => String(s).trim().toLowerCase()).filter(Boolean))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const nextSet = new Set(nextSlugs);

  const added = nextSlugs.filter((s) => !prevSet.has(s));
  const removed = prevSlugs.filter((s) => !nextSet.has(s));
  const nextBlock = formatOfficialSlugsBlock(nextSlugs);
  const nextContent = normalized.replace(CONSTANTS_SET_RE, nextBlock);

  return {
    changed: nextContent !== normalized,
    content: nextContent,
    previousCount: prevSlugs.length,
    count: nextSlugs.length,
    added,
    removed,
  };
}

export async function syncOfficialSlugs({
  repoRoot = REPO_ROOT,
  constantsFile = '',
  fromFile = '',
  url = OFFICIAL_MARKETPLACE_DOCS_URL,
  check = false,
  write = false,
  fetchImpl = fetch,
} = {}) {
  const targetConstantsPath = constantsFile
    ? resolve(constantsFile)
    : resolve(repoRoot, 'scripts', 'lib', 'constants.mjs');

  let markdown = '';
  if (fromFile) {
    markdown = readFileSync(resolve(fromFile), 'utf8');
  } else {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'text/markdown, text/plain;q=0.9, */*;q=0.8',
        'User-Agent': 'agy-market-catalog-slug-sync/1.0',
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      throw new Error(`ERR_FETCH_MARKETPLACE_DOCS: HTTP ${res.status} fetching ${url}`);
    }
    markdown = await res.text();
  }

  const slugs = extractOfficialMarketplaceSlugs(markdown);
  if (slugs.length === 0) {
    throw new Error('ERR_NO_SLUGS_EXTRACTED: Found 0 official marketplace slugs in source markdown');
  }

  const rawConstants = readFileSync(targetConstantsPath, 'utf8');
  const hadCrlfOrBom = rawConstants.includes('\r') || rawConstants.charCodeAt(0) === 0xfeff;
  const replaced = replaceOfficialSlugsInConstants(rawConstants, slugs);

  let status = 'in_sync';
  if (write && (replaced.changed || hadCrlfOrBom)) {
    writeFileSync(targetConstantsPath, replaced.content, 'utf8');
    status = 'updated';
  } else if (replaced.changed) {
    status = 'out_of_sync';
  }

  return {
    ok: !(check && replaced.changed),
    status,
    constantsPath: targetConstantsPath,
    count: replaced.count,
    previousCount: replaced.previousCount,
    added: replaced.added,
    removed: replaced.removed,
    changed: replaced.changed,
    slugs,
  };
}

export function parseSyncSlugsCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    fromFile: '',
    url: OFFICIAL_MARKETPLACE_DOCS_URL,
    constantsFile: '',
    check: false,
    write: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--from-file' && i + 1 < argv.length) {
      opts.fromFile = argv[++i];
    } else if (arg.startsWith('--from-file=')) {
      opts.fromFile = arg.slice('--from-file='.length);
    } else if (arg === '--url' && i + 1 < argv.length) {
      opts.url = argv[++i];
    } else if (arg.startsWith('--url=')) {
      opts.url = arg.slice('--url='.length);
    } else if (arg === '--constants-file' && i + 1 < argv.length) {
      opts.constantsFile = argv[++i];
    } else if (arg.startsWith('--constants-file=')) {
      opts.constantsFile = arg.slice('--constants-file='.length);
    } else if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--write') {
      opts.write = true;
    }
  }
  if (!opts.check && !opts.write) {
    opts.check = true;
  }
  return opts;
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] || '')).href) {
  const opts = parseSyncSlugsCliArgs(process.argv.slice(2));
  const result = await syncOfficialSlugs(opts);
  console.log(
    `[sync-official-slugs] status=${result.status} count=${result.count} added=${result.added.length} removed=${result.removed.length}`,
  );
  if (result.added.length > 0) {
    console.log(`[sync-official-slugs] added: ${result.added.join(', ')}`);
  }
  if (result.removed.length > 0) {
    console.log(`[sync-official-slugs] removed: ${result.removed.join(', ')}`);
  }
  if (!result.ok) {
    console.error('[sync-official-slugs] OFFICIAL_MARKETPLACE_SLUGS is out of sync; run with --write to update.');
    process.exit(1);
  }
}
