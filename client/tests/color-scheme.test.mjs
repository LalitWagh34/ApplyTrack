import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../src/styles/index.css', import.meta.url), 'utf8');
const rgb = hex => hex.replace('#', '').match(/../g).map(channel => parseInt(channel, 16));
function luminance(channels) {
  const values = channels.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
}
function contrast(foreground, background) {
  const values = [luminance(rgb(foreground)), luminance(background)].sort((a, b) => b - a);
  return (values[0] + .05) / (values[1] + .05);
}
const themes = [['light', /:root\s*\{([^}]+)\}/], ['dark', /\[data-theme='dark'\]\s*\{([^}]+)\}/]];
for (const [theme, pattern] of themes) {
  const tokens = Object.fromEntries([...css.match(pattern)[1].matchAll(/--([a-z-]+):\s*(#[a-f\d]{6})/gi)].map(match => [match[1], match[2]]));
  test(`${theme} theme: small text and status labels meet 4.5:1 against workspace surfaces`, () => {
    for (const background of ['bg-app', 'bg-surface', 'bg-subtle', 'bg-elevated', 'accent-subtle']) {
      for (const foreground of ['text-primary', 'text-secondary', 'text-muted', 'accent', 'stage-applied', 'stage-oa', 'stage-interview', 'stage-offer', 'stage-rejected', 'stage-ghosted']) {
        const ratio = contrast(tokens[foreground], rgb(tokens[background]));
        assert.ok(ratio >= 4.5, `${foreground} on ${background}: ${ratio.toFixed(2)}`);
      }
    }
  });
  test(`${theme} theme: filled buttons and warning counts retain readable foreground colours`, () => {
    for (const background of ['action-bg', 'action-hover']) assert.ok(contrast(tokens['action-text'], rgb(tokens[background])) >= 4.5);
    assert.ok(contrast(tokens['on-warning'], rgb(tokens['stage-oa'])) >= 4.5);
  });
  test(`${theme} theme: status pills remain readable on their translucent backgrounds`, () => {
    for (const [status, tint] of [['applied', '#3b82f6'], ['oa', '#f59e0b'], ['interview', '#06b6d4'], ['offer', '#10b981'], ['rejected', '#f43f5e']]) {
      for (const base of ['bg-surface', 'bg-subtle', 'accent-subtle']) {
        const background = rgb(tint).map((channel, index) => .12 * channel + .88 * rgb(tokens[base])[index]);
        const ratio = contrast(tokens[`stage-${status}`], background);
        assert.ok(ratio >= 4.5, `${status} pill on ${base}: ${ratio.toFixed(2)}`);
      }
    }
  });
}
