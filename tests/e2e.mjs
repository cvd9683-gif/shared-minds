// Playwright walkthrough of all 3 steps. Captures screenshots to /workspace/previews/temp-check/.
//   BASE_URL=http://localhost:3000 npm run e2e
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const OUT = process.env.SHOT_DIR || '/workspace/previews/temp-check';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const problems = [];
const apiCalls = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('response', (r) => { if (r.url().includes('/api/')) apiCalls.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${r.url()}`); });

const step = (s) => console.log(`• ${s}`);
const shot = async (name) => { await page.screenshot({ path: `${OUT}/${name}` }); step(`screenshot ${OUT}/${name}`); };

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.getByRole('button', { name: /Begin/ }).waitFor();
await page.waitForFunction(() => !document.querySelector('.intro .btn.primary')?.disabled);
await page.waitForTimeout(1200);
step('intro loaded');
await page.getByRole('button', { name: /Begin/ }).click();

// Step 1 — six warm-up takes
const plan = [['Agree', 78], ['Agree', 55], ['Disagree', 40], ['Disagree', 30], ['Agree', 22], ['Disagree', 10]];
for (let i = 0; i < 6; i++) {
  const [vote, guess] = plan[i];
  await page.locator('.warm .take-text').waitFor();
  const text = await page.locator('.warm .take-text').innerText();
  await page.getByRole('button', { name: vote, exact: true }).click();
  const slider = page.locator('#guess');
  await slider.focus();
  const cur = Number(await slider.inputValue());
  const key = guess > cur ? 'ArrowRight' : 'ArrowLeft';
  for (let k = 0; k < Math.abs(guess - cur); k++) await page.keyboard.press(key);
  if (Number(await slider.inputValue()) !== guess) throw new Error('slider did not move');
  if (i === 0) { await page.waitForTimeout(1400); await shot('01-warmup.png'); }
  await page.getByRole('button', { name: /Lock in/ }).click();
  await page.locator('.reveal').waitFor();
  const pct = await page.locator('.reveal-num b').innerText();
  step(`warm-up ${i + 1}: "${text}" → ${vote}, guess ${guess}%, crowd ${pct}`);
  if (i === 2) { await page.waitForTimeout(900); await shot('02-warmup-reveal.png'); }
  await page.getByRole('button', { name: /Next take|Drop your take/ }).click();
}

// Step 2 — drop a take (validation first)
await page.locator('.drop textarea').waitFor();
const submit = page.getByRole('button', { name: /Place it on the map/ });
if (!(await submit.isDisabled())) throw new Error('empty take should not be submittable');
await page.locator('.drop textarea').fill('My email is someone@example.com');
await submit.click();
await page.locator('.drop .error').waitFor();
step(`moderation rejection shown: "${await page.locator('.drop .error').innerText()}"`);
await page.locator('.drop textarea').fill('');
await page.locator('.drop textarea').type('Airport carpet is the most beautiful design object in America.', { delay: 8 });
await page.waitForTimeout(1300);
await shot('03-drop-take.png');
await submit.click();

// Step 3 — path replay
await page.locator('.caption').waitFor({ timeout: 10000 });
step('path replay started');
await page.waitForFunction(() => (window.__tempcheck?.pathStep || 0) >= 7 && window.__tempcheck.pathDone === false, null, { timeout: 20000 });
await page.waitForTimeout(1300);
const labelCheck = await page.evaluate(() => {
  const r = window.__tempcheck.labelRects || [];
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  let n = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (hit(r[i], r[j])) n++;
  return { labels: r.length, overlaps: n, forced: r.filter((x) => x.forced).length };
});
step(`path labels: ${labelCheck.labels} placed, ${labelCheck.overlaps} overlapping pairs, ${labelCheck.forced} forced`);
if (labelCheck.overlaps || labelCheck.forced) throw new Error('label collision on the path overlay');
await shot('04-path-replay.png');
await page.locator('.panel.result').waitFor({ timeout: 10000 });
const heat = await page.locator('.temp-num').innerText();
step(`own take landed, heat ${heat.replace(/\s+/g, '')}`);
await page.getByRole('button', { name: 'Replay path' }).first().click();
await page.locator('.caption').waitFor();
step('replay path works');
await page.getByRole('button', { name: 'Skip' }).click();
await page.locator('.panel.result').waitFor({ timeout: 10000 });
await page.getByRole('button', { name: /Explore the map/ }).click();

// Explore — zoom + pan + hover
await page.getByRole('button', { name: 'Reset view' }).click();
await page.waitForTimeout(1000);
await page.mouse.move(720, 450);
for (let k = 0; k < 4; k++) { await page.mouse.wheel(0, -260); await page.waitForTimeout(60); }
await page.mouse.move(700, 450); await page.mouse.down(); await page.mouse.move(640, 420, { steps: 8 }); await page.mouse.up();
await page.waitForTimeout(500);
// pick a take visible near the middle with a warm heat and hover it
const target = await page.evaluate(() => {
  const m = window.__tempcheck;
  const cands = m.takes.map((t) => { const [x, y] = m.w2s(t.x, t.y); return { t, x, y }; })
    .filter((c) => c.x > 520 && c.x < 1000 && c.y > 260 && c.y < 640);
  cands.sort((a, b) => Math.abs(a.t.h - 0.55) - Math.abs(b.t.h - 0.55));
  const c = cands[0];
  return c ? { x: c.x, y: c.y, text: c.t.text } : null;
});
if (!target) throw new Error('no take visible to hover');
await page.mouse.move(target.x - 40, target.y + 30);
await page.mouse.move(target.x + 2, target.y + 1, { steps: 10 });
await page.locator('.tooltip').waitFor();
await page.waitForTimeout(250);
const tip = await page.locator('.tooltip p').innerText();
step(`hover tooltip: "${tip}" (zoom ${(await page.evaluate(() => window.__tempcheck.view.zoom)).toFixed(2)})`);
await shot('05-explore-hover.png');

// perf sample: average frame time while panning
const fps = await page.evaluate(async () => {
  const m = window.__tempcheck; let frames = 0; const t0 = performance.now();
  await new Promise((res) => { const tick = () => { frames++; m.view = { ...m.view, cx: m.view.cx + 0.002 }; if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else res(); }; requestAnimationFrame(tick); });
  return frames / ((performance.now() - t0) / 1000);
});
step(`pan perf ≈ ${fps.toFixed(0)} fps (headless, 2x DPR)`);

// Blind mode: legend caption hidden
const blindCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const blind = await blindCtx.newPage();
blind.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`); });
await blind.goto(BASE + '/?blind=1', { waitUntil: 'networkidle' });
await blind.waitForFunction(() => !document.querySelector('.intro .btn.primary')?.disabled);
await blind.waitForTimeout(1500);
const capBlind = await blind.locator('.legend figcaption').count();
const capNormal = await page.locator('.legend figcaption').count();
step(`?blind=1 caption count: ${capBlind} (normal: ${capNormal})`);
if (capBlind !== 0 || capNormal !== 1) throw new Error('blind mode caption check failed');
await blind.screenshot({ path: `${OUT}/06-blind-mode.png` }); step(`screenshot ${OUT}/06-blind-mode.png`);

// Recirculation: a fresh visitor (new browser, no localStorage) gets submitted takes in Step 1
let found = null;
for (let attempt = 0; attempt < 6 && !found; attempt++) {
  await blind.goto(BASE, { waitUntil: 'networkidle' });
  await blind.waitForFunction(() => !document.querySelector('.intro .btn.primary')?.disabled);
  await blind.getByRole('button', { name: /Begin/ }).click();
  for (let i = 0; i < 6; i++) {
    await blind.locator('.warm .take-text').waitFor();
    if (await blind.locator('.warm .tag').count()) {
      found = { i: i + 1, tag: await blind.locator('.warm .tag').innerText(), text: await blind.locator('.warm .take-text').innerText() };
      await blind.waitForTimeout(1400);
      await blind.screenshot({ path: `${OUT}/07-recirculated-warmup.png` });
      break;
    }
    await blind.getByRole('button', { name: 'Agree', exact: true }).click();
    await blind.getByRole('button', { name: /Lock in/ }).click();
    await blind.getByRole('button', { name: /Next take|Drop your take/ }).click();
  }
}
if (!found) throw new Error('submitted take never recirculated into the warm-up');
step(`recirculated: warm-up card ${found.i} tagged "${found.tag}": "${found.text}"`);
step(`screenshot ${OUT}/07-recirculated-warmup.png`);
await blindCtx.close();

console.log('\nAPI calls:\n  ' + [...new Set(apiCalls)].join('\n  '));
const real = problems.filter((p) => !(p.includes('422') && (p.includes('/api/place') || p.includes('Unprocessable'))));
console.log(real.length ? `\nConsole/network problems:\n  ${real.join('\n  ')}` : '\nConsole: clean (no errors/warnings; the only 4xx is the intentional 422 moderation test)');
await browser.close();
if (real.length) process.exit(1);
