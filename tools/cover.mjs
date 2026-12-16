// Renders the itch.io cover (630x500) from tools/cover.html to itch/cover.png.
// Run after art changes: node tools/cover.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const server = await serve('.');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 630, height: 500 } });
page.on('pageerror', (e) => { console.error(e); process.exitCode = 1; });
await page.goto(`http://127.0.0.1:${server.address().port}/tools/cover.html`);
await page.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
fs.mkdirSync('itch', { recursive: true });
await page.screenshot({ path: 'itch/cover.png' });
await browser.close();
server.close();
console.log('saved itch/cover.png (630x500)');
