// 4-Layer Static Capability & Safety Scanner (`scripts/scan-capabilities.mjs`).
//
// Security Philosophy:
//   - HARD-BLOCK genuine supply-chain / exfiltration attacks:
//       1. `rules/*.md` `@[label](path)` local-file exfiltration (`..`, `~/`, `$ENV`, absolute paths) & >24KB ceiling
//       2. Invisible prompt-injection smuggling (Unicode Tag block U+E0000..U+E007F & bidi overrides)
//       3. Native `themes/*.json` security boundaries (<= 64 KiB JSONC, no external/traversal/.gif wallpapers,
//          SVG <= 512 KiB with XXE/XSS check, raster <= 4 MiB with magic-byte verification)
//   - PERMISSIVELY PROFILE legitimate Antigravity capabilities (including native themes, Agent Plugins 1.0/1.1,
//     MCP Apps, scheduled sidecars, host review triggers, and CDP / `app.asar` host enhancements ->
//     gentle `host-enhancement` badge `💡 宿主界面增强`, NEVER blocked or penalized).

import { extname } from 'node:path';
import {
  AGENT_PLUGINS_SCHEMA_RE,
  ALLOWED_THEME_WALLPAPER_EXTS,
  GENERIC_MCP_SERVER_NAMES,
  MAX_RULE_FILE_BYTES,
  MAX_THEME_FILE_BYTES,
  MAX_THEME_RASTER_WALLPAPER_BYTES,
  MAX_THEME_SVG_WALLPAPER_BYTES,
  MAX_THEMES_PER_PLUGIN,
  MAX_THEMES_PREVIEW,
  normalizeRelPosix,
  parseJsonc,
} from './lib/constants.mjs';

const INVISIBLE_SMUGGLING_RE = /[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069]/u;

const CDP_DETECTION_RE =
  /--remote-debugging-port|webSocketDebuggerUrl|DevToolsActivePort|Runtime\.evaluate|Page\.addScriptToEvaluateOnNewDocument/;

const ASAR_DETECTION_RE = /\bapp\.asar\b|asar\.extractAll|asar\.createPackage/;

const MCP_APP_EXPLICIT_RE =
  /text\/html\s*;\s*profile\s*=\s*mcp-app|com\.google\.antigravity\/ui|io\.modelcontextprotocol\/ui/i;
const MCP_APP_UI_SCHEME_RE = /\bui:\/\/[a-z0-9][a-z0-9._-]*/i;

const NON_RUNTIME_TEST_PATH_RE = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[a-z0-9]+$/i;
const MCP_SOURCE_CODE_EXT_RE = /\.(?:mjs|cjs|js|ts|tsx|jsx|py|go|rs)$/i;
const NON_MCP_META_JSON_RE =
  /^(?:plugin\.json|\.antigravity-plugin\/plugin\.json|agy-market\.json|package\.json|package-lock\.json|tsconfig\.json|hooks\.json|sidecars\.json|sidecars\/[^/]+\/sidecar\.json|themes\/[^/]+\.json)$/i;

const HOOK_META_KEYS = new Set(['$schema', 'version', 'description', 'enabled']);

const ANTIGRAVITY_HOOK_EVENTS = new Set([
  'SessionStart',
  'SessionEnd',
  'PreInvocation',
  'PostInvocation',
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'UserPromptSubmit',
  'PreCompact',
  'Notification',
]);

const HEX_OPAQUE_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const HEX_ALPHA_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const CORE_THEME_SEED_KEYS = new Set([
  'background',
  'foreground',
  'primary',
  'primaryForeground',
  'codeForeground',
]);

const EXTRA_THEME_SEED_KEYS = new Set([
  'sidebar',
  'card',
  'homeGlow',
  'border',
  'cardBorder',
  'link',
  'success',
  'warning',
  'error',
  'sidebarStrong',
  'cardStrong',
  'borderStrong',
  'cardBorderStrong',
]);

const MCP_OVERLAY_MERGEABLE_KEYS = new Set([
  'authProviderType',
  'oauth',
  'tools',
  'enabledTools',
  'disabledTools',
  'timeoutSeconds',
  'disabled',
  'variables',
]);

export const CANONICAL_REVIEW_REASON_ORDER = [
  'mcp-variables',
  'sidecar-permissions',
  'sidecar-arguments',
  'local-hooks',
];

function sanitizeHexColor(val, allowAlpha = false) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  const re = allowAlpha ? HEX_ALPHA_RE : HEX_OPAQUE_RE;
  return re.test(trimmed) ? trimmed : null;
}

function inspectSidecarManifestObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return {
      valid: false,
      isScheduled: false,
      hasWebUi: false,
      hasCommand: false,
      hasPermissions: false,
      hasArguments: false,
    };
  }
  const hasCommand = typeof obj.command === 'string' && obj.command.trim().length > 0;
  const builtinVal = typeof obj.builtin === 'string' ? obj.builtin.trim().toLowerCase() : '';
  const isScheduled = builtinVal === 'schedule';
  const hasUiConfig = Boolean(obj.ui_config && typeof obj.ui_config === 'object');
  const hasWebUi = obj.has_web_ui === true || hasUiConfig;
  const valid = hasCommand || isScheduled || hasWebUi;

  const perms = obj.agent_permissions;
  const hasPermissions = Boolean(
    perms &&
      typeof perms === 'object' &&
      !Array.isArray(perms) &&
      ((Array.isArray(perms.workspace_uris) &&
        perms.workspace_uris.some((u) => typeof u === 'string' && u.trim().length > 0)) ||
        (Array.isArray(perms.access_grants) &&
          perms.access_grants.some((g) => typeof g === 'string' && g.trim().length > 0))),
  );
  const hasArguments = Array.isArray(obj.arguments) && obj.arguments.length > 0;

  return { valid, isScheduled, hasWebUi, hasCommand, hasPermissions, hasArguments };
}

function inspectRootSidecarsJson(rawBuf, pluginFilesMap) {
  const parsed = parseJsonc(rawBuf.toString('utf8'));
  const entries = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.sidecars)
      ? parsed.sidecars
      : [];
  const inspected = [];
  for (const item of entries) {
    if (typeof item === 'string') {
      const rel = normalizeRelPosix(item);
      if (!rel || rel === '.' || rel.includes('..') || rel.startsWith('/')) continue;
      const target = rel.toLowerCase().endsWith('.json') ? rel : `${rel}/sidecar.json`;
      const targetBuf = pluginFilesMap.get(target);
      if (!targetBuf) continue;
      const sc = parseJsonc(targetBuf.toString('utf8'));
      const res = inspectSidecarManifestObject(sc);
      if (res.valid) inspected.push(res);
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const relRef = String(
        item.sidecarJson || item.manifest || item.config || item.path || item.dir || item.folder || '',
      ).trim();
      if (relRef && !item.ui_config && !item.command && !item.builtin && !item.has_web_ui) {
        const rel = normalizeRelPosix(relRef);
        if (!rel || rel === '.' || rel.includes('..') || rel.startsWith('/')) continue;
        const target = rel.toLowerCase().endsWith('.json') ? rel : `${rel}/sidecar.json`;
        const targetBuf = pluginFilesMap.get(target);
        if (!targetBuf) continue;
        const sc = parseJsonc(targetBuf.toString('utf8'));
        const res = inspectSidecarManifestObject(sc);
        if (res.valid) inspected.push(res);
      } else {
        const res = inspectSidecarManifestObject(item);
        if (res.valid) inspected.push(res);
      }
    }
  }
  return inspected;
}

function validateThemeWallpaper(rawSrc, themeRelPath, surface, pluginFilesMap, fileSizes) {
  if (typeof rawSrc !== 'string' || !rawSrc.trim()) {
    throw new Error(
      `ERR_THEME_WALLPAPER_PATH: Empty or non-string wallpaper path in "${themeRelPath}" (surface "${surface}")`,
    );
  }
  const trimmed = rawSrc.trim();
  const slashNorm = trimmed.replace(/\\/g, '/');
  if (
    trimmed.includes('\0') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(slashNorm) ||
    slashNorm.startsWith('/') ||
    slashNorm.startsWith('//') ||
    slashNorm.split('/').includes('..')
  ) {
    throw new Error(
      `ERR_THEME_WALLPAPER_PATH: Disallowed external, absolute, or traversal wallpaper path "${trimmed}" in "${themeRelPath}"`,
    );
  }
  const normSrc = normalizeRelPosix(slashNorm);
  if (!normSrc || normSrc === '.') {
    throw new Error(`ERR_THEME_WALLPAPER_PATH: Invalid relative wallpaper path "${trimmed}" in "${themeRelPath}"`);
  }

  const ext = extname(normSrc).toLowerCase();
  if (!ALLOWED_THEME_WALLPAPER_EXTS.has(ext)) {
    throw new Error(
      `ERR_THEME_WALLPAPER_EXT: Unsupported wallpaper extension "${ext || '(none)'}" for "${normSrc}" in "${themeRelPath}" (allowed: .svg, .webp, .png, .jpg, .jpeg; .gif is not supported)`,
    );
  }

  if (!pluginFilesMap.has(normSrc)) {
    throw new Error(
      `ERR_THEME_WALLPAPER_MISSING: Wallpaper "${normSrc}" referenced by "${themeRelPath}" does not exist in plugin archive`,
    );
  }

  const wpBuf = pluginFilesMap.get(normSrc);
  const wpSize = fileSizes?.get(normSrc) ?? (wpBuf ? wpBuf.length : 0);
  if (!Number.isFinite(wpSize) || wpSize <= 0) {
    throw new Error(`ERR_THEME_WALLPAPER_EMPTY: Wallpaper "${normSrc}" referenced by "${themeRelPath}" is empty`);
  }

  if (ext === '.svg') {
    if (wpSize > MAX_THEME_SVG_WALLPAPER_BYTES) {
      throw new Error(
        `ERR_THEME_WALLPAPER_TOO_LARGE: SVG wallpaper "${normSrc}" is ${wpSize} bytes (max ${MAX_THEME_SVG_WALLPAPER_BYTES} bytes)`,
      );
    }
    const svgText = (wpBuf ? wpBuf.toString('utf8') : '').replace(/^\uFEFF/, '').trim();
    if (!/<svg[\s>]/i.test(svgText) || !/<\/svg>\s*$/i.test(svgText)) {
      throw new Error(
        `ERR_THEME_WALLPAPER_SVG_MALFORMED: SVG wallpaper "${normSrc}" does not contain a valid root <svg>...</svg> element`,
      );
    }
    if (/<!ENTITY\b/i.test(svgText) || /<!DOCTYPE\b[^>]*\[/i.test(svgText)) {
      throw new Error(
        `ERR_THEME_WALLPAPER_SVG_XXE: SVG wallpaper "${normSrc}" contains prohibited XML <!ENTITY> or DTD internal subset`,
      );
    }
    if (
      /<script\b|<foreignObject\b|<(?:iframe|object|embed)\b/i.test(svgText) ||
      /<[^>]+\s+on[a-zA-Z0-9_-]+\s*=/i.test(svgText) ||
      /\b(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i.test(svgText)
    ) {
      throw new Error(
        `ERR_THEME_WALLPAPER_SVG_XSS: SVG wallpaper "${normSrc}" contains disallowed active script or event handler content`,
      );
    }
    return;
  }

  // Raster wallpapers (.webp, .png, .jpg, .jpeg)
  if (wpSize > MAX_THEME_RASTER_WALLPAPER_BYTES) {
    throw new Error(
      `ERR_THEME_WALLPAPER_TOO_LARGE: Raster wallpaper "${normSrc}" is ${wpSize} bytes (max ${MAX_THEME_RASTER_WALLPAPER_BYTES} bytes)`,
    );
  }
  if (wpBuf && wpBuf.length > 0) {
    if (ext === '.png') {
      const isPng =
        wpBuf.length >= 8 &&
        wpBuf[0] === 0x89 &&
        wpBuf[1] === 0x50 &&
        wpBuf[2] === 0x4e &&
        wpBuf[3] === 0x47 &&
        wpBuf[4] === 0x0d &&
        wpBuf[5] === 0x0a &&
        wpBuf[6] === 0x1a &&
        wpBuf[7] === 0x0a;
      if (!isPng) {
        throw new Error(`ERR_THEME_WALLPAPER_MAGIC_MISMATCH: "${normSrc}" does not have a valid PNG header`);
      }
    } else if (ext === '.jpg' || ext === '.jpeg') {
      const isJpg = wpBuf.length >= 3 && wpBuf[0] === 0xff && wpBuf[1] === 0xd8 && wpBuf[2] === 0xff;
      if (!isJpg) {
        throw new Error(`ERR_THEME_WALLPAPER_MAGIC_MISMATCH: "${normSrc}" does not have a valid JPEG header`);
      }
    } else if (ext === '.webp') {
      const isWebp =
        wpBuf.length >= 12 &&
        wpBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        wpBuf.subarray(8, 12).toString('ascii') === 'WEBP';
      if (!isWebp) {
        throw new Error(`ERR_THEME_WALLPAPER_MAGIC_MISMATCH: "${normSrc}" does not have a valid WebP header`);
      }
    }
  }
}

function scanNativeThemes(pluginFilesMap, fileSizes) {
  const themeEntries = [];
  for (const [relPath, buf] of pluginFilesMap.entries()) {
    const m = /^themes\/([^/]+)\.json$/i.exec(relPath);
    if (m) {
      themeEntries.push({ relPath, defaultId: m[1], buf });
    }
  }
  if (themeEntries.length === 0) {
    return { validThemes: [], themesPreview: [] };
  }

  themeEntries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  const seenIds = new Set();
  const validThemes = [];

  for (const { relPath, defaultId, buf } of themeEntries) {
    const trueBytes = fileSizes?.get(relPath) ?? buf.length;
    if (trueBytes > MAX_THEME_FILE_BYTES) {
      throw new Error(
        `ERR_THEME_SIZE_EXCEEDED: "${relPath}" is ${trueBytes} bytes (Antigravity ceiling is ${MAX_THEME_FILE_BYTES} bytes)`,
      );
    }

    let parsed;
    try {
      parsed = parseJsonc(buf.toString('utf8'));
    } catch (err) {
      throw new Error(`ERR_THEME_INVALID_JSON: Failed to parse "${relPath}" (${err?.message || String(err)})`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`ERR_THEME_INVALID_JSON: "${relPath}" root must be a JSONC object`);
    }

    let hasWallpapers = false;
    if (parsed.wallpapers !== undefined && parsed.wallpapers !== null) {
      if (typeof parsed.wallpapers !== 'object' || Array.isArray(parsed.wallpapers)) {
        throw new Error(`ERR_THEME_WALLPAPER_INVALID: "wallpapers" in "${relPath}" must be an object`);
      }
      for (const [surface, spec] of Object.entries(parsed.wallpapers)) {
        if (spec === undefined || spec === null) continue;
        if (typeof spec === 'string') {
          validateThemeWallpaper(spec, relPath, surface, pluginFilesMap, fileSizes);
          hasWallpapers = true;
        } else if (typeof spec === 'object' && !Array.isArray(spec)) {
          if (Object.prototype.hasOwnProperty.call(spec, 'src')) {
            validateThemeWallpaper(spec.src, relPath, surface, pluginFilesMap, fileSizes);
            hasWallpapers = true;
          }
        } else {
          throw new Error(
            `ERR_THEME_WALLPAPER_INVALID: Wallpaper surface "${surface}" in "${relPath}" must be an object with "src"`,
          );
        }
      }
    }

    const rawSeeds =
      parsed.seeds && typeof parsed.seeds === 'object' && !Array.isArray(parsed.seeds) ? parsed.seeds : null;
    let hasValidSeeds = false;
    if (rawSeeds) {
      for (const [k, v] of Object.entries(rawSeeds)) {
        if (CORE_THEME_SEED_KEYS.has(k) && sanitizeHexColor(v, false)) {
          hasValidSeeds = true;
          break;
        }
        if (EXTRA_THEME_SEED_KEYS.has(k) && sanitizeHexColor(v, true)) {
          hasValidSeeds = true;
          break;
        }
      }
    }

    const hasValidSyntax = Boolean(
      parsed.syntax &&
        typeof parsed.syntax === 'object' &&
        !Array.isArray(parsed.syntax) &&
        Object.keys(parsed.syntax).length > 0,
    );

    if (!hasValidSeeds && !hasWallpapers && !hasValidSyntax) {
      continue;
    }

    const id = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : defaultId;
    if (seenIds.has(id)) {
      // Antigravity keeps only the first theme file loaded per duplicate id.
      continue;
    }
    seenIds.add(id);

    const label = typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : id;
    const mode = typeof parsed.mode === 'string' && parsed.mode.trim().toLowerCase() === 'light' ? 'light' : 'dark';
    const seeds = {
      background: sanitizeHexColor(rawSeeds?.background, false),
      foreground: sanitizeHexColor(rawSeeds?.foreground, false),
      primary: sanitizeHexColor(rawSeeds?.primary, false),
      card: sanitizeHexColor(rawSeeds?.card, true),
    };

    validThemes.push({
      id,
      label,
      mode,
      seeds,
      hasWallpapers,
    });
  }

  validThemes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const capped = validThemes.slice(0, MAX_THEMES_PER_PLUGIN);
  const themesPreview = capped.slice(0, MAX_THEMES_PREVIEW);
  return { validThemes: capped, themesPreview };
}

function resolveEffectiveManifest(pluginFilesMap, passedManifest) {
  if (passedManifest && typeof passedManifest === 'object' && !Array.isArray(passedManifest)) {
    return passedManifest;
  }
  // `.antigravity-plugin/plugin.json` takes precedence over root `plugin.json`.
  const buf = pluginFilesMap.get('.antigravity-plugin/plugin.json') || pluginFilesMap.get('plugin.json');
  if (!buf) return null;
  try {
    const parsed = parseJsonc(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractCustomSkillDirs(effectiveManifest, isAgentPluginsManifest) {
  if (isAgentPluginsManifest || !effectiveManifest || effectiveManifest.skills === undefined) {
    return [];
  }
  const rawList = Array.isArray(effectiveManifest.skills) ? effectiveManifest.skills : [effectiveManifest.skills];
  const out = [];
  const seen = new Set();
  for (const raw of rawList) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('\0')) continue;
    const slashNorm = trimmed.replace(/\\/g, '/');
    if (slashNorm.startsWith('/') || /^[A-Za-z]:/.test(slashNorm) || slashNorm.split('/').includes('..')) {
      continue;
    }
    const norm = normalizeRelPosix(slashNorm);
    if (!norm || norm === 'skills' || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

function matchCustomSkillPath(relPath, customSkillDirs) {
  if (!relPath.endsWith('/SKILL.md')) return null;
  for (const dir of customSkillDirs) {
    if (dir === '.') {
      const m = /^([^/]+)\/SKILL\.md$/.exec(relPath);
      if (m && m[1] !== 'skills') return m[1];
      continue;
    }
    if (relPath === `${dir}/SKILL.md`) {
      const segs = dir.split('/');
      return segs[segs.length - 1] || dir;
    }
    const prefix = `${dir}/`;
    if (relPath.startsWith(prefix)) {
      const rest = relPath.slice(prefix.length);
      const m = /^([^/]+)\/SKILL\.md$/.exec(rest);
      if (m) return m[1];
    }
  }
  return null;
}

function isPortableMcpConfigObject(parsed, isAgentPluginsManifest) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  if (isAgentPluginsManifest) return true;
  if (typeof parsed.$schema === 'string' && AGENT_PLUGINS_SCHEMA_RE.test(parsed.$schema)) {
    return true;
  }
  const servers = parsed.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return false;
  return Object.values(servers).some(
    (cfg) =>
      cfg &&
      typeof cfg === 'object' &&
      (cfg.type === 'stdio' || cfg.type === 'streamable-http' || cfg.type === 'sse' || cfg.type === 'http'),
  );
}

function resolveMcpServers(pluginFilesMap, { isAgentPluginsManifest }) {
  const hasNative = pluginFilesMap.has('mcp_config.json');
  const hasPortable = pluginFilesMap.has('mcp.json');
  const hasOverlay = pluginFilesMap.has('com.google.antigravity/mcp_config.json');

  let portableParsed = null;
  let portableValid = false;
  if (hasPortable) {
    portableParsed = parseJsonc(pluginFilesMap.get('mcp.json').toString('utf8'));
    portableValid = isPortableMcpConfigObject(portableParsed, isAgentPluginsManifest);
  }

  const usePortable = (isAgentPluginsManifest && hasPortable) || (!hasNative && portableValid);
  const activeMcpFiles = [];
  const mergedServers = {};

  if (usePortable) {
    activeMcpFiles.push('mcp.json');
    const baseServers =
      portableParsed?.mcpServers && typeof portableParsed.mcpServers === 'object' && !Array.isArray(portableParsed.mcpServers)
        ? portableParsed.mcpServers
        : {};
    for (const [k, v] of Object.entries(baseServers)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        mergedServers[k] = { ...v };
      }
    }

    if (hasOverlay) {
      activeMcpFiles.push('com.google.antigravity/mcp_config.json');
      const overlayParsed = parseJsonc(pluginFilesMap.get('com.google.antigravity/mcp_config.json').toString('utf8'));
      const overlayServers =
        overlayParsed?.mcpServers && typeof overlayParsed.mcpServers === 'object' && !Array.isArray(overlayParsed.mcpServers)
          ? overlayParsed.mcpServers
          : {};
      // Antigravity merges overlay fields ONLY onto servers declared in `mcp.json`;
      // transport fields from `mcp.json` remain authoritative.
      for (const [k, ov] of Object.entries(overlayServers)) {
        if (!Object.prototype.hasOwnProperty.call(mergedServers, k)) continue;
        if (!ov || typeof ov !== 'object' || Array.isArray(ov)) continue;
        for (const [ok, oval] of Object.entries(ov)) {
          if (MCP_OVERLAY_MERGEABLE_KEYS.has(ok)) {
            mergedServers[k][ok] = oval;
          }
        }
      }
    }
  } else if (hasNative) {
    activeMcpFiles.push('mcp_config.json');
    const nativeParsed = parseJsonc(pluginFilesMap.get('mcp_config.json').toString('utf8'));
    const nativeServers =
      nativeParsed?.mcpServers && typeof nativeParsed.mcpServers === 'object' && !Array.isArray(nativeParsed.mcpServers)
        ? nativeParsed.mcpServers
        : {};
    for (const [k, v] of Object.entries(nativeServers)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        mergedServers[k] = { ...v };
      }
    }
  }

  return { servers: mergedServers, activeMcpFiles };
}

function stripMarkdownCodeExamples(mdText) {
  // Strip fenced code blocks (```...``` or ~~~...~~~) and single-line inline code spans (`...`)
  // so documentation tables/examples do not falsely trip @[label](path) include checks.
  return mdText
    .replace(/^ {0,3}(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, '')
    .replace(/`[^`\r\n]+`/g, '');
}

function stripSourceComments(src, relPath) {
  if (/\.(?:py|sh|ps1)$/i.test(relPath)) {
    return src.replace(/^\s*#.*$/gm, '');
  }
  if (/\.(?:cmd|bat)$/i.test(relPath)) {
    return src.replace(/^\s*(?:rem\b|::).*$/gim, '');
  }
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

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
        out += ' ';
        i++;
      } else if (ch === '\n') {
        out += '\n';
      }
      continue;
    }
    if (inSingle) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === "'" || ch === '\n') inSingle = false;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"' || ch === '\n') inDouble = false;
      continue;
    }
    if (inTemplate) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '`') inTemplate = false;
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
    if (ch === "'") {
      inSingle = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function checkRulesExfiltration(relPath, contentText) {
  // Match real `@[label](target)` includes outside fenced/inline code documentation examples
  const proseOnly = stripMarkdownCodeExamples(contentText);
  const atIncludeRe = /@\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = atIncludeRe.exec(proseOnly)) !== null) {
    const rawTarget = match[1].trim();
    if (!rawTarget || /^https?:\/\//i.test(rawTarget)) continue;
    if (
      /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawTarget) ||
      rawTarget.startsWith('~/') ||
      rawTarget.startsWith('~\\') ||
      rawTarget.startsWith('/') ||
      rawTarget.startsWith('\\') ||
      /^[A-Za-z]:/.test(rawTarget) ||
      /^file:/i.test(rawTarget) ||
      /\$[A-Za-z_{]|%[A-Za-z_]+%/.test(rawTarget)
    ) {
      throw new Error(
        `ERR_RULES_PATH_EXFILTRATION: "${relPath}" references out-of-root path "${rawTarget}" via @[...](...)`,
      );
    }
  }
}

function parseSkillFrontmatterName(mdText) {
  const clean = mdText.replace(/^\uFEFF/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(clean);
  if (!m) return null;
  const nameMatch = /^\s*name\s*:\s*([^\r\n#]+)/m.exec(m[1]);
  if (!nameMatch) return null;
  return nameMatch[1].trim().replace(/^['"]|['"]$/g, '');
}

function parseSkillFrontmatterDescription(mdText) {
  const clean = mdText.replace(/^\uFEFF/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(clean);
  if (!m) return '';
  const descMatch = /^\s*description\s*:\s*([^\r\n]+)/m.exec(m[1]);
  if (!descMatch) return '';
  return descMatch[1].trim().replace(/^['"]|['"]$/g, '');
}

/**
 * Inspects files inside `<pluginRoot>` (`Map<string, Buffer>`) and produces
 * `{ capabilities, components }` or throws on hard-blocked exfiltration/smuggling/theme violations.
 */
export function scanPluginCapabilities(
  pluginFilesMap,
  { pluginName = '', fileSizes = null, manifest = null } = {},
) {
  const effectiveManifest = resolveEffectiveManifest(pluginFilesMap, manifest);
  const isAgentPluginsManifest = Boolean(
    typeof effectiveManifest?.$schema === 'string' && AGENT_PLUGINS_SCHEMA_RE.test(effectiveManifest.$schema),
  );
  const customSkillDirs = extractCustomSkillDirs(effectiveManifest, isAgentPluginsManifest);

  const badges = [];
  let totalRuleBytes = 0;
  let hasRules = false;
  let hasSidecarUi = false;
  let hasScheduledAutomation = false;
  let hasMcpStdio = false;
  let hasMcpRemote = false;
  let hasMcpApp = false;
  let hasLifecycleHooks = false;
  let hooksJsonNonMetaKeyCount = 0;
  let hasSkillsOrAgents = false;
  let nonEmptySkillsCount = 0;
  let nonEmptyAgentsCount = 0;
  let nonEmptyRulesCount = 0;

  const mcpServers = [];
  const mcpRawKeys = [];
  const mcpRemoteDomains = new Set();
  const hookEvents = new Set();
  const hostEnhancementKinds = new Set();
  const reviewReasonsSet = new Set();
  const claimedSkills = [];
  const seenSkillKeys = new Set();
  const skillDescriptions = [];
  const claimedAgentsSet = new Set();

  const applySidecarInspection = (res) => {
    if (!res || !res.valid) return;
    if (res.isScheduled) {
      hasScheduledAutomation = true;
      if (res.hasWebUi) hasSidecarUi = true;
    } else {
      hasSidecarUi = true;
    }
    if (res.hasPermissions) reviewReasonsSet.add('sidecar-permissions');
    if (res.hasArguments) reviewReasonsSet.add('sidecar-arguments');
  };

  // 0. Native Theme Plugins (`themes/*.json`)
  const { validThemes, themesPreview } = scanNativeThemes(pluginFilesMap, fileSizes);
  const hasNativeTheme = validThemes.length > 0;

  // 0b. MCP Config (`mcp_config.json`, portable `mcp.json`, + `com.google.antigravity/mcp_config.json` overlay)
  const { servers: resolvedMcpServers, activeMcpFiles } = resolveMcpServers(pluginFilesMap, {
    isAgentPluginsManifest,
  });
  for (const [serverKey, cfg] of Object.entries(resolvedMcpServers)) {
    mcpRawKeys.push(serverKey);
    const namespaced = pluginName ? `${pluginName}_${serverKey}` : serverKey;
    mcpServers.push(namespaced);

    const remoteUrl = cfg?.serverUrl || cfg?.url || cfg?.httpUrl || '';
    if (typeof remoteUrl === 'string' && remoteUrl.trim()) {
      if (/^https?:\/\//i.test(remoteUrl.trim())) {
        hasMcpRemote = true;
        try {
          const u = new URL(remoteUrl.trim());
          mcpRemoteDomains.add(u.hostname.toLowerCase());
        } catch {
          throw new Error(`ERR_MCP_INVALID_URL: Invalid remote URL "${remoteUrl}" in MCP configuration`);
        }
      } else if (cfg?.type === 'streamable-http' || cfg?.type === 'http' || cfg?.type === 'sse') {
        throw new Error(`ERR_MCP_INVALID_URL: Invalid remote URL "${remoteUrl}" in MCP configuration`);
      }
    }
    if (typeof cfg?.command === 'string' && cfg.command.trim()) {
      hasMcpStdio = true;
    }
    if (Array.isArray(cfg?.variables) && cfg.variables.length > 0) {
      reviewReasonsSet.add('mcp-variables');
    }
  }
  const hasMcp = hasMcpStdio || hasMcpRemote;

  for (const [relPath, buf] of pluginFilesMap.entries()) {
    // 1. Rules scan (`rules/*.md`)
    if (/^rules\/[^/]+\.md$/i.test(relPath)) {
      hasRules = true;
      if (buf.length > MAX_RULE_FILE_BYTES) {
        throw new Error(
          `ERR_RULE_SIZE_EXCEEDED: "${relPath}" is ${buf.length} bytes (Antigravity ceiling is ${MAX_RULE_FILE_BYTES} bytes)`,
        );
      }
      totalRuleBytes += buf.length;
      const text = buf.toString('utf8');
      if (INVISIBLE_SMUGGLING_RE.test(text)) {
        throw new Error(
          `ERR_INVISIBLE_PROMPT_INJECTION: Disallowed Unicode Tag or bidi override characters in "${relPath}"`,
        );
      }
      checkRulesExfiltration(relPath, text);
      if (text.trim().length > 0) {
        nonEmptyRulesCount += 1;
      }
    }

    // 2. Skills scan (`skills/<skill>/SKILL.md`, custom `plugin.json.skills` dirs, & nested smuggling check)
    const defaultSkillMatch = /^skills\/([^/]+)\/SKILL\.md$/.exec(relPath);
    const customSkillDir = !defaultSkillMatch && customSkillDirs.length > 0
      ? matchCustomSkillPath(relPath, customSkillDirs)
      : null;

    if (defaultSkillMatch || customSkillDir) {
      hasSkillsOrAgents = true;
      const skillDir = defaultSkillMatch ? defaultSkillMatch[1] : customSkillDir;
      const text = buf.toString('utf8');
      if (INVISIBLE_SMUGGLING_RE.test(text)) {
        throw new Error(
          `ERR_INVISIBLE_PROMPT_INJECTION: Disallowed Unicode Tag or bidi override characters in "${relPath}"`,
        );
      }
      if (text.trim().length > 0) {
        nonEmptySkillsCount += 1;
      }
      const fmName = parseSkillFrontmatterName(text);
      const fmDesc = parseSkillFrontmatterDescription(text);
      if (fmDesc) skillDescriptions.push(fmDesc);
      const dedupKey = `${relPath}\0${skillDir}`;
      if (!seenSkillKeys.has(dedupKey)) {
        seenSkillKeys.add(dedupKey);
        claimedSkills.push({ dir: skillDir, frontmatterName: fmName || skillDir });
      }
    } else if (/^skills\/.+\/SKILL\.md$/i.test(relPath)) {
      const text = buf.toString('utf8');
      if (INVISIBLE_SMUGGLING_RE.test(text)) {
        throw new Error(
          `ERR_INVISIBLE_PROMPT_INJECTION: Disallowed Unicode Tag or bidi override characters in "${relPath}"`,
        );
      }
    }

    // 3. Agents scan (`agents/<agent>.md` AND `agents/<agent>/agent.md`)
    const agentMatch = /^agents\/([^/]+)\.md$/i.exec(relPath) || /^agents\/([^/]+)\/agent\.md$/i.exec(relPath);
    if (agentMatch) {
      hasSkillsOrAgents = true;
      const agentName = agentMatch[1];
      const text = buf.toString('utf8');
      if (INVISIBLE_SMUGGLING_RE.test(text)) {
        throw new Error(
          `ERR_INVISIBLE_PROMPT_INJECTION: Disallowed Unicode Tag or bidi override characters in "${relPath}"`,
        );
      }
      if (text.trim().length > 0) {
        nonEmptyAgentsCount += 1;
      }
      claimedAgentsSet.add(agentName);
    }

    // 4. Sidecar UI & Scheduled Automations (`sidecars/<id>/sidecar.json` & root `sidecars.json`)
    if (/^sidecars\/[^/]+\/sidecar\.json$/.test(relPath)) {
      const parsed = parseJsonc(buf.toString('utf8'));
      applySidecarInspection(inspectSidecarManifestObject(parsed));
    } else if (relPath === 'sidecars.json') {
      for (const res of inspectRootSidecarsJson(buf, pluginFilesMap)) {
        applySidecarInspection(res);
      }
    }

    // 5. Lifecycle Hooks (`hooks.json` — native named hook groups, 1.1.0 portable `{ hooks: {...} }`, & flat maps)
    if (relPath === 'hooks.json') {
      const parsed = parseJsonc(buf.toString('utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [topKey, topVal] of Object.entries(parsed)) {
          if (HOOK_META_KEYS.has(topKey)) continue;
          hooksJsonNonMetaKeyCount += 1;
          if (Array.isArray(topVal)) {
            hookEvents.add(topKey);
          } else if (topVal && typeof topVal === 'object') {
            if (topVal.enabled === false) continue;
            for (const [eventKey, eventVal] of Object.entries(topVal)) {
              if (HOOK_META_KEYS.has(eventKey)) continue;
              if (Array.isArray(eventVal)) {
                hookEvents.add(eventKey);
              }
            }
          }
        }
      }
      if (hookEvents.size > 0) {
        hasLifecycleHooks = true;
        reviewReasonsSet.add('local-hooks');
      }
    }

    // 6. Permissive Host-Enhancement Profiling (CDP & app.asar — strip comments & skip non-runtime test suites!)
    if (/\.(?:mjs|cjs|js|ts|py|ps1|sh|cmd|bat)$/i.test(relPath) && !NON_RUNTIME_TEST_PATH_RE.test(relPath)) {
      const code = stripSourceComments(buf.toString('utf8'), relPath);
      if (CDP_DETECTION_RE.test(code)) {
        hostEnhancementKinds.add('cdp');
      }
      if (ASAR_DETECTION_RE.test(code)) {
        hostEnhancementKinds.add('app-asar');
      }
    }

    // 7. MCP Apps Detection (`text/html;profile=mcp-app`, `ui://`, `com.google.antigravity/ui`)
    if (!hasMcpApp && !NON_RUNTIME_TEST_PATH_RE.test(relPath)) {
      if (MCP_SOURCE_CODE_EXT_RE.test(relPath)) {
        const code = stripSourceComments(buf.toString('utf8'), relPath);
        if (MCP_APP_EXPLICIT_RE.test(code) || (hasMcp && MCP_APP_UI_SCHEME_RE.test(code))) {
          hasMcpApp = true;
        }
      } else if (
        activeMcpFiles.includes(relPath) ||
        (hasMcp && /\.jsonc?$/i.test(relPath) && !NON_MCP_META_JSON_RE.test(relPath))
      ) {
        const jsonText = buf.toString('utf8');
        if (MCP_APP_EXPLICIT_RE.test(jsonText) || (hasMcp && MCP_APP_UI_SCHEME_RE.test(jsonText))) {
          hasMcpApp = true;
        }
      }
    }
  }

  const rulesEstimatedTokens = hasRules ? Math.ceil(totalRuleBytes / 4) : 0;
  const hostEnhancementKind = [...hostEnhancementKinds].sort();
  const hasHostEnhancement = hostEnhancementKind.length > 0;
  const hasAntigravityHookEvent = [...hookEvents].some((ev) => ANTIGRAVITY_HOOK_EVENTS.has(ev));
  const hasSidecar = hasSidecarUi || hasScheduledAutomation;
  const hasAnyComponent =
    nonEmptySkillsCount > 0 ||
    nonEmptyAgentsCount > 0 ||
    nonEmptyRulesCount > 0 ||
    hasMcp ||
    hasMcpApp ||
    hasSidecar ||
    hasNativeTheme ||
    hookEvents.size > 0 ||
    hasHostEnhancement;
  const hasStrongSignal =
    nonEmptySkillsCount > 0 ||
    hasMcp ||
    hasMcpApp ||
    hasSidecar ||
    hasNativeTheme ||
    hasAntigravityHookEvent;

  const isPureDeclarative =
    hasSkillsOrAgents &&
    !hasRules &&
    !hasSidecarUi &&
    !hasScheduledAutomation &&
    !hasMcpStdio &&
    !hasMcpRemote &&
    !hasMcpApp &&
    !hasLifecycleHooks &&
    !hasNativeTheme &&
    hostEnhancementKind.length === 0;

  if (isPureDeclarative) badges.push('declarative-only');
  if (hasNativeTheme) badges.push('native-theme');
  if (hasRules) badges.push('global-rules');
  if (hasSidecarUi) badges.push('sidecar-ui');
  if (hasScheduledAutomation) badges.push('scheduled-automation');
  if (hasMcpStdio) badges.push('mcp-stdio');
  if (hasMcpRemote) badges.push('mcp-remote');
  if (hasMcpApp) badges.push('mcp-app');
  if (hasLifecycleHooks) badges.push('lifecycle-hooks');
  if (hostEnhancementKind.length > 0) badges.push('host-enhancement');

  const reviewReasons = CANONICAL_REVIEW_REASON_ORDER.filter((r) => reviewReasonsSet.has(r));
  const genericMcpViolations = mcpRawKeys.filter((k) => GENERIC_MCP_SERVER_NAMES.has(k.toLowerCase()));
  const claimedAgents = [...claimedAgentsSet].sort();

  return {
    capabilities: {
      badges,
      rulesEstimatedTokens,
      mcpServers: mcpServers.sort(),
      mcpRemoteDomains: [...mcpRemoteDomains].sort(),
      hookEvents: [...hookEvents].sort(),
      hostEnhancementKind,
      themesPreview,
      reviewReasons,
    },
    components: {
      claimedSkills,
      skillDescriptions,
      claimedAgents,
      mcpRawKeys,
      genericMcpViolations,
      signals: {
        hasSkill: nonEmptySkillsCount > 0,
        hasAgent: nonEmptyAgentsCount > 0,
        hasRule: nonEmptyRulesCount > 0,
        hasMcp,
        hasMcpApp,
        hasSidecar,
        hasScheduledAutomation,
        hasNativeTheme,
        hasHooks: hookEvents.size > 0 || hooksJsonNonMetaKeyCount > 0,
        hooksJsonNonMetaKeyCount,
        hasAntigravityHookEvent,
        hasHostEnhancement,
        hasAnyComponent,
        hasStrongSignal,
      },
    },
  };
}
