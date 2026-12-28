import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  computeStageDeadlines,
  crawlExperimentalTopics,
  CURRENT_CAPABILITY_SCHEMA_VERSION,
  DEFAULT_MAX_NEG_CACHE_RETRIES,
  isHighPriorityThemeCandidate,
  parseCrawlerCliArgs,
  prioritizeAndPartitionCandidates,
} from '../scripts/crawl-topics.mjs';
import {
  CodeSearchPacer,
  CURRENT_VALIDATOR_VERSION,
} from '../scripts/lib/adaptive-discovery.mjs';
import { fetchAggregatorCandidates } from '../scripts/lib/discovery-sources.mjs';
import {
  batchAuthorExpansion,
  batchHeartbeatStage2A,
  batchInspectStage2B,
  batchNovelStage2A,
  passesNovelStage2ATriage,
} from '../scripts/lib/graphql-batch.mjs';
import { createTarGzBuffer } from '../scripts/lib/tar-stream.mjs';

const __testDir = dirname(fileURLToPath(import.meta.url));
const CATALOG_REPO_ROOT = resolve(__testDir, '..');

const SHA_1 = '1111111111111111111111111111111111111111';
const SHA_2 = '2222222222222222222222222222222222222222';
const SHA_3 = '3333333333333333333333333333333333333333';

function makeJsonResponse(status, body, headersObj = {}) {
  const headers = new Headers(headersObj);
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    async text() {
      return raw;
    },
    async json() {
      return JSON.parse(raw);
    },
  };
}

// ============================================================================
// 1. GraphQL Batch Deadline Enforcement (`scripts/lib/graphql-batch.mjs`)
// ============================================================================

test('graphql-batch runners stop cleanly at deadlineMs and return partial collected results without throwing', async () => {
  // 1) batchHeartbeatStage2A: 3 chunks of 2 -> clock crosses deadline after chunk 1
  let fakeNow = 1_700_000_000_000;
  const hbDeadline = fakeNow + 100;
  const hbRepos = Array.from({ length: 6 }, (_, i) => `hb-owner-${i}/repo-${i}`);
  let hbCalls = 0;

  const hbFetch = async (_url, init) => {
    hbCalls += 1;
    fakeNow += 120; // advance past deadline during first chunk
    const { variables } = JSON.parse(init.body);
    const count = Object.keys(variables).length / 2;
    const data = { rateLimit: { cost: 1, remaining: 4999, resetAt: '2026-12-28T12:00:00Z' } };
    for (let i = 0; i < count; i++) {
      const o = variables[`o${i}`];
      const n = variables[`n${i}`];
      data[`r${i}`] = {
        id: `R_${i}`,
        databaseId: 100 + i,
        name: n,
        nameWithOwner: `${o}/${n}`,
        url: `https://github.com/${o}/${n}`,
        isArchived: false,
        isDisabled: false,
        isTemplate: false,
        isFork: false,
        pushedAt: '2026-12-27T00:00:00Z',
        stargazerCount: 5,
        owner: { login: o, databaseId: 10 + i },
        parent: null,
        defaultBranchRef: { name: 'main', target: { oid: SHA_1, committedDate: '2026-12-27T00:00:00Z' } },
      };
    }
    return makeJsonResponse(200, { data });
  };

  const hbOut = await batchHeartbeatStage2A(hbRepos, {
    batchSize: 2,
    minBatchSize: 1,
    token: 'mock-tok',
    fetchImpl: hbFetch,
    deadlineMs: hbDeadline,
    nowFn: () => fakeNow,
  });

  assert.equal(hbOut.ok, true);
  assert.equal(hbOut.deadlineExceeded, true);
  assert.equal(hbCalls, 1);
  assert.equal(hbOut.requestsMade, 1);
  assert.equal(hbOut.skippedByDeadline, 4);
  assert.equal(hbOut.results.size, 2);
  assert.equal(hbOut.failed.size, 0, 'Deadline-deferred items must NOT be recorded as failed errors');
  assert.equal(hbOut.results.get('hb-owner-0/repo-0').status, 'ok');
  assert.equal(hbOut.results.get('hb-owner-1/repo-1').status, 'ok');
  assert.equal(hbOut.results.get('hb-owner-2/repo-2'), undefined);

  // 2) batchNovelStage2A: 3 chunks of 2 -> clock crosses deadline after chunk 2
  fakeNow = 1_700_000_100_000;
  const novelDeadline = fakeNow + 150;
  const novelRepos = Array.from({ length: 6 }, (_, i) => `nv-owner-${i}/theme-${i}`);
  let novelCalls = 0;

  const novelFetch = async (_url, init) => {
    novelCalls += 1;
    fakeNow += 80; // 2 chunks = 160ms > 150ms
    const { variables } = JSON.parse(init.body);
    const count = Object.keys(variables).length / 2;
    const data = { rateLimit: { cost: 1, remaining: 4998, resetAt: '2026-12-28T12:00:00Z' } };
    for (let i = 0; i < count; i++) {
      const o = variables[`o${i}`];
      const n = variables[`n${i}`];
      data[`r${i}`] = {
        id: `RN_${i}`,
        databaseId: 200 + i,
        name: n,
        nameWithOwner: `${o}/${n}`,
        url: `https://github.com/${o}/${n}`,
        description: 'Native theme',
        isArchived: false,
        isDisabled: false,
        isTemplate: false,
        isFork: false,
        pushedAt: '2026-12-27T00:00:00Z',
        stargazerCount: 3,
        owner: { login: o, databaseId: 20 + i },
        parent: null,
        defaultBranchRef: { name: 'main', target: { oid: SHA_2, committedDate: '2026-12-27T00:00:00Z' } },
        rootManifest: { byteSize: 120 },
        dotManifest: null,
        companion: null,
        rootTree: { entries: [{ name: 'themes', type: 'tree', object: { entries: [{ name: 'dark.json', type: 'blob' }] } }] },
      };
    }
    return makeJsonResponse(200, { data });
  };

  const novelOut = await batchNovelStage2A(novelRepos, {
    batchSize: 2,
    minBatchSize: 1,
    token: 'mock-tok',
    fetchImpl: novelFetch,
    deadlineMs: novelDeadline,
    nowFn: () => fakeNow,
  });

  assert.equal(novelOut.ok, true);
  assert.equal(novelOut.deadlineExceeded, true);
  assert.equal(novelCalls, 2);
  assert.equal(novelOut.skippedByDeadline, 2);
  assert.equal(novelOut.results.size, 4);
  assert.equal(novelOut.failed.size, 0);

  // 3) batchInspectStage2B: pre-expired deadline makes 0 requests cleanly
  let inspectCalls = 0;
  const inspectOut = await batchInspectStage2B(['a/b', 'c/d'], {
    batchSize: 1,
    token: 'mock-tok',
    fetchImpl: async () => {
      inspectCalls += 1;
      return makeJsonResponse(200, { data: {} });
    },
    deadlineMs: fakeNow - 1,
    nowFn: () => fakeNow,
  });
  assert.equal(inspectOut.ok, true);
  assert.equal(inspectOut.deadlineExceeded, true);
  assert.equal(inspectCalls, 0);
  assert.equal(inspectOut.skippedByDeadline, 2);
  assert.equal(inspectOut.results.size, 0);

  // 4) batchAuthorExpansion: stops cleanly at deadline after 1st chunk
  fakeNow = 1_700_000_200_000;
  const authorDeadline = fakeNow + 50;
  let authorCalls = 0;
  const authOut = await batchAuthorExpansion(['dev-a', 'dev-b', 'dev-c', 'dev-d'], {
    batchSize: 2,
    minBatchSize: 1,
    token: 'mock-tok',
    deadlineMs: authorDeadline,
    nowFn: () => fakeNow,
    fetchImpl: async (_url, init) => {
      authorCalls += 1;
      fakeNow += 60;
      const { variables } = JSON.parse(init.body);
      return makeJsonResponse(200, {
        data: {
          rateLimit: { cost: 1, remaining: 4997, resetAt: '2026-12-28T12:00:00Z' },
          u0: {
            login: variables.u0,
            databaseId: 1,
            repositories: {
              nodes: [
                {
                  id: 'RA1',
                  databaseId: 901,
                  name: 'agy-theme-one',
                  nameWithOwner: `${variables.u0}/agy-theme-one`,
                  url: `https://github.com/${variables.u0}/agy-theme-one`,
                  description: 'Theme',
                  isArchived: false,
                  isDisabled: false,
                  isTemplate: false,
                  pushedAt: '2026-12-27T00:00:00Z',
                  stargazerCount: 10,
                  defaultBranchRef: { name: 'main', target: { oid: SHA_3 } },
                  rootManifest: { byteSize: 100 },
                  dotManifest: null,
                  companion: null,
                },
              ],
            },
          },
          u1: { login: variables.u1, databaseId: 2, repositories: { nodes: [] } },
        },
      });
    },
  });
  assert.equal(authOut.ok, true);
  assert.equal(authOut.deadlineExceeded, true);
  assert.equal(authorCalls, 1);
  assert.equal(authOut.skippedByDeadline, 2);
  assert.equal(authOut.candidates.length, 1);
  assert.equal(authOut.candidates[0].fullName, 'dev-a/agy-theme-one');

  // 5) passesNovelStage2ATriage accepts `antigravity-theme` / `antigravity-themes` topic bypass
  const themeTriage = passesNovelStage2ATriage(
    {
      status: 'ok',
      headSha: SHA_1,
      ownerLogin: 'alice',
      name: 'pastel-palette',
      isArchived: false,
      isDisabled: false,
      isTemplate: false,
      hasRootManifest: false,
      hasDotManifest: false,
      hasCompanion: false,
      rootTreeEntries: [{ name: 'themes', type: 'tree', entries: [{ name: 'pastel.json', type: 'blob' }] }],
    },
    { topics: ['antigravity-theme'] },
  );
  assert.equal(themeTriage.pass, true);
  assert.equal(themeTriage.reason, 'agy_plugin_topic');
});

// ============================================================================
// 2. Stage 1 Deadlines: CodeSearchPacer & Channel B Aggregators
// ============================================================================

test('CodeSearchPacer and fetchAggregatorCandidates stop cleanly at deadlineMs without sleeping past budget', async () => {
  let fakeNow = 1_700_000_300_000;
  const sleeps = [];
  const pacer = new CodeSearchPacer({
    minIntervalMs: 6_800,
    maxPagesPerRun: 10,
    deadlineMs: fakeNow + 5_000,
    sleepImpl: async (ms) => {
      sleeps.push(ms);
      fakeNow += ms;
    },
    nowFn: () => fakeNow,
  });

  // First page succeeds immediately (no wait)
  const r1 = await pacer.fetchPage('https://api.github.com/search/code?q=theme', {
    fetchImpl: async () => makeJsonResponse(200, { total_count: 1, items: [] }, { 'x-ratelimit-remaining': '9' }),
  });
  assert.equal(r1.ok, true);

  // Second page requires 6_800ms wait which exceeds remaining 5_000ms -> skips WITHOUT sleeping!
  const r2 = await pacer.fetchPage('https://api.github.com/search/code?q=theme2', {
    fetchImpl: async () => {
      throw new Error('fetchImpl must not be called once wait exceeds deadlineMs');
    },
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.skipped, true);
  assert.equal(r2.reason, 'TIME_BUDGET_EXCEEDED');
  assert.equal(sleeps.length, 0);

  // fetchAggregatorCandidates skips remaining files once deadlineMs is reached
  let aggNow = 1_700_000_400_000;
  const aggDeadline = aggNow + 50;
  const fetchedUrls = [];
  const aggOut = await fetchAggregatorCandidates(
    {
      id: 'test-agg',
      repo: 'alice/awesome-agy',
      kind: 'awesome-list',
      files: ['README.md', 'EXTRA.md'],
    },
    {
      deadlineMs: aggDeadline,
      nowFn: () => aggNow,
      fetchImpl: async (url) => {
        fetchedUrls.push(String(url));
        if (String(url).includes('info/refs')) {
          return new Response(`0032${SHA_1} refs/heads/main\n`, { status: 200 });
        }
        aggNow += 60; // cross deadline after first file
        return new Response('- https://github.com/bob/cool-theme\n', { status: 200 });
      },
    },
  );
  assert.equal(aggOut.deadlineExceeded, true);
  assert.equal(fetchedUrls.some((u) => u.endsWith('/README.md')), true);
  assert.equal(fetchedUrls.some((u) => u.endsWith('/EXTRA.md')), false);
  assert.equal(aggOut.candidates.length, 1);
  assert.equal(aggOut.candidates[0].fullName, 'bob/cool-theme');
});

// ============================================================================
// 3. Stage Deadlines, CLI Args & Candidate Prioritization / Neg-Cache Cap
// ============================================================================

test('computeStageDeadlines & parseCrawlerCliArgs compute 35%/65%/92% caps and parse backfill flags', () => {
  const start = 1_700_000_000_000;
  const budgetMs = 18 * 60_000; // 1,080,000 ms
  const d = computeStageDeadlines(start, budgetMs);
  assert.equal(d.effectiveTimeBudgetMs, budgetMs);
  assert.equal(d.stage1DeadlineMs - start, Math.floor(budgetMs * 0.35));
  assert.equal(d.stage2DeadlineMs - start, Math.floor(budgetMs * 0.65));
  assert.equal(d.stage3DeadlineMs - start, Math.floor(budgetMs * 0.92));
  assert.equal(d.runDeadlineMs - start, budgetMs);
  assert.ok(d.stage1DeadlineMs < d.stage2DeadlineMs && d.stage2DeadlineMs < d.stage3DeadlineMs && d.stage3DeadlineMs < d.runDeadlineMs);

  const unlimited = computeStageDeadlines(start, 0);
  assert.equal(unlimited.stage1DeadlineMs, 0);
  assert.equal(unlimited.stage2DeadlineMs, 0);
  assert.equal(unlimited.stage3DeadlineMs, 0);

  const parsed = parseCrawlerCliArgs([
    '--time-budget-min=18',
    '--backfill-capabilities',
    '--max-neg-cache-retries=175',
    '--max-capability-backfills=50',
  ]);
  assert.equal(parsed.timeBudgetMs, 18 * 60_000);
  assert.equal(parsed.backfillCapabilities, true);
  assert.equal(parsed.maxNegCacheRetries, 175);
  assert.equal(parsed.maxCapabilityBackfills, 50);

  const defaults = parseCrawlerCliArgs([]);
  assert.equal(defaults.backfillCapabilities, false);
  assert.equal(defaults.maxNegCacheRetries, DEFAULT_MAX_NEG_CACHE_RETRIES);
});

test('prioritizeAndPartitionCandidates puts fresh C13-C15 / antigravity-theme repos ahead of old neg-cache retries and caps invalidated retries', () => {
  const nowMs = Date.parse('2026-12-28T10:00:00Z');
  const futureIso = '2027-01-15T00:00:00Z';

  const makeCand = (key, priority, sources, repoMeta = null) => ({
    key,
    fullName: key,
    priority,
    discoverySources: new Set(sources),
    repoMeta,
    explicitSubpaths: new Set(),
    subdirGlobs: new Set(),
    isMonorepo: false,
    maxPlugins: 30,
  });

  // 5 old v3 neg-cache entries from high-priority aggregators + 1 active v4 neg-cache entry +
  // 1 old v3 theme retry + 1 fresh C13 theme + 1 fresh topic:antigravity-theme + 1 fresh normal repo
  const candidates = [
    makeCand('old/neg-1', 20, ['aggregator:a'], { pushed_at: '2026-10-01T00:00:00Z' }),
    makeCand('old/neg-2', 20, ['aggregator:a'], { pushed_at: '2026-12-20T00:00:00Z' }),
    makeCand('old/neg-3', 20, ['aggregator:a'], { pushed_at: '2026-11-01T00:00:00Z' }),
    makeCand('old/neg-4', 30, ['search:Q1'], { pushed_at: '2026-12-25T00:00:00Z' }),
    makeCand('old/active-v4', 20, ['aggregator:a']),
    makeCand('theme/previously-v3-rejected', 12, ['code:C14-theme-palette']),
    makeCand('fresh/normal-plugin', 30, ['search:Q1']),
    makeCand('fresh/c13-kyoto-theme', 12, ['code:C13-theme-seeds']),
    makeCand('fresh/topic-theme', 30, ['search:Q1'], { name: 'zen-palette', topics: ['antigravity-theme'] }),
  ];

  const negCacheEntries = {
    'old/neg-1': { reason: 'ERR_MISSING_PLUGIN_JSON', validatorVersion: 3, nextProbeAt: futureIso },
    'old/neg-2': { reason: 'ERR_MISSING_PLUGIN_JSON', validatorVersion: 3, nextProbeAt: futureIso },
    'old/neg-3': { reason: 'ERR_NOT_ANTIGRAVITY_PLUGIN', validatorVersion: 3, nextProbeAt: futureIso },
    'old/neg-4': { reason: 'ERR_NOT_ANTIGRAVITY_PLUGIN', validatorVersion: 0, nextProbeAt: futureIso },
    'old/active-v4': { reason: 'ERR_MISSING_PLUGIN_JSON', validatorVersion: CURRENT_VALIDATOR_VERSION, nextProbeAt: futureIso },
    'theme/previously-v3-rejected': { reason: 'ERR_NOT_ANTIGRAVITY_PLUGIN', validatorVersion: 3, nextProbeAt: futureIso },
  };

  assert.equal(isHighPriorityThemeCandidate(candidates[7]), true);
  assert.equal(isHighPriorityThemeCandidate(candidates[8]), true);
  assert.equal(isHighPriorityThemeCandidate(candidates[6]), false);

  const part = prioritizeAndPartitionCandidates(candidates, {
    cachedByRepoKey: new Map(),
    negCacheEntries,
    nowMs,
    maxNegCacheRetries: 2, // 1 slot for v3 theme retry + 1 slot for top general v3 retry
  });

  // Active v4 backoff entry is skipped cleanly
  assert.deepEqual(
    part.skippedNegCacheCandidates.map((c) => c.key),
    ['old/active-v4'],
  );

  // Novel Stage-2A order: fresh C13 & topic themes -> fresh normal -> v3 theme retry -> capped top general v3 retry (most recently pushed priority 20: old/neg-2)
  assert.deepEqual(
    part.novelStage2AQueue.map((c) => c.key),
    [
      'fresh/c13-kyoto-theme',
      'fresh/topic-theme',
      'fresh/normal-plugin',
      'theme/previously-v3-rejected',
      'old/neg-2',
    ],
  );

  // Remaining 3 old invalidated neg-cache entries are cleanly deferred for next 6h run!
  assert.equal(part.deferredNegCacheCandidates.length, 3);
  assert.ok(part.deferredNegCacheKeys.has('old/neg-1'));
  assert.ok(part.deferredNegCacheKeys.has('old/neg-3'));
  assert.ok(part.deferredNegCacheKeys.has('old/neg-4'));
});

// ============================================================================
// 4. End-to-End Prioritization, Monotonic Neg-Cache Drain & Track-2 Cap Backfill
// ============================================================================

test('crawlExperimentalTopics prioritizes fresh C13 native themes over neg-cache flood, drains retries monotonically, and runs budget-safe Track-2 capability backfill', async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'agy-deadline-e2e-'));
  try {
    mkdirSync(join(tmpRoot, 'data'), { recursive: true });
    mkdirSync(join(tmpRoot, 'state'), { recursive: true });
    writeFileSync(join(tmpRoot, 'data', 'aggregators.json'), JSON.stringify({ schemaVersion: 1, aggregators: [] }));
    writeFileSync(join(tmpRoot, 'state', 'ledger.json'), JSON.stringify({ schemaVersion: 1, entries: {} }));

    const nowMs = Date.parse('2026-12-28T10:00:00Z');
    const futureIso = '2027-02-01T00:00:00Z';

    // Seed 1 cached Track-2 v1 plugin (hooks.json without local-hooks yet + no capabilitySchemaVersion)
    // and 1 unreachable cached Track-2 v1 plugin (to verify failed backfill NEVER evicts!)
    const hooksV1Tar = createTarGzBuffer({
      'plugin.json': JSON.stringify({
        name: 'guard-hooks',
        displayName: 'Guard Hooks',
        version: '1.0.0',
        description: 'Antigravity lifecycle guard hooks.',
      }),
      'hooks.json': JSON.stringify({
        hooks: {
          SessionStart: [{ command: 'node', args: ['scripts/guard.mjs'] }],
        },
      }),
      'scripts/guard.mjs': 'process.exit(0);\n',
    });

    const themeTar = createTarGzBuffer({
      'plugin.json': JSON.stringify({
        $schema: 'https://antigravity.google/schemas/v1/plugin.json',
        name: 'sakura-night-theme',
        displayName: 'Sakura Night',
        version: '1.0.0',
        description: 'Native dark theme for Google Antigravity.',
      }),
      'themes/sakura-dark.json': JSON.stringify({
        id: 'sakura-dark',
        label: 'Sakura Night',
        mode: 'dark',
        seeds: { background: '#140f1a', foreground: '#f5e9f7', primary: '#f472b6', card: '#1f1729' },
      }),
    });

    writeFileSync(
      join(tmpRoot, 'state', 'unverified-cache.json'),
      JSON.stringify({
        schemaVersion: 2,
        plugins: [
          {
            id: 'alice__guard-hooks',
            canonicalName: 'guard-hooks',
            scopedName: 'alice--guard-hooks',
            forceScopedInstall: true,
            displayName: 'Guard Hooks',
            description: { zh: '钩子守护', en: 'Antigravity lifecycle guard hooks.' },
            version: '1.0.0',
            gitTag: 'v1.0.0',
            commitSha: SHA_1,
            repository: {
              url: 'https://github.com/alice/guard-hooks',
              repositoryId: 9101,
              ownerId: 911,
              stars: 25,
              pluginRoot: '.',
              pushedAt: '2026-12-01T00:00:00Z',
            },
            distribution: {
              tarballUrl: `https://github.com/alice/guard-hooks/archive/${SHA_1}.tar.gz`,
              sha256: 'a'.repeat(64),
              sizeBytes: hooksV1Tar.length,
              npmMirrorPkg: null,
              preservePaths: [],
            },
            media: { iconUrl: null, screenshots: [] },
            taxonomy: { categories: ['developer-tools'], tags: ['hooks'], platforms: ['win32', 'darwin', 'linux'] },
            capabilities: { badges: ['lifecycle-hooks'], hookEvents: ['SessionStart'], reviewReasons: [] },
            updatedAt: '2026-12-01T00:00:00Z',
          },
          {
            id: 'bob__unreachable-cached',
            canonicalName: 'unreachable-cached',
            scopedName: 'bob--unreachable-cached',
            forceScopedInstall: true,
            displayName: 'Unreachable Cached',
            description: { zh: '缓存插件', en: 'Cached plugin with broken backfill download.' },
            version: '1.0.0',
            gitTag: 'v1.0.0',
            commitSha: SHA_2,
            repository: {
              url: 'https://github.com/bob/unreachable-cached',
              repositoryId: 9102,
              ownerId: 912,
              stars: 5,
              pluginRoot: '.',
              pushedAt: '2026-06-01T00:00:00Z',
            },
            distribution: {
              tarballUrl: `https://github.com/bob/unreachable-cached/archive/${SHA_2}.tar.gz`,
              sha256: 'b'.repeat(64),
              sizeBytes: 1024,
              npmMirrorPkg: null,
              preservePaths: [],
            },
            media: { iconUrl: null, screenshots: [] },
            taxonomy: { categories: ['productivity'], tags: ['workflow'], platforms: ['win32', 'darwin', 'linux'] },
            capabilities: { badges: ['declarative-only'], reviewReasons: [] },
            updatedAt: '2026-06-01T00:00:00Z',
          },
        ],
        readmeMeta: {},
      }),
    );

    // Seed 4 invalidated neg-cache entries (validatorVersion: 3)
    writeFileSync(
      join(tmpRoot, 'state', 'crawl-negative-cache.json'),
      JSON.stringify({
        schemaVersion: 2,
        entries: {
          'old/noise-1': { reason: 'ERR_MISSING_PLUGIN_JSON', validatorVersion: 3, nextProbeAt: futureIso, pushedAt: '2026-12-20T00:00:00Z' },
          'old/noise-2': { reason: 'ERR_MISSING_PLUGIN_JSON', validatorVersion: 3, nextProbeAt: futureIso, pushedAt: '2026-12-19T00:00:00Z' },
          'old/noise-3': { reason: 'ERR_MISSING_PLUGIN_JSON', validatorVersion: 3, nextProbeAt: futureIso, pushedAt: '2026-12-18T00:00:00Z' },
          'old/noise-4': { reason: 'ERR_MISSING_PLUGIN_JSON', validatorVersion: 3, nextProbeAt: futureIso, pushedAt: '2026-12-17T00:00:00Z' },
        },
      }),
    );

    const seenNovelOrder = [];
    let guardBackfillDownloads = 0;

    const mockFetch = async (url, init = {}) => {
      const s = String(url);
      if (s === 'https://api.github.com/graphql') {
        const body = JSON.parse(init.body || '{}');
        const q = String(body.query || '');
        const vars = body.variables || {};
        const data = { rateLimit: { cost: 1, remaining: 4990, resetAt: '2026-12-28T12:00:00Z' } };

        if (q.includes('Stage2AHeartbeat')) {
          for (let i = 0; vars[`o${i}`]; i++) {
            const full = `${vars[`o${i}`]}/${vars[`n${i}`]}`.toLowerCase();
            data[`r${i}`] = {
              id: `RH_${i}`,
              databaseId: full === 'alice/guard-hooks' ? 9101 : 9102,
              name: vars[`n${i}`],
              nameWithOwner: `${vars[`o${i}`]}/${vars[`n${i}`]}`,
              url: `https://github.com/${vars[`o${i}`]}/${vars[`n${i}`]}`,
              isArchived: false,
              isDisabled: false,
              isTemplate: false,
              isFork: false,
              pushedAt: '2026-12-01T00:00:00Z',
              stargazerCount: 25,
              owner: { login: vars[`o${i}`], databaseId: 911 },
              defaultBranchRef: { name: 'main', target: { oid: full === 'alice/guard-hooks' ? SHA_1 : SHA_2, committedDate: '2026-12-01T00:00:00Z' } },
            };
          }
        } else if (q.includes('Stage2ANovel')) {
          for (let i = 0; vars[`o${i}`]; i++) {
            const full = `${vars[`o${i}`]}/${vars[`n${i}`]}`.toLowerCase();
            seenNovelOrder.push(full);
            const isTheme = full === 'carol/sakura-night-theme';
            data[`r${i}`] = {
              id: `RN_${i}`,
              databaseId: isTheme ? 9200 : 9300 + i,
              name: vars[`n${i}`],
              nameWithOwner: `${vars[`o${i}`]}/${vars[`n${i}`]}`,
              url: `https://github.com/${vars[`o${i}`]}/${vars[`n${i}`]}`,
              description: isTheme ? 'Native theme' : 'Noise repo',
              isArchived: false,
              isDisabled: false,
              isTemplate: false,
              isFork: false,
              pushedAt: '2026-12-27T00:00:00Z',
              stargazerCount: isTheme ? 18 : 0,
              owner: { login: vars[`o${i}`], databaseId: 920 + i },
              defaultBranchRef: { name: 'main', target: { oid: SHA_3, committedDate: '2026-12-27T00:00:00Z' } },
              rootManifest: isTheme ? { byteSize: 180 } : null,
              dotManifest: null,
              companion: null,
              rootTree: {
                entries: isTheme
                  ? [{ name: 'themes', type: 'tree', object: { entries: [{ name: 'sakura-dark.json', type: 'blob' }] } }]
                  : [{ name: 'src', type: 'tree', object: { entries: [{ name: 'index.js', type: 'blob' }] } }],
              },
            };
          }
        } else if (q.includes('Stage2BInspect')) {
          for (let i = 0; vars[`o${i}`]; i++) {
            data[`r${i}`] = {
              id: 'RB_theme',
              databaseId: 9200,
              name: 'sakura-night-theme',
              nameWithOwner: 'carol/sakura-night-theme',
              url: 'https://github.com/carol/sakura-night-theme',
              description: 'Native dark theme for Google Antigravity.',
              isArchived: false,
              isDisabled: false,
              isTemplate: false,
              isFork: false,
              pushedAt: '2026-12-27T00:00:00Z',
              stargazerCount: 18,
              licenseInfo: { spdxId: 'MIT' },
              owner: { login: 'carol', databaseId: 920 },
              parent: null,
              repositoryTopics: { nodes: [{ topic: { name: 'antigravity-theme' } }] },
              releases: { nodes: [] },
              refs: { nodes: [] },
              defaultBranchRef: { name: 'main', target: { oid: SHA_3, committedDate: '2026-12-27T00:00:00Z' } },
              rootManifest: null,
              dotManifest: null,
              companion: null,
            };
          }
        } else if (q.includes('AuthorSnowballExpansion')) {
          for (let i = 0; vars[`u${i}`]; i++) {
            data[`u${i}`] = { login: vars[`u${i}`], databaseId: 911, repositories: { nodes: [] } };
          }
        }
        return new Response(JSON.stringify({ data }), { status: 200 });
      }

      if (s.startsWith('https://api.github.com/search/repositories')) {
        if (s.includes('topic%3Aantigravity-plugin%20')) {
          return new Response(
            JSON.stringify({
              total_count: 4,
              items: [
                { full_name: 'old/noise-1', name: 'noise-1', owner: { login: 'old', id: 1 }, id: 101, pushed_at: '2026-12-20T00:00:00Z' },
                { full_name: 'old/noise-2', name: 'noise-2', owner: { login: 'old', id: 1 }, id: 102, pushed_at: '2026-12-19T00:00:00Z' },
                { full_name: 'old/noise-3', name: 'noise-3', owner: { login: 'old', id: 1 }, id: 103, pushed_at: '2026-12-18T00:00:00Z' },
                { full_name: 'old/noise-4', name: 'noise-4', owner: { login: 'old', id: 1 }, id: 104, pushed_at: '2026-12-17T00:00:00Z' },
              ],
            }),
            { status: 200, headers: { 'x-ratelimit-remaining': '25' } },
          );
        }
        return new Response(JSON.stringify({ total_count: 0, items: [] }), {
          status: 200,
          headers: { 'x-ratelimit-remaining': '25' },
        });
      }

      if (s.startsWith('https://api.github.com/search/code')) {
        if (s.includes('path%3Athemes') && s.includes('wallpapers')) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              items: [{ path: 'themes/sakura-dark.json', repository: { full_name: 'carol/sakura-night-theme' } }],
            }),
            { status: 200, headers: { 'x-ratelimit-remaining': '9' } },
          );
        }
        return new Response(JSON.stringify({ total_count: 0, items: [] }), {
          status: 200,
          headers: { 'x-ratelimit-remaining': '9' },
        });
      }

      if (s.startsWith('https://registry.npmjs.org/-/v1/search')) {
        return new Response(JSON.stringify({ objects: [] }), { status: 200 });
      }

      if (s === `https://github.com/carol/sakura-night-theme/archive/${SHA_3}.tar.gz`) {
        return new Response(themeTar, { status: 200 });
      }
      if (s === `https://github.com/alice/guard-hooks/archive/${SHA_1}.tar.gz`) {
        guardBackfillDownloads += 1;
        return new Response(hooksV1Tar, { status: 200 });
      }
      if (s === `https://github.com/bob/unreachable-cached/archive/${SHA_2}.tar.gz`) {
        return new Response('Internal Server Error', { status: 500 });
      }
      return new Response('Not Found', { status: 404 });
    };

    // Run 1: cap invalidated neg-cache retries at 2 + enable capability backfill
    const run1 = await crawlExperimentalTopics({
      repoRoot: tmpRoot,
      enableSearch: true,
      enableAggregators: false,
      token: 'mock-pat',
      fetchImpl: mockFetch,
      nowMs,
      searchDelayMs: 0,
      codeSearchDelayMs: 0,
      repoSearchPoolBudget: 12,
      codeSearchPoolBudget: 10,
      maxNegCacheRetries: 2,
      backfillCapabilities: true,
    });

    // Fresh C13 theme MUST appear FIRST in Stage 2A-Novel ahead of old neg-cache retries!
    assert.equal(seenNovelOrder[0], 'carol/sakura-night-theme');
    assert.deepEqual(seenNovelOrder.slice(1), ['old/noise-1', 'old/noise-2']);
    assert.equal(run1.skipped.NEG_CACHE_RETRY_CAPPED, 2);
    assert.equal(run1.nativeThemes, 1);
    assert.equal(run1.capabilityBackfilled, 1);
    assert.equal(guardBackfillDownloads, 1);

    const cache1 = JSON.parse(readFileSync(join(tmpRoot, 'state', 'unverified-cache.json'), 'utf8'));
    const sakura = cache1.plugins.find((p) => p.id === 'carol__sakura-night-theme');
    assert.ok(sakura, 'Fresh C13 native theme must be ingested');
    assert.equal(sakura.capabilitySchemaVersion, CURRENT_CAPABILITY_SCHEMA_VERSION);
    assert.ok(sakura.capabilities.badges.includes('native-theme'));
    assert.equal(sakura.taxonomy.categories[0], 'ui-themes');

    const guard = cache1.plugins.find((p) => p.id === 'alice__guard-hooks');
    assert.equal(guard.capabilitySchemaVersion, CURRENT_CAPABILITY_SCHEMA_VERSION);
    assert.deepEqual(guard.capabilities.reviewReasons, ['local-hooks']);

    // Broken backfill download NEVER evicts cached entry!
    const unreachable = cache1.plugins.find((p) => p.id === 'bob__unreachable-cached');
    assert.ok(unreachable, 'Failed capability backfill download must preserve cached entry');

    // Monotonic neg-cache drain check: noise-1 & noise-2 updated to validatorVersion 4; noise-3 & noise-4 untouched at v3!
    const neg1 = JSON.parse(readFileSync(join(tmpRoot, 'state', 'crawl-negative-cache.json'), 'utf8'));
    assert.equal(neg1.entries['old/noise-1'].validatorVersion, CURRENT_VALIDATOR_VERSION);
    assert.equal(neg1.entries['old/noise-2'].validatorVersion, CURRENT_VALIDATOR_VERSION);
    assert.equal(neg1.entries['old/noise-3'].validatorVersion, 3);
    assert.equal(neg1.entries['old/noise-4'].validatorVersion, 3);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. `.github/workflows/crawl-topics.yml` Workflow Contract
// ============================================================================

test('crawl-topics.yml enforces timeout-minutes: 35, workflow_dispatch inputs, default 18m budget, and pure LF', () => {
  const wfPath = join(CATALOG_REPO_ROOT, '.github', 'workflows', 'crawl-topics.yml');
  const raw = readFileSync(wfPath, 'utf8');

  // Pure LF, 0 BOM
  assert.equal(raw.includes('\r'), false, 'crawl-topics.yml must use pure LF');
  assert.notEqual(raw.charCodeAt(0), 0xfeff, 'crawl-topics.yml must not have UTF-8 BOM');

  // Timeout raised to 35 minutes
  assert.match(raw, /timeout-minutes:\s*35\b/, 'crawl-topics.yml must declare timeout-minutes: 35');

  // workflow_dispatch inputs: time_budget_min (string, default '18') & backfill_capabilities (boolean, default false)
  assert.ok(raw.includes('workflow_dispatch:'));
  assert.match(raw, /time_budget_min:[\s\S]*?default:\s*'18'[\s\S]*?type:\s*string/);
  assert.match(raw, /backfill_capabilities:[\s\S]*?default:\s*false[\s\S]*?type:\s*boolean/);

  // Safe env-var wiring into crawl-topics.mjs (no raw ${{ inputs.* }} interpolation inside run:)
  assert.ok(raw.includes("TIME_BUDGET_MIN: ${{ inputs.time_budget_min || '18' }}"));
  assert.ok(raw.includes('BACKFILL_CAPABILITIES: ${{ inputs.backfill_capabilities }}'));
  assert.ok(raw.includes('--time-budget-min=${BUDGET}'));
  assert.ok(raw.includes('--backfill-capabilities'));
  assert.ok(raw.includes('node scripts/crawl-topics.mjs $CRAWL_ARGS'));
});
