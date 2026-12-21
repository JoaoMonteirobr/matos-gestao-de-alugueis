import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('application shell', () => {
  test('loads critical observability and motion assets', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    expect(html).toContain('/observability.js');
    expect(html).toContain('/motion-system.js');
    expect(html).toContain('manifest.webmanifest');
  });
  test('does not expose retired generator assets and preserves contract documents', () => {
    const root = process.cwd();
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const assets = JSON.parse(fs.readFileSync(path.join(root, 'cloudflare/public-assets.json'), 'utf8'));
    for (const asset of ['contract-generator.js', 'contract-generator.css', 'logo-casa-matos.png']) {
      expect(html).not.toContain(asset);
      expect(assets).not.toContain(asset);
      expect(fs.existsSync(path.join(root, asset))).toBe(false);
    }
    expect(html).toContain('/contract-pdfs.js');
    expect(assets).toContain('contract-pdfs.js');
    expect(fs.existsSync(path.join(root, 'contract-pdfs.js'))).toBe(true);
  });
});
