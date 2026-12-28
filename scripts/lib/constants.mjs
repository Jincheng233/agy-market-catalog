// Canonical cross-repository constants, allowlists, reserved denylists, SemVer & strict flat YAML parser.

export const MIN_AGE_DAYS = 1;
export const MIN_AGE_MS = MIN_AGE_DAYS * 86_400_000;
export const MIN_NON_EMPTY_COMMITS = 3;
export const MAX_ENTRIES_PER_PR = 3;
export const MAX_DELETED_ENTRIES_PER_PR = 2;
export const MAX_TARBALL_BYTES = 0; // 0 = no artificial archive size limit
export const MAX_RULE_FILE_BYTES = 24_000; // Antigravity per-rule ceiling
export const MAX_THEME_FILE_BYTES = 64 * 1024; // 64 KiB per themes/<id>.json
export const MAX_THEMES_PER_PLUGIN = 32;
export const MAX_THEMES_PREVIEW = 4;
export const MAX_THEME_SVG_WALLPAPER_BYTES = 512 * 1024; // 512 KiB
export const MAX_THEME_RASTER_WALLPAPER_BYTES = 4 * 1024 * 1024; // 4 MiB

export const AGENT_PLUGINS_SCHEMA_RE = /^https:\/\/agent-plugins\.org\/schemas\/1\.[01]\.0\//i;
export const ALLOWED_THEME_WALLPAPER_EXTS = new Set(['.svg', '.webp', '.png', '.jpg', '.jpeg']);
export const PLUGIN_JSON_LENIENT_ALIAS_KEYS = new Set(['display_name', 'suggested_prompts']);

export const DEFAULT_CATALOG_REPO_URL = 'https://github.com/azwosile/agy-market-catalog';
export const DEFAULT_CATALOG_BASE_URL = 'https://azwosile.github.io/agy-market-catalog';
export const DEFAULT_CATALOG_RAW_URL = 'https://raw.githubusercontent.com/azwosile/agy-market-catalog/gh-pages';
export const OFFICIAL_MARKET_CLIENT_REPO = 'azwosile/agy-market';

export const PLUGIN_JSON_ALLOWED_KEYS = new Set([
  '$schema',
  'name',
  'displayName',
  'description',
  'version',
  'logo',
  'author',
  'homepage',
  'repository',
  'suggestedPrompts',
  'disabled',
  'skills',
  'license',
  'keywords',
  'extensions',
]);

export const AGY_MARKET_JSON_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'pluginRoot',
  'categories',
  'tags',
  'screenshots',
  'minAntigravityVersion',
  'platforms',
  'releaseAsset',
  'preservePaths',
]);

export const SUBMISSION_YAML_ALLOWED_KEYS = new Set([
  'url',
  'pluginRoot',
  'category',
  'description',
  'releaseAsset',
  'preservePaths',
]);

export const ALLOWED_CATEGORIES = new Set([
  'monitoring-quota',
  'context-cache',
  'ui-themes',
  'agents-reasoning',
  'developer-tools',
  'mcp-integrations',
  'skills-workflows',
  'productivity',
  'data-science',
  'cloud-devops',
  'creative-media',
  'writing-knowledge',
  'automation',
  'security',
  'other',
]);

export const ALLOWED_LOGO_EXTS = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp']);

export const BUILTIN_PLUGINS = new Set(['swarm', 'agy-market', 'agy-market-catalog']);

export const BUILTIN_AGENTS = new Set([
  'self',
  'browser',
  'research',
  'deepagent',
  'review-agent',
  'image-generator',
]);

export const BUILTIN_SKILLS = new Set([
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
]);

export const OFFICIAL_MARKETPLACE_SLUGS = new Set([
  'adspirer-analytics',
  'ai-puffer',
  'aiven',
  'algolia-docsearch',
  'alize',
  'android-cli-plugin',
  'anydo',
  'arize-skills',
  'atlassian-twg-cli',
  'auth0',
  'base44',
  'betterstack',
  'bigdata-com',
  'bird',
  'blender',
  'boardwise',
  'boost',
  'braintrust',
  'bright-data',
  'browse',
  'cad',
  'canva',
  'chemistry',
  'chrome-devtools-plugin',
  'clerk',
  'clickup',
  'cloudflare',
  'cobrief',
  'coderabbit',
  'comethru',
  'context7',
  'cortex-appsec',
  'courtlistener',
  'courtroom5',
  'crowdstrike',
  'data-agent-kit-plugin',
  'databricks',
  'datadog',
  'datasite',
  'deep-review',
  'deepjudge',
  'descrybe-legal-engine',
  'designkit',
  'directcase-legal-search',
  'docusign',
  'dropbox',
  'dynatrace',
  'earth-science',
  'egm',
  'endor-labs-agent-kit',
  'expo',
  'figma',
  'firebase',
  'firecrawl',
  'flutter',
  'forge-agent-lens',
  'framer',
  'gc-ai',
  'gcalendar',
  'gdocs',
  'gdrive',
  'gemini-api',
  'genomics',
  'github',
  'gmail',
  'google-antigravity-sdk',
  'google-cloud-developer',
  'google-developer-knowledge',
  'google-health-developer',
  'google-home-developer',
  'google_maps_platform',
  'grafana-cloud-mcp',
  'granola',
  'graphify',
  'gsheets',
  'gslides',
  'harness-antigravity',
  'harvey',
  'human-robot-interaction',
  'ideals',
  'incident-io',
  'intercom',
  'invideo',
  'ipone',
  'juro-contracts',
  'keenable',
  'keenable-select',
  'kling-ai',
  'laurel',
  'lawstronaut',
  'lawve',
  'leapwork-play',
  'learnosity-build-aide',
  'legal-data-hunter',
  'legalquants',
  'legalzoom',
  'levels-fyi',
  'linear',
  'lloyd',
  'looker',
  'mass-spectrometry',
  'matrixify',
  'meshy',
  'midpage',
  'mint',
  'mobbin',
  'modern-web-guidance-plugin',
  'monday',
  'mongodb-atlas',
  'mozark',
  'mumo',
  'n8n-skills',
  'neo4j',
  'netlify',
  'notion',
  'obsidian',
  'orca-security',
  'pandadoc',
  'parallel',
  'passim',
  'perplexity',
  'ping-identity-pingone',
  'policymate',
  'postman',
  'qodo',
  'railway',
  'remote-desktop-commander',
  'res-ipsa',
  'robotics-hardware-design',
  'robotics-overview',
  'robotics-planning-and-control',
  'robotics-simulation',
  'scandit-sdk',
  'science-overview',
  'scientific-literature',
  'scriptivox',
  'semrush',
  'sentinelone-purple-mcp',
  'sentry',
  'sinch',
  'smarter-drafter',
  'soc',
  'solve-eu',
  'solve-us',
  'sonarqube',
  'spacefast',
  'stitch',
  'stripe',
  'structural-biology',
  'subframe',
  'supabase',
  'superpowers',
  'syntheia',
  'tavily',
  'testmu-ai',
  'tiiny-host',
  'tolstoy',
  'trellis-law',
  'trello',
  'tripo-3d',
  'unity',
  'vasara',
  'vercel-plugin',
  'virustotal',
  'whenever',
  'whywontai',
  'wispr-flow',
  'wix',
  'wixel',
  'wordpress',
  'zapier',
  'zoho-bigin',
  'zoho-crm-plugin',
  'zoho-desk-antigravity',
  'zoho-projects',
  'zohobooks-antigravity',
]);

export const RESERVED_PLUGIN_NAMES = new Set([
  ...BUILTIN_PLUGINS,
  ...BUILTIN_AGENTS,
  ...BUILTIN_SKILLS,
  ...OFFICIAL_MARKETPLACE_SLUGS,
]);

export const GENERIC_MCP_SERVER_NAMES = new Set([
  'search',
  'db',
  'database',
  'filesystem',
  'fs',
  'fetch',
  'http',
  'git',
  'shell',
  'default',
  'server',
  'mcp',
]);

export const FIRST_PARTY_REPO_OWNERS = new Set([
  'google',
  'google-deepmind',
  'antigravity-plugins-official',
  'google-labs-code',
  'googlecloudplatform',
]);

export const CANONICAL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const SCOPED_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*--[a-z0-9]+(-[a-z0-9]+)*$/;
export const ENTRY_FILENAME_RE = /^([a-z0-9-]+)__([a-z0-9._-]+?)(?:--([a-z0-9._-]+))?\.yml$/;

export function toScopedPluginName(owner, slug) {
  const cleanOwner = String(owner || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  const cleanSlug = String(slug || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${cleanOwner}--${cleanSlug}`;
}

export function normalizeRelPosix(input = '.') {
  const raw = String(input || '.').trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/g, '');
  return raw === '' ? '.' : raw;
}

export function levenshteinDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  const curr = new Array(t.length + 1);
  for (let i = 0; i < s.length; i++) {
    curr[0] = i + 1;
    for (let j = 0; j < t.length; j++) {
      const cost = s[i] === t[j] ? 0 : 1;
      curr[j + 1] = Math.min(curr[j] + 1, prev[j + 1] + 1, prev[j] + cost);
    }
    for (let j = 0; j <= t.length; j++) prev[j] = curr[j];
  }
  return prev[t.length];
}

export function parseSemver(raw) {
  const clean = String(raw || '').trim().replace(/^v/i, '');
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(clean);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    version: `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${m[4] ? `-${m[4]}` : ''}`,
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return String(a).localeCompare(String(b));
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const x = pa.prerelease[i];
    const y = pb.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx - ny;
    } else if (nx !== null) {
      return -1;
    } else if (ny !== null) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Strict, deterministic parser for Track-1 flat submission YAML files.
 * Supports top-level scalar strings, inline empty arrays (`[]`), 1-level nested maps
 * (such as `description: { zh, en }`), and 2-space indented string lists (such as `preservePaths`).
 * Rejects anchors, aliases, multi-document streams, mixed list/map containers, or executable YAML tags.
 */
export function parseSubmissionYaml(rawText) {
  if (typeof rawText !== 'string') {
    throw new Error('YAML content must be a string');
  }
  const text = rawText.replace(/^\uFEFF/, '');
  if (/^---\s*$/m.test(text) && text.trim().split(/^---\s*$/m).filter(Boolean).length > 1) {
    throw new Error('Multi-document YAML streams are not permitted');
  }
  const lines = text.split(/\r?\n/);
  const result = {};
  let activeContainerKey = null;
  let pendingContainerKey = null;

  function finalizePendingContainer() {
    if (pendingContainerKey !== null) {
      // An empty `key:` block followed immediately by another top-level key or EOF resolves to `null`
      // rather than an empty object/array, keeping `description:` and `preservePaths:` unambiguous.
      result[pendingContainerKey] = null;
      pendingContainerKey = null;
    }
  }

  function unquoteScalar(val, lineNo) {
    const trimmed = val.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('"')) {
      let escaped = false;
      let endIdx = -1;
      for (let i = 1; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\') {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          endIdx = i;
          break;
        }
      }
      if (endIdx === -1) {
        throw new Error(`Line ${lineNo}: Unterminated double-quoted YAML scalar`);
      }
      const afterQuote = trimmed.slice(endIdx + 1);
      if (afterQuote && !/^\s+(?:#.*)?$/.test(afterQuote)) {
        throw new Error(`Line ${lineNo}: Unexpected trailing characters after quoted scalar: ${trimmed}`);
      }
      const quotedPart = trimmed.slice(0, endIdx + 1);
      try {
        return JSON.parse(quotedPart);
      } catch {
        return quotedPart.slice(1, -1);
      }
    }
    if (trimmed.startsWith("'")) {
      let endIdx = -1;
      for (let i = 1; i < trimmed.length; i++) {
        if (trimmed[i] === "'") {
          if (trimmed[i + 1] === "'") {
            i++;
            continue;
          }
          endIdx = i;
          break;
        }
      }
      if (endIdx === -1) {
        throw new Error(`Line ${lineNo}: Unterminated single-quoted YAML scalar`);
      }
      const afterQuote = trimmed.slice(endIdx + 1);
      if (afterQuote && !/^\s+(?:#.*)?$/.test(afterQuote)) {
        throw new Error(`Line ${lineNo}: Unexpected trailing characters after quoted scalar: ${trimmed}`);
      }
      return trimmed.slice(1, endIdx).replace(/''/g, "'");
    }
    if (/^[!&*]/.test(trimmed)) {
      throw new Error(`Disallowed YAML tag/anchor syntax: ${trimmed}`);
    }
    return trimmed.replace(/(?:^|\s+)#.*$/, '').trim();
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];
    if (/^\s*(#.*)?$/.test(rawLine)) continue;
    if (/\t/.test(rawLine)) {
      throw new Error(`Line ${lineNo}: Tabs are not allowed in YAML indentation`);
    }
    const indent = rawLine.match(/^ */)[0].length;
    const trimmed = rawLine.trim();

    if (indent === 0) {
      finalizePendingContainer();
      activeContainerKey = null;
      const m = /^([A-Za-z0-9_]+)\s*:\s*(.*)$/.exec(trimmed);
      if (!m) {
        throw new Error(`Line ${lineNo}: Invalid top-level YAML mapping "${trimmed}"`);
      }
      const [, key, rest] = m;
      if (Object.prototype.hasOwnProperty.call(result, key)) {
        throw new Error(`Line ${lineNo}: Duplicate YAML key "${key}"`);
      }
      if (!rest || /^#/.test(rest)) {
        pendingContainerKey = key;
      } else if (/^\[\s*\](?:\s+#.*)?$/.test(rest)) {
        result[key] = [];
      } else {
        result[key] = unquoteScalar(rest, lineNo);
      }
    } else if (indent === 2 && (pendingContainerKey !== null || activeContainerKey !== null)) {
      const targetKey = pendingContainerKey !== null ? pendingContainerKey : activeContainerKey;
      if (trimmed === '-' || /^-\s+/.test(trimmed)) {
        if (pendingContainerKey !== null) {
          result[targetKey] = [];
          activeContainerKey = targetKey;
          pendingContainerKey = null;
        } else if (!Array.isArray(result[targetKey])) {
          throw new Error(`Line ${lineNo}: Cannot mix YAML list item with mapping under "${targetKey}"`);
        }
        const itemMatch = /^-\s+(.*)$/.exec(trimmed);
        if (!itemMatch) {
          throw new Error(`Line ${lineNo}: Empty YAML list item under "${targetKey}"`);
        }
        const rawItem = itemMatch[1].trim();
        const isQuotedItem = rawItem.startsWith('"') || rawItem.startsWith("'");
        const parsedItem = unquoteScalar(rawItem, lineNo);
        if (!isQuotedItem && !parsedItem) {
          throw new Error(`Line ${lineNo}: Empty YAML list item under "${targetKey}"`);
        }
        result[targetKey].push(parsedItem);
      } else {
        const m = /^([A-Za-z0-9_]+)\s*:\s*(.*)$/.exec(trimmed);
        if (!m) {
          throw new Error(`Line ${lineNo}: Invalid nested YAML mapping "${trimmed}"`);
        }
        if (pendingContainerKey !== null) {
          result[targetKey] = {};
          activeContainerKey = targetKey;
          pendingContainerKey = null;
        } else if (Array.isArray(result[targetKey])) {
          throw new Error(`Line ${lineNo}: Cannot mix YAML mapping with list under "${targetKey}"`);
        }
        const [, subKey, subVal] = m;
        if (Object.prototype.hasOwnProperty.call(result[targetKey], subKey)) {
          throw new Error(`Line ${lineNo}: Duplicate nested key "${targetKey}.${subKey}"`);
        }
        result[targetKey][subKey] = unquoteScalar(subVal, lineNo);
      }
    } else {
      throw new Error(`Line ${lineNo}: Unsupported indentation level (${indent} spaces)`);
    }
  }

  finalizePendingContainer();
  return result;
}

/**
 * Strip JSONC comments and trailing commas cleanly before JSON.parse
 * (Antigravity's loader parses plugin.json as JSONC).
 */
export function parseJsonc(rawText) {
  const src = String(rawText || '').replace(/^\uFEFF/, '');
  let out = '';
  let inStr = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inStr) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    out += ch;
  }

  const withoutTrailingCommas = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(withoutTrailingCommas);
}

/**
 * Build an immutable GitHub source archive URL pinned to the resolved 40-char commit SHA
 * when available, falling back to the tag archive URL only if no valid commit SHA exists.
 * Pinning to commit SHA prevents upstream tag force-pushes from breaking locked SHA-256 hashes.
 */
export function buildSourceArchiveUrl(repoFullName, commitSha, tagName) {
  const sha = String(commitSha || '').trim();
  if (/^[0-9a-f]{40}$/i.test(sha)) {
    return `https://github.com/${repoFullName}/archive/${sha}.tar.gz`;
  }
  return `https://github.com/${repoFullName}/archive/refs/tags/${encodeURIComponent(String(tagName || ''))}.tar.gz`;
}
