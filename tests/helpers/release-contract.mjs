import { expect } from 'vitest';

// A historical fix requires at least its asset revision, not that revision forever.
export function expectAssetAtLeast(html, filename, minimum) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const references = Array.from(doc.querySelectorAll('script[src], link[href]'), (el) =>
    new URL(el.getAttribute('src') || el.getAttribute('href'), 'https://matos.example.invalid'),
  ).filter((url) => url.origin === 'https://matos.example.invalid' && url.pathname === '/' + filename);
  expect(references, filename).toHaveLength(1);
  const version = references[0].searchParams.get('v') || '';
  expect(version, filename).toMatch(/^\d+(?:-\d+)*$/);
  const actual = version.split('-').map(Number);
  const floor = minimum.split('-').map(Number);
  const difference = Array.from({ length: Math.max(actual.length, floor.length) }, (_, i) =>
    (actual[i] || 0) - (floor[i] || 0),
  ).find((number) => number !== 0) || 0;
  expect(difference, filename + ': ' + version + ' < ' + minimum).toBeGreaterThanOrEqual(0);
}

// Execute the two production menu definitions in load order, without booting the app.
export function readRoleMenu(app, ui) {
  const definitions = app.slice(app.indexOf('var adminMenus='), app.indexOf('var tables='));
  const overrides = ui.slice(ui.indexOf('var adminBaseMenus='), ui.indexOf('// Liga cada tela'));
  expect(definitions).toContain('function matosMenuForRole(');
  expect(overrides).toContain('window.consultaMenus=');
  return new Function('window', definitions + '\n' + overrides + '\nreturn matosMenuForRole;')({});
}
