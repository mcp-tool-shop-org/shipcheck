import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const siteDir = join(__dirname, '..', 'site');
const readSite = (rel) => readFileSync(join(siteDir, rel), 'utf8');

function srgbToLinear(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function contrastRatio(fgHex, bgHex) {
  const lum = (hex) => {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
  };
  const l1 = lum(fgHex);
  const l2 = lum(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('shipcheck site accessibility guards (GG5)', () => {
  it('[cb0ab0f8] secondary CTA button border meets >= 3:1 non-text contrast in dark and light themes', () => {
    const css = readSite('src/styles/starlight-custom.css');
    const darkMatch = css.match(/:root,\s*:root\[data-theme='dark'\]\s*\{([\s\S]*?)\}/);
    const lightMatch = css.match(/:root\[data-theme='light'\]\s*\{([\s\S]*?)\}/);
    assert.ok(darkMatch, 'missing dark token block');
    assert.ok(lightMatch, 'missing light token block');

    const getToken = (block, name) => block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    const darkBorder = getToken(darkMatch[1], '--sc-btn-secondary-border');
    const darkBg = getToken(darkMatch[1], '--sc-btn-secondary-bg');
    const darkCanvas = getToken(darkMatch[1], '--sl-color-bg');
    assert.ok(darkBorder && darkBg && darkCanvas);
    assert.ok(contrastRatio(darkBorder, darkBg) >= 3, `dark border on btn bg < 3:1 (${darkBorder} on ${darkBg})`);
    assert.ok(contrastRatio(darkBorder, darkCanvas) >= 3, `dark border on canvas < 3:1 (${darkBorder} on ${darkCanvas})`);

    const lightBorder = getToken(lightMatch[1], '--sc-btn-secondary-border');
    const lightBg = getToken(lightMatch[1], '--sc-btn-secondary-bg');
    assert.ok(lightBorder && lightBg);
    assert.ok(contrastRatio(lightBorder, lightBg) >= 3, `light border on btn bg < 3:1 (${lightBorder} on ${lightBg})`);
  });

  it('[b15a5606] Starlight Search.astro wires polite live status announcements for .pagefind-ui__message', () => {
    const search = readSite('src/components/Search.astro');
    assert.match(search, /\.pagefind-ui__message/);
    assert.match(search, /setAttribute\('role',\s*'status'\)/);
    assert.match(search, /setAttribute\('aria-live',\s*'polite'\)/);
    assert.match(search, /MutationObserver/);
    assert.match(search, /data-search-live/);
  });

  it('[f11d36c1] wraps Starlight markdown tables in keyboard-focusable horizontal scroll regions', () => {
    const config = readSite('astro.config.mjs');
    assert.match(config, /accessibleTablesIntegration/);
    assert.match(config, /sl-table-scroll/);
    assert.match(config, /tabindex="0"/);
    assert.match(config, /role="region"/);

    const css = readSite('src/styles/starlight-custom.css');
    assert.match(css, /\.sl-markdown-content\s+\.sl-table-scroll\s*\{[^}]*overflow-x:\s*auto/);
    assert.match(css, /\.sl-markdown-content\s+\.sl-table-scroll:focus-visible/);
  });
});
