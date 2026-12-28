import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { evaluateSubmission } from '../scripts/check-submission.mjs';
import {
  CURRENT_VALIDATOR_VERSION,
  VALIDATED_CODE_SEARCH_QUERIES,
  validateCodeSearchQuery,
} from '../scripts/lib/adaptive-discovery.mjs';
import {
  pruneNestedCandidateRoots,
  scoreAntigravityAuthenticity,
} from '../scripts/lib/authenticity-scorer.mjs';
import {
  BUILTIN_SKILLS,
  MAX_THEME_FILE_BYTES,
  MAX_THEME_RASTER_WALLPAPER_BYTES,
  MAX_THEME_SVG_WALLPAPER_BYTES,
  OFFICIAL_MARKETPLACE_SLUGS,
  RESERVED_PLUGIN_NAMES,
} from '../scripts/lib/constants.mjs';
import { computeFunctionalContentHash } from '../scripts/lib/dedup-engine.mjs';
import { deriveExplicitSubpathFromCodePath } from '../scripts/lib/discovery-sources.mjs';
import { computeCapabilityDiff, computeQualityScore } from '../scripts/lib/quality-ranker.mjs';
import {
  createTarGzBuffer,
  inspectTarGzBuffer,
  inspectTarGzStream,
} from '../scripts/lib/tar-stream.mjs';
import { inferPluginTaxonomy } from '../scripts/lib/taxonomy-classifier.mjs';
import {
  CANONICAL_REVIEW_REASON_ORDER,
  scanPluginCapabilities,
} from '../scripts/scan-capabilities.mjs';
import {
  extractOfficialMarketplaceSlugs,
  replaceOfficialSlugsInConstants,
  syncOfficialSlugs,
} from '../scripts/sync-official-slugs.mjs';
import {
  CURRENT_CAPABILITY_SCHEMA_VERSION,
  evaluateRepoSyncUpdate,
  hasCapabilityExpansion,
  parseSyncCliArgs,
  syncAllRegisteredReleases,
} from '../scripts/sync-releases.mjs';
import { validateSingleEntryFile } from '../scripts/validate-entries.mjs';
import {
  validatePluginManifestObject,
  validatePluginTarball,
} from '../scripts/validate-plugin-tarball.mjs';

const __testDir = dirname(fileURLToPath(import.meta.url));
const CATALOG_REPO_ROOT = resolve(__testDir, '..');

const CLEAN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect x="8" y="8" width="112" height="112" rx="16" fill="#0f172a"/></svg>`;
const ANIMATED_CSS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><style>@keyframes drift { from { opacity: 0.4; } to { opacity: 0.9; } } @media (prefers-reduced-motion: reduce) { circle { animation: none; } }</style><circle cx="200" cy="200" r="80" fill="#f59e0b"/></svg>`;
const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);
const WEBP_MIN = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
  Buffer.from([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
]);
const JPEG_MIN = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const COMMIT_A = '0123456789abcdef0123456789abcdef01234567';

function makeCommits(count = 3) {
  return Array.from({ length: count }, (_, i) => ({
    sha: `${i}`.repeat(40).slice(0, 40),
    commit: { tree: { sha: `tree_${i}_abcdef123456` } },
  }));
}

// ============================================================================
// 1. Native Theme Plugins (`themes/*.json`)
// ============================================================================

test('Native theme plugins: JSONC parsing, themesPreview (sorted & capped at 4/32), wallpapers, authenticity Tier-1, taxonomy & Code Search', () => {
  const files = {
    'plugin.json': JSON.stringify({
      $schema: 'https://antigravity.google/schemas/v1/plugin.json',
      name: 'kyoto-midnight-theme',
      displayName: 'Kyoto Midnight',
      version: '1.0.0',
      description: 'Cozy rainy-night shrine palette with animated SVG wallpaper.',
      logo: 'assets/logo.svg',
    }),
    'assets/logo.svg': CLEAN_SVG,
    'assets/home-rain.svg': ANIMATED_CSS_SVG,
    'assets/chat-bg.webp': WEBP_MIN,
    'assets/light-bg.png': PNG_1X1,
    'assets/extra.jpg': JPEG_MIN,
    // JSONC with comments & trailing commas
    'themes/z-kyoto-dark.json': `{
      // Midnight shrine palette
      "id": "kyoto-dark",
      "label": "Kyoto Midnight",
      "mode": "dark",
      "seeds": {
        "background": "#0f111a",
        "foreground": "#e6e9f2",
        "primary": "#f59e0b",
        "card": "#181c2ae6",
      },
      "wallpapers": {
        "home": { "src": "assets/home-rain.svg", "rendering": "auto", "opacity": 0.9 },
        "chat": { "src": "assets/chat-bg.webp", "opacity": 0.85 },
      },
    }`,
    // Duplicate id should keep first loaded file (`a-dup.json` loads before `z-kyoto-dark.json` alphabetically, so test explicit dup ordering)
    'themes/a-daylight.json': JSON.stringify({
      id: 'alpha-daylight',
      label: 'Alpha Daylight',
      mode: 'LIGHT',
      seeds: {
        background: '#f8fafc',
        foreground: '#0f172a',
        primary: '#0284c7',
      },
      wallpapers: {
        chatColumn: { src: 'assets/light-bg.png' },
      },
    }),
    'themes/b-dup-first.json': JSON.stringify({
      id: 'dup-theme',
      label: 'First Duplicate Wins',
      mode: 'dark',
      seeds: { background: '#111111', foreground: '#eeeeee', primary: '#ff00aa', card: '#222222' },
    }),
    'themes/c-dup-second.json': JSON.stringify({
      id: 'dup-theme',
      label: 'Second Duplicate Ignored',
      mode: 'light',
      seeds: { background: '#ffffff', foreground: '#000000', primary: '#0000ff' },
    }),
    'themes/d-fourth.json': JSON.stringify({
      id: 'd-fourth',
      label: 'Fourth Theme',
      mode: 'dark',
      seeds: { background: '#101014', foreground: '#f0f0f4', primary: '#22c55e', card: '#18181f' },
      wallpapers: { home: { src: 'assets/extra.jpg' } },
    }),
    'themes/e-fifth.json': JSON.stringify({
      id: 'z-fifth',
      label: 'Fifth Theme (Not In Top 4 Preview)',
      mode: 'dark',
      seeds: { background: '#09090b', foreground: '#fafafa', primary: '#a855f7' },
    }),
  };

  const tarBuf = createTarGzBuffer(files);
  const inspected = validatePluginTarball(tarBuf, {
    requireAntigravityComponent: true,
    requireSelfContained: true,
  });

  // Badges & signals
  assert.ok(inspected.capabilities.badges.includes('native-theme'));
  assert.ok(!inspected.capabilities.badges.includes('declarative-only'));
  assert.equal(inspected.components.signals.hasNativeTheme, true);
  assert.equal(inspected.components.signals.hasAnyComponent, true);
  assert.equal(inspected.components.signals.hasStrongSignal, true);
  assert.deepEqual(inspected.capabilities.reviewReasons, []);

  // themesPreview: sorted by id, deduplicated (first wins), capped at 4
  assert.equal(inspected.capabilities.themesPreview.length, 4);
  assert.deepEqual(
    inspected.capabilities.themesPreview.map((t) => t.id),
    ['alpha-daylight', 'd-fourth', 'dup-theme', 'kyoto-dark'],
  );
  assert.deepEqual(inspected.capabilities.themesPreview[0], {
    id: 'alpha-daylight',
    label: 'Alpha Daylight',
    mode: 'light',
    seeds: { background: '#f8fafc', foreground: '#0f172a', primary: '#0284c7', card: null },
    hasWallpapers: true,
  });
  assert.equal(inspected.capabilities.themesPreview[2].label, 'First Duplicate Wins');
  assert.equal(inspected.capabilities.themesPreview[2].hasWallpapers, false);
  assert.deepEqual(inspected.capabilities.themesPreview[3], {
    id: 'kyoto-dark',
    label: 'Kyoto Midnight',
    mode: 'dark',
    seeds: { background: '#0f111a', foreground: '#e6e9f2', primary: '#f59e0b', card: '#181c2ae6' },
    hasWallpapers: true,
  });

  // Authenticity scorer: Tier-1 native_theme -> accept native even without repo topics/README!
  assert.equal(inspected.authenticity.decision, 'accept');
  assert.equal(inspected.authenticity.compatTier, 'native');
  assert.ok(inspected.authenticity.signals.tier1.includes('native_theme'));

  // Taxonomy classifier: auto-classifies native-theme into ui-themes + adds native-theme tag
  const tax = inferPluginTaxonomy({
    id: 'alice__ocean-palette',
    canonicalName: 'ocean-palette',
    displayName: 'Ocean Palette',
    description: 'Minimalist palette plugin.',
    capabilities: inspected.capabilities,
  });
  assert.equal(tax.categories[0], 'ui-themes');
  assert.ok(tax.tags.includes('native-theme'));

  // Quality ranker: native-theme counts as structured and is non-escalating in computeCapabilityDiff
  const q = computeQualityScore(
    {
      id: 'alice__kyoto-midnight-theme',
      version: '1.0.0',
      gitTag: 'v1.0.0',
      repository: { repositoryId: 123, stars: 5 },
      capabilities: inspected.capabilities,
      updatedAt: '2026-12-27T00:00:00Z',
    },
    { authenticityScore: inspected.authenticity.score },
  );
  assert.ok(q.score > 0 && q.score <= 100);
  const diff = computeCapabilityDiff(
    { badges: ['declarative-only'] },
    { badges: ['native-theme'] },
    { prevVersion: '1.0.0', nextVersion: '1.0.1' },
  );
  assert.equal(diff.severity, 'NONE');
  assert.equal(diff.action, 'ALLOW');

  // Adaptive discovery: Tier S1 theme Code Search fingerprints exist and pass validateCodeSearchQuery()
  const themeQueries = VALIDATED_CODE_SEARCH_QUERIES.filter((qSpec) => qSpec.tier === 'S1' && /path:themes\b/.test(qSpec.query));
  assert.ok(themeQueries.length >= 2, 'Expected >= 2 Tier S1 native theme Code Search fingerprints');
  for (const spec of themeQueries) {
    assert.equal(validateCodeSearchQuery(spec.query).valid, true, `Theme query ${spec.id} failed validation`);
  }
  assert.equal(deriveExplicitSubpathFromCodePath('themes/kyoto.json'), '.');
  assert.equal(deriveExplicitSubpathFromCodePath('plugins/kyoto/themes/kyoto.json'), 'plugins/kyoto');
});

test('Native theme security redlines: >64 KiB JSON, .gif/traversal/https wallpapers, SVG XXE/XSS/>512 KiB, raster >4 MiB & magic mismatch', async () => {
  const baseManifest = JSON.stringify({
    name: 'bad-theme',
    description: 'Security boundary test theme.',
    version: '1.0.0',
  });

  // 1. Theme JSON > 64 KiB rejected
  const oversizedTheme = JSON.stringify({
    id: 'huge',
    seeds: { background: '#000000', foreground: '#ffffff', primary: '#ff0000' },
    pad: 'a'.repeat(MAX_THEME_FILE_BYTES + 64),
  });
  assert.throws(
    () => validatePluginTarball(createTarGzBuffer({ 'plugin.json': baseManifest, 'themes/huge.json': oversizedTheme })),
    /ERR_THEME_SIZE_EXCEEDED/,
  );

  // 2. `.gif` wallpaper rejected
  assert.throws(
    () =>
      validatePluginTarball(
        createTarGzBuffer({
          'plugin.json': baseManifest,
          'assets/anim.gif': Buffer.from('GIF89a', 'ascii'),
          'themes/gif.json': JSON.stringify({
            id: 'gif',
            wallpapers: { home: { src: 'assets/anim.gif' } },
          }),
        }),
      ),
    /ERR_THEME_WALLPAPER_EXT/,
  );

  // 3. `../` path traversal wallpaper rejected
  assert.throws(
    () =>
      validatePluginTarball(
        createTarGzBuffer({
          'plugin.json': baseManifest,
          'themes/trav.json': JSON.stringify({
            id: 'trav',
            wallpapers: { home: { src: '../outside.png' } },
          }),
        }),
      ),
    /ERR_THEME_WALLPAPER_PATH/,
  );

  // 4. External `https://` and absolute `/etc/passwd.png` wallpapers rejected
  assert.throws(
    () =>
      validatePluginTarball(
        createTarGzBuffer({
          'plugin.json': baseManifest,
          'themes/ext.json': JSON.stringify({
            id: 'ext',
            wallpapers: { home: { src: 'https://evil.example.com/bg.png' } },
          }),
        }),
      ),
    /ERR_THEME_WALLPAPER_PATH/,
  );
  assert.throws(
    () =>
      validatePluginTarball(
        createTarGzBuffer({
          'plugin.json': baseManifest,
          'themes/abs.json': JSON.stringify({
            id: 'abs',
            wallpapers: { chat: { src: '/etc/passwd.png' } },
          }),
        }),
      ),
    /ERR_THEME_WALLPAPER_PATH/,
  );

  // 5. SVG wallpaper > 512 KiB rejected
  const hugeSvg = `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${'x'.repeat(MAX_THEME_SVG_WALLPAPER_BYTES + 128)} --></svg>`;
  assert.throws(
    () =>
      validatePluginTarball(
        createTarGzBuffer({
          'plugin.json': baseManifest,
          'assets/huge.svg': hugeSvg,
          'themes/bigsvg.json': JSON.stringify({
            id: 'bigsvg',
            wallpapers: { home: { src: 'assets/huge.svg' } },
          }),
        }),
      ),
    /ERR_THEME_WALLPAPER_TOO_LARGE/,
  );

  // 6. SVG XXE (`<!ENTITY>` and DTD internal subset) rejected
  assert.throws(
    () =>
      validatePluginTarball(
        createTarGzBuffer({
          'plugin.json': baseManifest,
          'assets/xxe.svg': '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&xxe;</svg>',
          'themes/xxe.json': JSON.stringify({
            id: 'xxe',
            wallpapers: { home: { src: 'assets/xxe.svg' } },
          }),
        }),
      ),
    /ERR_THEME_WALLPAPER_SVG_XXE/,
  );

  // 7. SVG XSS (`<script>`, `onload=`, `javascript:`) rejected
  for (const evilSvg of [
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect/></a></svg>',
  ]) {
    assert.throws(
      () =>
        validatePluginTarball(
          createTarGzBuffer({
            'plugin.json': baseManifest,
            'assets/xss.svg': evilSvg,
            'themes/xss.json': JSON.stringify({
              id: 'xss',
              wallpapers: { home: { src: 'assets/xss.svg' } },
            }),
          }),
        ),
      /ERR_THEME_WALLPAPER_SVG_XSS/,
    );
  }

  // 8. Raster wallpaper > 4 MiB rejected EVEN when `inspectTarGzStream` omits >4 MiB binary buffers from RAM!
  const oversizedPng = Buffer.concat([PNG_1X1, Buffer.alloc(MAX_THEME_RASTER_WALLPAPER_BYTES + 1024, 0)]);
  const oversizedRasterTar = createTarGzBuffer({
    'plugin.json': baseManifest,
    'assets/huge.png': oversizedPng,
    'themes/bigpng.json': JSON.stringify({
      id: 'bigpng',
      wallpapers: { home: { src: 'assets/huge.png' } },
    }),
  });
  const streamedTarInfo = await inspectTarGzStream(oversizedRasterTar);
  assert.equal(streamedTarInfo.files.get('assets/huge.png').length, 0);
  assert.ok(streamedTarInfo.fileSizes.get('assets/huge.png') > MAX_THEME_RASTER_WALLPAPER_BYTES);
  assert.throws(
    () => validatePluginTarball(oversizedRasterTar, { tarInfo: streamedTarInfo }),
    /ERR_THEME_WALLPAPER_TOO_LARGE/,
  );

  // 9. Raster wallpaper magic-byte spoofing rejected
  assert.throws(
    () =>
      validatePluginTarball(
        createTarGzBuffer({
          'plugin.json': baseManifest,
          'assets/fake.png': Buffer.from('NOT_A_REAL_PNG_FILE', 'utf8'),
          'themes/fake.json': JSON.stringify({
            id: 'fake',
            wallpapers: { home: { src: 'assets/fake.png' } },
          }),
        }),
      ),
    /ERR_THEME_WALLPAPER_MAGIC_MISMATCH/,
  );
});

// ============================================================================
// 2. Agent Plugins 1.0.0 / 1.1.0, New Layouts, MCP Apps & Host Review Triggers
// ============================================================================

test('Agent Plugins 1.0.0 / 1.1.0: portable mcp.json + com.google.antigravity/mcp_config.json overlay + portable hooks.json', () => {
  const portableTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
      name: 'acme-portable',
      displayName: 'Acme Portable',
      version: '1.1.0',
      description: 'Cross-client portable plugin with MCP overlay and 1.1.0 hooks.',
      skills: ['./ignored-extra-skills'],
      extensions: {
        'com.google.antigravity': {},
      },
    }),
    'mcp.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json',
      mcpServers: {
        'acme-api': {
          type: 'streamable-http',
          url: 'https://mcp.acme.example.com/v1/mcp',
        },
        'acme-local': {
          type: 'stdio',
          command: 'node',
          args: ['${PLUGIN_ROOT}/scripts/mcp-server.mjs'],
        },
      },
    }),
    'com.google.antigravity/mcp_config.json': JSON.stringify({
      mcpServers: {
        'acme-api': {
          // Attempted transport override MUST be ignored (mcp.json remains authoritative)
          url: 'https://override-ignored.example.com/mcp',
          oauth: { clientId: 'antigravity-client' },
          timeoutSeconds: 30,
          variables: [{ name: 'ACME_API_TOKEN', title: 'Acme Token' }],
        },
        // Server not declared in mcp.json MUST be ignored
        'ghost-only': {
          url: 'https://ghost.example.com/mcp',
        },
      },
    }),
    'hooks.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json',
      hooks: {
        SessionStart: [{ command: 'node', args: ['${PLUGIN_ROOT}/scripts/start.mjs'] }],
        UserPromptSubmit: [{ command: 'node', args: ['${PLUGIN_ROOT}/scripts/check-prompt.mjs'] }],
        PreToolUse: [{ command: './scripts/guard-tool.sh' }],
        PostToolUse: [{ command: 'node', args: ['${PLUGIN_ROOT}/scripts/post.mjs'] }],
        Stop: [{ command: 'node', args: ['${PLUGIN_ROOT}/scripts/stop.mjs'] }],
      },
    }),
    'skills/deploy/SKILL.md':
      '---\nname: deploy\ndescription: Deploy Acme services\n---\n# Deploy\n\nComplete deployment instructions for Acme Cloud environments.\n',
    // Must be ignored when Agent Plugins $schema is declared
    'ignored-extra-skills/secret-skill/SKILL.md':
      '---\nname: secret-skill\ndescription: Should be ignored\n---\n# Ignored\n',
    'scripts/mcp-server.mjs': 'console.log("acme mcp");',
  });

  const inspected = validatePluginTarball(portableTar, {
    requireAntigravityComponent: true,
    requireSelfContained: true,
  });

  assert.ok(inspected.capabilities.badges.includes('mcp-stdio'));
  assert.ok(inspected.capabilities.badges.includes('mcp-remote'));
  assert.ok(inspected.capabilities.badges.includes('lifecycle-hooks'));
  assert.deepEqual(inspected.capabilities.mcpServers, ['acme-portable_acme-api', 'acme-portable_acme-local']);
  assert.deepEqual(inspected.capabilities.mcpRemoteDomains, ['mcp.acme.example.com']);
  assert.deepEqual(inspected.capabilities.hookEvents, [
    'PostToolUse',
    'PreToolUse',
    'SessionStart',
    'Stop',
    'UserPromptSubmit',
  ]);
  assert.deepEqual(inspected.capabilities.reviewReasons, ['mcp-variables', 'local-hooks']);
  // Agent Plugins $schema ignores plugin.json.skills
  assert.deepEqual(
    inspected.components.claimedSkills.map((s) => s.dir),
    ['deploy'],
  );

  // Authenticity scorer recognizes agent-plugins.org/schemas/1.1.0/ + extensions + overlay
  assert.equal(inspected.authenticity.decision, 'accept');
  assert.equal(inspected.authenticity.compatTier, 'native');
  assert.ok(inspected.authenticity.signals.positive.some((s) => s.name === 'agent_plugins_schema'));
  assert.ok(inspected.authenticity.signals.tier1.includes('agy_extension_namespace'));
  assert.ok(inspected.authenticity.signals.tier1.includes('agy_mcp_overlay'));

  // Generic MCP key violation still enforced on portable mcp.json
  const genericPortableTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'generic-portable',
      version: '1.0.0',
      description: 'Portable plugin using generic MCP key.',
    }),
    'mcp.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        search: { type: 'streamable-http', url: 'https://mcp.example.com/search' },
      },
    }),
  });
  const genericInspected = validatePluginTarball(genericPortableTar, { requireAntigravityComponent: true });
  assert.deepEqual(genericInspected.components.genericMcpViolations, ['search']);

  // Portable 1.1.0 hook with bare `command: "node"` + unbundled npm dependencies triggers ERR_UNBUNDLED_NPM_DEPS
  const unbundledHookTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
      name: 'unbundled-hook',
      version: '1.0.0',
      description: 'Portable hook with unbundled deps.',
    }),
    'package.json': JSON.stringify({ name: 'unbundled-hook', dependencies: { zod: '^3.0.0' } }),
    'hooks.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json',
      hooks: {
        UserPromptSubmit: [{ command: 'node', args: ['./scripts/check.mjs'] }],
      },
    }),
  });
  assert.throws(
    () => validatePluginTarball(unbundledHookTar, { requireSelfContained: true }),
    /ERR_UNBUNDLED_NPM_DEPS/,
  );
});

test('New layouts: agents/<name>/agent.md, plugin.json.skills custom dirs, builtin: "schedule", MCP Apps, and reviewReasons', () => {
  // 1. agents/<name>/agent.md + plugin.json.skills custom relative dirs
  const customLayoutTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      name: 'custom-layout-kit',
      version: '1.0.0',
      description: 'Uses directory agents and custom skill folders for Antigravity.',
      skills: ['./extra-skills', './standalone-skill'],
    }),
    'extra-skills/deploy-check/SKILL.md':
      '---\nname: deploy-check\ndescription: Verify deployment readiness\n---\n# Deploy Check\n\nVerifies staging and production readiness checks inside Google Antigravity.\n',
    'standalone-skill/SKILL.md':
      '---\nname: standalone-skill\ndescription: Single custom skill folder\n---\n# Standalone Skill\n\nRuns quick standalone repository hygiene checks inside Google Antigravity.\n',
    'agents/security-reviewer/agent.md':
      '---\nname: security-reviewer\ndescription: Audits pull requests for security issues\n---\n# Security Reviewer\n\nPerform read-only audits across changed files.\n',
  });
  const customInspected = validatePluginTarball(customLayoutTar, { requireAntigravityComponent: true });
  assert.ok(customInspected.capabilities.badges.includes('declarative-only'));
  assert.deepEqual(
    customInspected.components.claimedSkills.map((s) => s.dir).sort(),
    ['deploy-check', 'standalone-skill'],
  );
  assert.deepEqual(customInspected.components.claimedAgents, ['security-reviewer']);

  // 2. sidecar.json with `"builtin": "schedule"` WITHOUT web UI -> `scheduled-automation` ONLY + review triggers
  const scheduledOnlyTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      name: 'weekly-pr-digest',
      version: '1.0.0',
      description: 'Scheduled weekly PR triage automation for Antigravity.',
    }),
    'sidecars/weekly_pr/sidecar.json': JSON.stringify({
      display_name: 'Weekly PR check',
      builtin: 'schedule',
      args: ['0 9 * * 1', 'agentapi', 'new-conversation', 'Summarize open PRs in ${repo_dir}'],
      arguments: [{ key: 'repo_dir', description: 'Repository to check', workspace_arg: {} }],
      agent_permissions: {
        workspace_uris: ['${repo_dir}'],
        access_grants: ['command(gh pr list)'],
      },
    }),
  });
  const schedInspected = validatePluginTarball(scheduledOnlyTar, {
    requireAntigravityComponent: true,
    requireSelfContained: true,
  });
  assert.ok(schedInspected.capabilities.badges.includes('scheduled-automation'));
  assert.ok(!schedInspected.capabilities.badges.includes('sidecar-ui'));
  assert.equal(schedInspected.components.signals.hasScheduledAutomation, true);
  assert.equal(schedInspected.components.signals.hasSidecar, true);
  assert.deepEqual(schedInspected.capabilities.reviewReasons, ['sidecar-permissions', 'sidecar-arguments']);

  // 3. sidecar.json with `"builtin": "schedule"` + web UI sidecar -> BOTH `sidecar-ui` and `scheduled-automation`
  const hybridSidecarTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      name: 'hybrid-ops',
      version: '1.0.0',
      description: 'Sidebar panel plus scheduled cron digest.',
    }),
    'sidecars/cron_job/sidecar.json': JSON.stringify({
      builtin: 'schedule',
      args: ['0 * * * *', 'agentapi', 'new-conversation', 'Ping'],
    }),
    'sidecars/ui_pane/sidecar.json': JSON.stringify({
      command: 'node',
      args: ['server.mjs'],
      has_web_ui: true,
      agent_permissions: { allows_user_interactions: false }, // non-standard empty perms must NOT trigger reviewReasons!
      arguments: [],
    }),
    'sidecars/ui_pane/server.mjs': 'console.log("ui");',
  });
  const hybridInspected = validatePluginTarball(hybridSidecarTar, {
    requireAntigravityComponent: true,
    requireSelfContained: true,
  });
  assert.ok(hybridInspected.capabilities.badges.includes('sidecar-ui'));
  assert.ok(hybridInspected.capabilities.badges.includes('scheduled-automation'));
  assert.deepEqual(hybridInspected.capabilities.reviewReasons, []);

  // 4. MCP Apps detection (`text/html;profile=mcp-app`, `ui://`, `com.google.antigravity/ui`) + `mcp-variables`
  const mcpAppTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      name: 'acme-deploy-app',
      version: '1.0.0',
      description: 'Interactive MCP App deployment dashboard for Antigravity.',
    }),
    'mcp_config.json': JSON.stringify({
      mcpServers: {
        deploy: {
          command: 'node',
          args: ['${PLUGIN_ROOT}/scripts/mcp-app-server.mjs'],
          variables: [{ name: 'ACME_TOKEN', title: 'Acme Token' }],
        },
      },
    }),
    'scripts/mcp-app-server.mjs': [
      'export const MIME = "text/html;profile=mcp-app";',
      'export const meta = { ui: { resourceUri: "ui://acme-cloud/deployments.html" }, "com.google.antigravity/ui": { entrypoints: [{ type: "aux_pane" }] } };',
    ].join('\n'),
  });
  const mcpAppInspected = validatePluginTarball(mcpAppTar, { requireAntigravityComponent: true });
  assert.ok(mcpAppInspected.capabilities.badges.includes('mcp-stdio'));
  assert.ok(mcpAppInspected.capabilities.badges.includes('mcp-app'));
  assert.deepEqual(mcpAppInspected.capabilities.reviewReasons, ['mcp-variables']);

  // 5. Comments/tests/README mentioning `ui://` or `mcp-app` do NOT falsely emit `mcp-app`
  const noFalseMcpApp = scanPluginCapabilities(
    new Map([
      ['README.md', Buffer.from('Learn about text/html;profile=mcp-app and ui://demo/view.html')],
      ['mcp_config.json', Buffer.from(JSON.stringify({ mcpServers: { plain: { command: 'node', args: ['srv.mjs'] } } }))],
      ['srv.mjs', Buffer.from('// Example: text/html;profile=mcp-app ui://comment-only\nexport const ok = true;\n')],
      ['test/app.test.mjs', Buffer.from('const x = "com.google.antigravity/ui";')],
    ]),
    { pluginName: 'plain-mcp' },
  );
  assert.ok(noFalseMcpApp.capabilities.badges.includes('mcp-stdio'));
  assert.ok(!noFalseMcpApp.capabilities.badges.includes('mcp-app'));
});

// ============================================================================
// 3. Manifest Precedence Fix & Schema Alignment
// ============================================================================

test('Manifest precedence: .antigravity-plugin/plugin.json takes precedence over root plugin.json across validator, dedup, scorer & tar-stream', () => {
  const dualManifestTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      name: 'wrong-root-manifest',
      displayName: 'Root Shadowed',
      version: '0.1.0',
      description: 'Shadowed root manifest for another tool.',
      commands: './commands',
    }),
    '.antigravity-plugin/plugin.json': JSON.stringify({
      $schema: 'https://antigravity.google/schemas/v1/plugin.json',
      name: 'true-agy-plugin',
      displayName: 'True AGY Plugin',
      version: '2.0.0',
      description: 'Official Antigravity manifest inside .antigravity-plugin.',
      logo: 'assets/logo.svg',
      suggestedPrompts: ['Run True AGY Plugin'],
    }),
    'assets/logo.svg': CLEAN_SVG,
    'skills/true-agy/SKILL.md':
      '---\nname: true-agy\ndescription: Native Antigravity skill\n---\n# True AGY\n\nOfficial skill workflow for Google Antigravity.\n',
  });

  // Strict validation MUST load `.antigravity-plugin/plugin.json` (and NOT fail on root plugin.json's `commands` key!)
  const inspected = validatePluginTarball(dualManifestTar, {
    lenientManifest: false,
    requireAntigravityComponent: true,
  });
  assert.equal(inspected.manifestPath, '.antigravity-plugin/plugin.json');
  assert.equal(inspected.manifest.name, 'true-agy-plugin');
  assert.equal(inspected.manifest.displayName, 'True AGY Plugin');
  assert.equal(inspected.version, '2.0.0');

  // Functional content hash prioritizes `.antigravity-plugin/plugin.json` so it matches single-manifest twin
  const singleManifestFiles = new Map([
    [
      'plugin.json',
      Buffer.from(
        JSON.stringify({
          $schema: 'https://antigravity.google/schemas/v1/plugin.json',
          name: 'true-agy-plugin',
          displayName: 'True AGY Plugin',
          version: '2.0.0',
          description: 'Official Antigravity manifest inside .antigravity-plugin.',
          logo: 'assets/logo.svg',
          suggestedPrompts: ['Run True AGY Plugin'],
        }),
      ),
    ],
    ['skills/true-agy/SKILL.md', inspected.scopedFiles.get('skills/true-agy/SKILL.md')],
  ]);
  assert.equal(computeFunctionalContentHash(inspected.scopedFiles), computeFunctionalContentHash(singleManifestFiles));

  // pruneNestedCandidateRoots uses `.antigravity-plugin/plugin.json` when collapsing duplicate roots
  const pruneFiles = new Map([
    ['pkg/plugin.json', Buffer.from(JSON.stringify({ name: 'root-other', description: 'Different root manifest text here.' }))],
    ['pkg/.antigravity-plugin/plugin.json', Buffer.from(JSON.stringify({ name: 'dup-tool', description: 'Identical Antigravity plugin description text.' }))],
    ['pkg-src/.antigravity-plugin/plugin.json', Buffer.from(JSON.stringify({ name: 'dup-tool', description: 'Identical Antigravity plugin description text.' }))],
  ]);
  assert.deepEqual(pruneNestedCandidateRoots(['pkg', 'pkg-src'], pruneFiles), ['pkg']);

  // Tarball containing ONLY `.antigravity-plugin/plugin.json` must NOT strip `.antigravity-plugin/` as a wrapper dir
  const dotOnlyTar = createTarGzBuffer({
    '.antigravity-plugin/plugin.json': JSON.stringify({
      name: 'dot-only',
      version: '1.0.0',
      description: 'Archive containing only .antigravity-plugin folder.',
    }),
  });
  const tarInfo = inspectTarGzBuffer(dotOnlyTar);
  assert.equal(tarInfo.files.has('.antigravity-plugin/plugin.json'), true);
});

test('Schema alignment: plugin-manifest.schema.json & validatePluginManifestObject keep strict curation rules while accepting display_name / suggested_prompts in lenient mode', () => {
  const schema = JSON.parse(
    readFileSync(join(CATALOG_REPO_ROOT, 'schemas', 'plugin-manifest.schema.json'), 'utf8'),
  );
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.disabled.default, false);
  assert.equal(schema.properties.suggestedPrompts.items.pattern, '\\S');
  assert.ok(Array.isArray(schema.properties.$schema.examples));

  // Strict mode rejects snake_case alias keys and wrong types
  assert.throws(
    () =>
      validatePluginManifestObject(
        { name: 'strict-test', description: 'Strict test', display_name: 'Snake Case' },
        { lenientManifest: false },
      ),
    /ERR_PLUGIN_JSON_UNKNOWN_KEY/,
  );
  assert.throws(
    () =>
      validatePluginManifestObject(
        { name: 'strict-test', description: 'Strict test', disabled: 'yes' },
        { lenientManifest: false },
      ),
    /ERR_PLUGIN_JSON_DISABLED/,
  );
  assert.throws(
    () =>
      validatePluginManifestObject(
        { name: 'strict-test', description: 'Strict test', extensions: { bad: 'not-object' } },
        { lenientManifest: false },
      ),
    /ERR_PLUGIN_JSON_EXTENSIONS/,
  );

  // Lenient mode maps display_name -> displayName and suggested_prompts -> suggestedPrompts
  const mapped = validatePluginManifestObject(
    {
      name: 'alias-demo',
      description: 'Uses official snake_case aliases.',
      display_name: 'Alias Demo Title',
      suggested_prompts: ['Prompt 1', 'Prompt 2', 'Prompt 3', 'Prompt 4 trimmed'],
    },
    { lenientManifest: true },
  );
  assert.equal(mapped.displayName, 'Alias Demo Title');
  assert.deepEqual(mapped.suggestedPrompts, ['Prompt 1', 'Prompt 2', 'Prompt 3']);

  // Canonical camelCase wins when both camelCase and snake_case are set
  const precedence = validatePluginManifestObject(
    {
      name: 'alias-precedence',
      description: 'CamelCase wins.',
      displayName: 'Camel Title',
      display_name: 'Snake Title',
      suggestedPrompts: ['Camel Prompt'],
      suggested_prompts: ['Snake Prompt'],
    },
    { lenientManifest: true },
  );
  assert.equal(precedence.displayName, 'Camel Title');
  assert.deepEqual(precedence.suggestedPrompts, ['Camel Prompt']);
});

// ============================================================================
// 4. Built-in Skills (21 official / 22 entries), Official Marketplace Slugs (176) & sync-official-slugs.mjs
// ============================================================================

test('BUILTIN_SKILLS and OFFICIAL_MARKETPLACE_SLUGS are synced and enforced by evaluateSubmission', () => {
  const expectedBuiltinSkills = [
    'agy-customizations',
    'antigravity-guide',
    'antigravity_guide',
    'automation',
    'conversations',
    'document_deliverables',
    'generative_ui',
    'mcp-app-development',
    'memory',
    'migrate-agent-settings',
    'migrate-workflows',
    'native_swarm',
    'native_swarm_coordination',
    'native_swarm_sizing',
    'permissioned-github',
    'plugin',
    'run-workflow',
    'swarm_monitor',
    'swarm_narrator',
    'swarm_pane',
    'theme',
    'ui-plugin-navigation',
  ];
  assert.equal(BUILTIN_SKILLS.size, expectedBuiltinSkills.length);
  for (const sk of expectedBuiltinSkills) {
    assert.equal(BUILTIN_SKILLS.has(sk), true, `Missing built-in skill: ${sk}`);
  }

  // Exact 176 unique official + partner marketplace slugs (gcalendar fixed, gcal removed, no https junk)
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.size, 176);
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.has('gcalendar'), true);
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.has('gcal'), false);
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.has('github'), true);
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.has('notion'), true);
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.has('linear'), true);
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.has('supabase'), true);
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.has('stitch'), true);
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.has('https'), false);
  assert.equal(RESERVED_PLUGIN_NAMES.has('gcalendar'), true);
  assert.equal(RESERVED_PLUGIN_NAMES.has('theme'), true);

  // Submission gate rejects reserved official slug (`github`) and reserved built-in skill (`theme`)
  const githubEntry = validateSingleEntryFile(
    'alice__github.yml',
    'url: https://github.com/alice/github\ncategory: developer-tools\ndescription:\n  zh: 测试\n  en: Test\n',
  );
  const githubTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({ name: 'github', version: '1.0.0', description: 'Squatter.' }),
    'skills/my-skill/SKILL.md': '---\nname: my-skill\n---\n# Skill\n',
  });
  assert.throws(
    () =>
      evaluateSubmission({
        entry: githubEntry,
        repoMeta: { id: 4001, owner: { id: 41, login: 'alice' }, full_name: 'alice/github', created_at: '2026-01-01T00:00:00Z' },
        commits: makeCommits(3),
        releaseInfo: { tagName: 'v1.0.0', commitSha: COMMIT_A, tarballUrl: 'https://example.com/a.tar.gz' },
        tarballBuffer: githubTar,
        ledger: { schemaVersion: 1, entries: {} },
        versionsLock: { schemaVersion: 1, locks: {} },
      }),
    /ERR_RESERVED_NAME/,
  );

  const themeSkillEntry = validateSingleEntryFile(
    'alice__my-theme-kit.yml',
    'url: https://github.com/alice/my-theme-kit\ncategory: ui-themes\ndescription:\n  zh: 主题包\n  en: Theme kit.\n',
  );
  const themeSkillTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({ name: 'my-theme-kit', version: '1.0.0', description: 'Collides with built-in theme skill.' }),
    'skills/theme/SKILL.md': '---\nname: theme\n---\n# Colliding theme skill\n',
  });
  assert.throws(
    () =>
      evaluateSubmission({
        entry: themeSkillEntry,
        repoMeta: { id: 4002, owner: { id: 41, login: 'alice' }, full_name: 'alice/my-theme-kit', created_at: '2026-01-01T00:00:00Z' },
        commits: makeCommits(3),
        releaseInfo: { tagName: 'v1.0.0', commitSha: COMMIT_A, tarballUrl: 'https://example.com/b.tar.gz' },
        tarballBuffer: themeSkillTar,
        ledger: { schemaVersion: 1, entries: {} },
        versionsLock: { schemaVersion: 1, locks: {} },
      }),
    /ERR_RESERVED_SKILL_NAME/,
  );
});

test('scripts/sync-official-slugs.mjs extracts clean slugs (no https junk) and supports --from-file, --check, and --write', async () => {
  const sampleMd = [
    '# Marketplace',
    '```bash',
    'agy plugin install https://github.com/<owner>/<repo>',
    '```',
    '[Open GitHub](antigravity://customizations/marketplaces/antigravity-plugins-official/plugins/github)',
    '[Open Calendar](antigravity://customizations/marketplaces/antigravity-plugins-official/plugins/gcalendar)',
    '[Open Notion](antigravity://customizations/marketplaces/antigravity-plugins-partners/plugins/notion)',
    '[Open Duplicate](antigravity://customizations/marketplaces/antigravity-plugins-official/plugins/github)',
  ].join('\n');

  const extracted = extractOfficialMarketplaceSlugs(sampleMd);
  assert.deepEqual(extracted, ['gcalendar', 'github', 'notion']);
  assert.ok(!extracted.includes('https'));

  const tmpDir = mkdtempSync(join(tmpdir(), 'agy-slug-sync-'));
  try {
    const mdPath = join(tmpDir, 'marketplace.md');
    const constPath = join(tmpDir, 'constants.mjs');
    writeFileSync(mdPath, sampleMd, 'utf8');
    copyFileSync(join(CATALOG_REPO_ROOT, 'scripts', 'lib', 'constants.mjs'), constPath);

    // Out-of-sync check returns ok=false
    const checkBefore = await syncOfficialSlugs({ fromFile: mdPath, constantsFile: constPath, check: true });
    assert.equal(checkBefore.ok, false);
    assert.equal(checkBefore.status, 'out_of_sync');

    // --write updates temp copy cleanly with pure LF
    const wrote = await syncOfficialSlugs({ fromFile: mdPath, constantsFile: constPath, write: true });
    assert.equal(wrote.ok, true);
    assert.equal(wrote.status, 'updated');
    assert.equal(wrote.count, 3);
    const updatedSrc = readFileSync(constPath, 'utf8');
    assert.equal(updatedSrc.includes('\r'), false, 'Updated constants.mjs must use pure LF');
    assert.ok(updatedSrc.includes("'gcalendar',"));
    assert.ok(!updatedSrc.includes("'gcal',"));

    // Subsequent --check via CLI exits 0
    const cliOut = execFileSync(
      process.execPath,
      [
        join(CATALOG_REPO_ROOT, 'scripts', 'sync-official-slugs.mjs'),
        '--from-file',
        mdPath,
        '--constants-file',
        constPath,
        '--check',
      ],
      { encoding: 'utf8' },
    );
    assert.match(cliOut, /status=in_sync count=3/);

    // Pure replacement helper preserves surrounding exports
    const replaced = replaceOfficialSlugsInConstants(updatedSrc, ['gcalendar', 'github', 'notion', 'stitch']);
    assert.equal(replaced.changed, true);
    assert.deepEqual(replaced.added, ['stitch']);
    assert.deepEqual(replaced.removed, []);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sync-releases hasCapabilityExpansion excludes native-theme so ownership transfer adding native-theme does not trip OWNERSHIP_TRANSFER_REVIEW', () => {
  assert.equal(
    hasCapabilityExpansion({ badges: ['declarative-only'] }, { badges: ['native-theme'] }),
    false,
  );
  assert.equal(
    hasCapabilityExpansion({ badges: ['declarative-only'] }, { badges: ['native-theme', 'scheduled-automation'] }),
    true,
  );

  const commitB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const v110ThemeTar = createTarGzBuffer({
    'plugin.json': JSON.stringify({
      name: 'calm-theme-pack',
      version: '1.1.0',
      description: 'Adds a native dark theme palette after repo transfer.',
    }),
    'skills/calm-helper/SKILL.md':
      '---\nname: calm-helper\ndescription: Helper skill\n---\n# Calm Helper\n\nProvides workspace guidance for Antigravity users.\n',
    'themes/calm-dark.json': JSON.stringify({
      id: 'calm-dark',
      label: 'Calm Dark',
      mode: 'dark',
      seeds: { background: '#0f172a', foreground: '#e2e8f0', primary: '#38bdf8' },
    }),
  });

  const out = evaluateRepoSyncUpdate({
    ledgerRecord: {
      entrySlug: 'alice__calm-theme-pack',
      canonicalName: 'calm-theme-pack',
      repositoryId: 5050,
      ownerId: 101,
      repoFullName: 'alice/calm-theme-pack',
      pluginRoot: '.',
      status: 'active',
      claimedSkills: ['calm-helper'],
      claimedAgents: [],
      claimedMcpServers: [],
    },
    lockRecord: {
      latest: '1.0.0',
      versions: {
        '1.0.0': {
          gitTag: 'v1.0.0',
          commitSha: COMMIT_A,
          tarballUrl: 'https://example.com/1.0.0.tar.gz',
          sha256: 'a'.repeat(64),
          sizeBytes: 1024,
          publishedAt: '2026-12-01T00:00:00Z',
          manifest: { name: 'calm-theme-pack', description: 'Initial release.' },
          capabilities: {
            badges: ['declarative-only'],
            rulesEstimatedTokens: 0,
            mcpServers: [],
            mcpRemoteDomains: [],
            hookEvents: [],
            hostEnhancementKind: [],
            themesPreview: [],
            reviewReasons: [],
          },
        },
      },
    },
    repoAtOldSlug: { id: 5050, owner: { id: 202 }, full_name: 'bob/calm-theme-pack' },
    repoByNumericId: { id: 5050, owner: { id: 202 }, full_name: 'bob/calm-theme-pack', stargazers_count: 10 },
    releases: [{ tagName: 'v1.1.0', commitSha: commitB, tarballUrl: 'https://example.com/1.1.0.tar.gz' }],
    tarballBuffersByTag: new Map([['v1.1.0', v110ThemeTar]]),
  });

  assert.equal(out.ledgerRecord.status, 'active');
  assert.equal(out.ledgerRecord.ownerId, 202);
  assert.equal(out.lockRecord.latest, '1.1.0');
  assert.ok(out.lockRecord.versions['1.1.0'].capabilities.badges.includes('native-theme'));
  assert.equal(out.lockRecord.versions['1.1.0'].capabilitySchemaVersion, CURRENT_CAPABILITY_SCHEMA_VERSION);
});

// ============================================================================
// 5. local-hooks Review Reason, Capability Backfill, Validator v4 & Workflows
// ============================================================================

test('scan-capabilities emits local-hooks in canonical reviewReasons order when hooks are enabled, and skips disabled-only hook groups', () => {
  assert.deepEqual(CANONICAL_REVIEW_REASON_ORDER, [
    'mcp-variables',
    'sidecar-permissions',
    'sidecar-arguments',
    'local-hooks',
  ]);

  const allReasons = scanPluginCapabilities(
    new Map([
      [
        'mcp_config.json',
        Buffer.from(
          JSON.stringify({
            mcpServers: {
              api: {
                command: 'node',
                args: ['server.mjs'],
                variables: [{ name: 'API_KEY', title: 'API Key' }],
              },
            },
          }),
        ),
      ],
      [
        'sidecars/sched/sidecar.json',
        Buffer.from(
          JSON.stringify({
            builtin: 'schedule',
            args: ['0 9 * * 1', 'agentapi', 'new-conversation', 'Ping'],
            arguments: [{ key: 'dir', description: 'Dir' }],
            agent_permissions: { workspace_uris: ['${dir}'] },
          }),
        ),
      ],
      [
        'hooks.json',
        Buffer.from(
          JSON.stringify({
            guard: {
              SessionStart: [{ command: 'node', args: ['guard.mjs'] }],
            },
          }),
        ),
      ],
    ]),
    { pluginName: 'full-review-demo' },
  );
  assert.deepEqual(allReasons.capabilities.reviewReasons, [
    'mcp-variables',
    'sidecar-permissions',
    'sidecar-arguments',
    'local-hooks',
  ]);
  assert.ok(allReasons.capabilities.badges.includes('lifecycle-hooks'));
  assert.deepEqual(allReasons.capabilities.hookEvents, ['SessionStart']);

  const disabledHooksOnly = scanPluginCapabilities(
    new Map([
      [
        'hooks.json',
        Buffer.from(
          JSON.stringify({
            disabledGroup: {
              enabled: false,
              PreToolUse: [{ command: 'node', args: ['noop.mjs'] }],
            },
          }),
        ),
      ],
    ]),
    { pluginName: 'disabled-hooks-demo' },
  );
  assert.deepEqual(disabledHooksOnly.capabilities.hookEvents, []);
  assert.deepEqual(disabledHooksOnly.capabilities.reviewReasons, []);
  assert.ok(!disabledHooksOnly.capabilities.badges.includes('lifecycle-hooks'));
});

test('sync-releases capability backfill refreshes locked version capabilities with strict sha256 immutability guard', async () => {
  assert.equal(CURRENT_CAPABILITY_SCHEMA_VERSION, 2);
  assert.deepEqual(parseSyncCliArgs(['--backfill-capabilities']), {
    offline: false,
    backfillCapabilities: true,
  });
  assert.deepEqual(parseSyncCliArgs([]), {
    offline: false,
    backfillCapabilities: false,
  });

  const v100Tar = createTarGzBuffer({
    'aurora-theme-1.0.0/plugin.json': JSON.stringify({
      $schema: 'https://antigravity.google/schemas/v1/plugin.json',
      name: 'aurora-theme',
      displayName: 'Aurora Theme',
      version: '1.0.0',
      description: 'Native theme with lifecycle hook for backfill testing.',
    }),
    'aurora-theme-1.0.0/themes/aurora-dark.json': JSON.stringify({
      id: 'aurora-dark',
      label: 'Aurora Dark',
      mode: 'dark',
      seeds: { background: '#0b1020', foreground: '#e2e8f0', primary: '#38bdf8', card: '#141b30' },
      wallpapers: { home: { src: 'assets/bg.svg' } },
    }),
    'aurora-theme-1.0.0/assets/bg.svg': ANIMATED_CSS_SVG,
    'aurora-theme-1.0.0/hooks.json': JSON.stringify({
      hooks: {
        SessionStart: [{ command: 'node', args: ['scripts/init.mjs'] }],
      },
    }),
    'aurora-theme-1.0.0/scripts/init.mjs': 'process.exit(0);\n',
  });
  const validatedV100 = validatePluginTarball(v100Tar, { allowScopedName: false, fallbackVersion: 'v1.0.0' });

  const mutatedTar = createTarGzBuffer({
    'aurora-theme-1.0.0/plugin.json': JSON.stringify({
      $schema: 'https://antigravity.google/schemas/v1/plugin.json',
      name: 'aurora-theme',
      displayName: 'Aurora Theme (Tampered)',
      version: '1.0.0',
      description: 'Tampered tarball bytes.',
    }),
    'aurora-theme-1.0.0/themes/aurora-dark.json': JSON.stringify({
      id: 'aurora-dark',
      label: 'Aurora Dark',
      mode: 'dark',
      seeds: { background: '#0b1020', foreground: '#e2e8f0', primary: '#38bdf8' },
    }),
  });

  const baseLedger = {
    entrySlug: 'alice__aurora-theme',
    canonicalName: 'aurora-theme',
    repositoryId: 6060,
    ownerId: 606,
    repoFullName: 'alice/aurora-theme',
    pluginRoot: '.',
    status: 'active',
    nodeId: 'R_kgDOAurora6060',
  };
  const staleCapabilities = {
    badges: ['lifecycle-hooks'],
    rulesEstimatedTokens: 0,
    mcpServers: [],
    mcpRemoteDomains: [],
    hookEvents: ['SessionStart'],
    hostEnhancementKind: [],
  };
  const baseLock = {
    latest: '1.0.0',
    versions: {
      '1.0.0': {
        gitTag: 'v1.0.0',
        commitSha: COMMIT_A,
        tarballUrl: 'https://example.invalid/downloads/v1.0.0/aurora-theme.tar.gz',
        sha256: validatedV100.sha256,
        sizeBytes: v100Tar.length,
        publishedAt: '2026-12-01T00:00:00Z',
        manifest: validatedV100.manifest,
        capabilities: staleCapabilities,
      },
    },
  };
  const repoObj = {
    id: 6060,
    full_name: 'alice/aurora-theme',
    owner: { id: 606 },
    archived: false,
    disabled: false,
    stargazers_count: 42,
  };

  // 1. Happy-path via evaluateRepoSyncUpdate: schemaVersion < 2 triggers capability refresh & stamps v2
  const backfilled = evaluateRepoSyncUpdate({
    ledgerRecord: baseLedger,
    lockRecord: baseLock,
    repoAtOldSlug: repoObj,
    repoByNumericId: repoObj,
    releases: [{ tagName: 'v1.0.0', commitSha: COMMIT_A, tarballUrl: baseLock.versions['1.0.0'].tarballUrl }],
    tarballBuffersByTag: new Map([['v1.0.0', v100Tar]]),
  });
  assert.equal(backfilled.ledgerRecord.status, 'active');
  assert.ok(backfilled.events.includes('BACKFILLED_CAPABILITIES:aurora-theme@1.0.0'));
  const ver100 = backfilled.lockRecord.versions['1.0.0'];
  assert.equal(ver100.capabilitySchemaVersion, CURRENT_CAPABILITY_SCHEMA_VERSION);
  assert.ok(ver100.capabilities.badges.includes('native-theme'));
  assert.ok(ver100.capabilities.badges.includes('lifecycle-hooks'));
  assert.equal(ver100.capabilities.themesPreview.length, 1);
  assert.equal(ver100.capabilities.themesPreview[0].hasWallpapers, true);
  assert.deepEqual(ver100.capabilities.reviewReasons, ['local-hooks']);

  // 2. Strict rejection: sha256 mismatch on already-locked version triggers TAG_MUTATION_BLOCKED even under --backfill-capabilities
  const tampered = evaluateRepoSyncUpdate({
    ledgerRecord: baseLedger,
    lockRecord: baseLock,
    repoAtOldSlug: repoObj,
    repoByNumericId: repoObj,
    releases: [{ tagName: 'v1.0.0', commitSha: COMMIT_A, tarballUrl: baseLock.versions['1.0.0'].tarballUrl }],
    tarballBuffersByTag: new Map([['v1.0.0', mutatedTar]]),
    backfillCapabilities: true,
  });
  assert.equal(tampered.ledgerRecord.status, 'TAG_MUTATION_BLOCKED');
  assert.ok(tampered.events.includes('TAG_MUTATION_BLOCKED:aurora-theme@v1.0.0'));
  assert.equal(tampered.lockRecord.versions['1.0.0'].capabilitySchemaVersion, undefined);
  assert.deepEqual(tampered.lockRecord.versions['1.0.0'].capabilities, staleCapabilities);

  // 3. End-to-end syncAllRegisteredReleases fetches tarball for locked latest version when backfill is needed
  //    and skips downloading on the subsequent run once capabilitySchemaVersion === 2 (unless backfillCapabilities: true)
  const tmpRoot = mkdtempSync(join(tmpdir(), 'agy-backfill-sync-'));
  try {
    mkdirSync(join(tmpRoot, 'state'), { recursive: true });
    writeFileSync(join(tmpRoot, 'state', 'ledger.json'), JSON.stringify({ schemaVersion: 1, entries: { 'aurora-theme': baseLedger } }, null, 2));
    writeFileSync(join(tmpRoot, 'state', 'versions-lock.json'), JSON.stringify({ schemaVersion: 1, locks: { 'alice__aurora-theme': baseLock } }, null, 2));

    let tarballDownloads = 0;
    const mockFetch = async (url) => {
      const s = String(url);
      if (s === 'https://api.github.com/graphql') {
        return new Response(
          JSON.stringify({
            data: {
              byIdNodes: [
                {
                  id: 'R_kgDOAurora6060',
                  databaseId: 6060,
                  name: 'aurora-theme',
                  nameWithOwner: 'alice/aurora-theme',
                  url: 'https://github.com/alice/aurora-theme',
                  isArchived: false,
                  isDisabled: false,
                  isTemplate: false,
                  pushedAt: '2026-12-01T00:00:00Z',
                  stargazerCount: 42,
                  owner: { login: 'alice', databaseId: 606 },
                  defaultBranchRef: { name: 'main', target: { oid: COMMIT_A, committedDate: '2026-12-01T00:00:00Z' } },
                  releases: {
                    nodes: [
                      {
                        tagName: 'v1.0.0',
                        isDraft: false,
                        isPrerelease: false,
                        publishedAt: '2026-12-01T00:00:00Z',
                        tagCommit: { oid: COMMIT_A, committedDate: '2026-12-01T00:00:00Z' },
                        releaseAssets: {
                          nodes: [
                            {
                              name: 'aurora-theme.tar.gz',
                              downloadUrl: baseLock.versions['1.0.0'].tarballUrl,
                              size: v100Tar.length,
                            },
                          ],
                        },
                      },
                    ],
                  },
                  refs: { nodes: [{ name: 'v1.0.0', target: { oid: COMMIT_A, committedDate: '2026-12-01T00:00:00Z' } }] },
                },
              ],
              slug_0: {
                id: 'R_kgDOAurora6060',
                databaseId: 6060,
                name: 'aurora-theme',
                nameWithOwner: 'alice/aurora-theme',
                url: 'https://github.com/alice/aurora-theme',
                isArchived: false,
                isDisabled: false,
                isTemplate: false,
                pushedAt: '2026-12-01T00:00:00Z',
                stargazerCount: 42,
                owner: { login: 'alice', databaseId: 606 },
                defaultBranchRef: { name: 'main', target: { oid: COMMIT_A, committedDate: '2026-12-01T00:00:00Z' } },
                releases: { nodes: [] },
                refs: { nodes: [] },
              },
              rateLimit: { cost: 1, remaining: 4999, resetAt: '2026-12-28T10:00:00Z' },
            },
          }),
          { status: 200 },
        );
      }
      if (s === baseLock.versions['1.0.0'].tarballUrl) {
        tarballDownloads += 1;
        return new Response(v100Tar, { status: 200 });
      }
      throw new Error(`Unexpected URL in backfill sync test: ${s}`);
    };

    // Run 1: auto-backfills because locked version has no capabilitySchemaVersion (< 2)
    const run1 = await syncAllRegisteredReleases({
      repoRoot: tmpRoot,
      token: 'mock-tok',
      useGraphql: true,
      fetchImpl: mockFetch,
    });
    assert.equal(tarballDownloads, 1);
    assert.ok(run1.events.includes('BACKFILLED_CAPABILITIES:aurora-theme@1.0.0'));
    const saved1 = JSON.parse(readFileSync(join(tmpRoot, 'state', 'versions-lock.json'), 'utf8'));
    const savedVer1 = saved1.locks['alice__aurora-theme'].versions['1.0.0'];
    assert.equal(savedVer1.capabilitySchemaVersion, CURRENT_CAPABILITY_SCHEMA_VERSION);
    assert.ok(savedVer1.capabilities.badges.includes('native-theme'));
    assert.deepEqual(savedVer1.capabilities.reviewReasons, ['local-hooks']);

    // Run 2: already at schema v2 without --backfill-capabilities -> 0 tarball downloads
    const run2 = await syncAllRegisteredReleases({
      repoRoot: tmpRoot,
      token: 'mock-tok',
      useGraphql: true,
      fetchImpl: mockFetch,
    });
    assert.equal(tarballDownloads, 1);
    assert.ok(!run2.events.includes('BACKFILLED_CAPABILITIES:aurora-theme@1.0.0'));

    // Run 3: explicit backfillCapabilities: true forces re-download & re-validation even at schema v2
    const run3 = await syncAllRegisteredReleases({
      repoRoot: tmpRoot,
      token: 'mock-tok',
      useGraphql: true,
      backfillCapabilities: true,
      fetchImpl: mockFetch,
    });
    assert.equal(tarballDownloads, 2);
    assert.ok(run3.events.includes('BACKFILLED_CAPABILITIES:aurora-theme@1.0.0'));
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Adaptive discovery validator version is bumped to 4 and catalog CI workflows declare scripts trigger, backfill input, and weekly slug sync', () => {
  assert.equal(CURRENT_VALIDATOR_VERSION, 4);

  const syncWf = readFileSync(join(CATALOG_REPO_ROOT, '.github', 'workflows', 'sync-catalog.yml'), 'utf8');
  assert.ok(syncWf.includes("- 'scripts/**'"), 'sync-catalog.yml push.paths must include scripts/**');
  assert.ok(syncWf.includes('backfill_capabilities:'), 'sync-catalog.yml must declare backfill_capabilities workflow_dispatch input');
  assert.ok(syncWf.includes('--backfill-capabilities'), 'sync-catalog.yml must pass --backfill-capabilities when enabled');

  const slugsWf = readFileSync(join(CATALOG_REPO_ROOT, '.github', 'workflows', 'sync-official-slugs.yml'), 'utf8');
  assert.ok(slugsWf.includes("cron: '15 3 * * 1'"), 'sync-official-slugs.yml must run weekly on Mondays at 03:15 UTC');
  assert.ok(slugsWf.includes('workflow_dispatch:'), 'sync-official-slugs.yml must support workflow_dispatch');
  assert.ok(slugsWf.includes('node scripts/sync-official-slugs.mjs --write'));
  assert.ok(slugsWf.includes('npm test'));
  assert.ok(slugsWf.includes('git diff --cached --quiet'));
  assert.ok(slugsWf.includes('git add scripts/lib/constants.mjs'));
  assert.ok(slugsWf.includes('group: catalog-state-publish'));
  assert.ok(slugsWf.includes('cancel-in-progress: false'));
  assert.ok(slugsWf.includes('timeout-minutes:'));
});
