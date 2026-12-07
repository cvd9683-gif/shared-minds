// Playwright walkthrough of the redesigned flow. Screenshots go to /workspace/previews/temp-check/.
//   BASE_URL=http://localhost:3000 npm run e2e
// Covers: blind Step 1 + unified temperature slider, guess-vs-actual reveal, Step 2 prediction,
// Step 3 zoom-in landing reveal + optional 6-vote path, ambient motion, coordinate-coloured cursor,
// one-shot localStorage limit, /?take=<id> check-back, ?reset=1, ?blind=1, 390px mobile.
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const OUT = process.env.SHOT_DIR || '/workspace/previews/temp-check';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const problems = [];
const apiCalls = [];
function watch(page, tag) {
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`[${tag}] ${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[${tag}] pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.url().includes('/api/')) apiCalls.push(`${r.request().method()} ${new URL(r.url()).pathname.replace(/\/u[0-9a-f]{12}$/, '/<id>')} ${r.status()}`);
    if (r.status() >= 400) problems.push(`[${tag}] HTTP ${r.status()} ${r.url()}`);
  });
}
const step = (s) => console.log(`• ${s}`);
const assert = (c, msg) => { if (!c) throw new Error(msg); };
const overlapsIn = (rects) => {
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  let n = 0; for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) if (hit(rects[i], rects[j])) n++;
  return n;
};
async function setSlider(page, sel, value) {
  const s = page.locator(sel);
  await s.focus();
  const cur = Number(await s.inputValue());
  const key = value > cur ? 'ArrowRight' : 'ArrowLeft';
  for (let k = 0; k < Math.abs(value - cur); k++) await page.keyboard.press(key);
  assert(Number(await s.inputValue()) === value, `${sel} did not move to ${value}`);
}
// labels/boxes drawn on the canvas must not sit under UI panels
async function uiClear(page, rectsExpr) {
  return page.evaluate((expr) => {
    const m = window.__tempcheck; const rects = eval(expr) || [];
    const ui = [...document.querySelectorAll('.panel, .dock, .legend, .controls, .brand, .steps')].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
    const hit = (a, b) => a.x < b.left + b.width && b.left < a.x + a.w && a.y < b.top + b.height && b.top < a.y + a.h;
    return rects.filter((r) => ui.some((u) => hit(r, u))).length;
  }, rectsExpr);
}


// DOM chrome must not collide: panels vs legend / controls / steps / brand / dock, and no clipped panel content
async function layoutCheck(page, where) {
  const r = await page.evaluate(() => {
    const vis = (e) => { const cs = getComputedStyle(e); const b = e.getBoundingClientRect(); return cs.visibility !== 'hidden' && cs.display !== 'none' && b.width > 0 && b.height > 0; };
    const els = (sel) => [...document.querySelectorAll(sel)].filter(vis);
    const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const out = [];
    for (const p of els('.panel')) {
      const pr = p.getBoundingClientRect();
      for (const sel of ['.legend', '.controls', '.steps', '.brand', '.dock', '.count']) for (const e of els(sel)) if (hit(pr, e.getBoundingClientRect())) out.push(`panel×${sel}`);
      if (!(innerWidth <= 760 && p.classList.contains('result')) && p.scrollHeight > p.clientHeight + 2) out.push(`panel scrolls (${p.scrollHeight} > ${p.clientHeight})`);
      if (pr.bottom > innerHeight + 1 || pr.top < -1) out.push('panel off-screen');
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push('horizontal overflow');
    return out;
  });
  assert(!r.length, `${where}: layout collision ${r.join(', ')}`);
}

// Runs Step 1 + Step 2 in a page; returns the placed take id.
async function runFlow(page, { shots = false, take = 'Airport carpet is the most beautiful design object in America.', predict = 72 } = {}) {
  await page.getByRole('button', { name: /Begin/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.intro .btn.primary')?.disabled);
  await page.waitForTimeout(900);
  await page.getByRole('button', { name: /Begin/ }).click();
  const plan = [['Agree', 20], ['Agree', 35], ['Disagree', 60], ['Disagree', 70], ['Agree', 45], ['Disagree', 90]];
  for (let i = 0; i < 6; i++) {
    const [vote, temp] = plan[i];
    await page.locator('.warm .take-text').waitFor();
    const text = await page.locator('.warm .take-text').innerText();
    await page.waitForTimeout(250);
    const blind = await page.evaluate(() => ({ focus: !!window.__tempcheck.focus, cls: document.querySelector('.panel.warm').className }));
    assert(!blind.focus && blind.cls.includes('is-blind'), `warm-up ${i + 1}: take location visible before voting`);
    await page.getByRole('button', { name: vote, exact: true }).click();
    await setSlider(page, '#guess', temp);
    const implied = await page.locator('.tslider-word').innerText();
    assert(implied.includes(`${100 - temp}% AGREE`), `implied % not tied to temperature (${implied})`);
    if (shots && i === 0) {
      await page.waitForTimeout(1300);
      assert(!(await page.evaluate(() => !!window.__tempcheck.focus)), 'focus drawn while blind');
      await layoutCheck(page, 'warm-up blind');
      await page.screenshot({ path: `${OUT}/01-warmup-blind.png` }); step(`screenshot ${OUT}/01-warmup-blind.png`);
    }
    await page.getByRole('button', { name: /Lock in/ }).click();
    await page.locator('.reveal').waitFor();
    await page.waitForFunction(() => !!window.__tempcheck.focus, null, { timeout: 4000 });
    const nums = await page.locator('.tcompare-nums b').allInnerTexts();
    const pct = await page.locator('.reveal-num b').innerText();
    assert(nums[0] === `${temp}°`, `reveal shows guess ${nums[0]} not ${temp}°`);
    assert(Number(nums[1].replace('°', '')) === 100 - Number(pct.replace('%', '')), 'actual temperature should be 100 - crowd agree %');
    if (shots) step(`warm-up ${i + 1}: "${text}" → ${vote}, guessed ${temp}°, actual ${nums[1]} (crowd ${pct} agree); map spot revealed only after lock-in`);
    await layoutCheck(page, `warm-up ${i + 1} reveal`);
    if (shots && i === 2) { await page.waitForTimeout(1500); await page.screenshot({ path: `${OUT}/02-warmup-reveal.png` }); step(`screenshot ${OUT}/02-warmup-reveal.png`); }
    await page.getByRole('button', { name: /Next take|Drop your take/ }).click();
  }
  await page.locator('.drop textarea').waitFor();
  const submit = page.locator('.drop button[type=submit]');
  assert(await submit.isDisabled(), 'empty take should not be submittable');
  if (shots) {
    await page.locator('.drop textarea').fill('My email is someone@example.com');
    await submit.click();
    await page.locator('.drop .error').waitFor();
    step(`moderation rejection shown: "${await page.locator('.drop .error').innerText()}"`);
    await page.locator('.drop textarea').fill('');
  }
  await page.locator('.drop textarea').type(take, { delay: 4 });
  await setSlider(page, '#predict', predict);
  assert((await submit.innerText()).includes(`${predict}°`), 'submit button should echo the prediction');
  await layoutCheck(page, 'drop');
  if (shots) { await page.waitForTimeout(1400); await page.screenshot({ path: `${OUT}/03-drop-take-predict.png` }); step(`screenshot ${OUT}/03-drop-take-predict.png`); }
  await submit.click();
  await page.locator('.panel.result .live-status').waitFor({ timeout: 12000 });
  return page.evaluate(() => JSON.parse(localStorage.getItem('tc-run')).take.id);
}

// ================= desktop =================
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
watch(page, 'desktop');
await page.goto(BASE + '/?reset=1', { waitUntil: 'networkidle' });

// ambient thermal motion
await page.waitForTimeout(800);
const amb = await page.evaluate(async () => {
  const m = window.__tempcheck; const a = m.ambientLevel;
  await new Promise((r) => setTimeout(r, 1200));
  return { on: m.ambient, a, b: m.ambientLevel };
});
assert(amb.on && amb.a > 0 && Math.abs(amb.a - amb.b) > 1e-4, 'ambient heat shimmer is not animating');
const px1 = await page.screenshot({ clip: { x: 700, y: 200, width: 500, height: 400 } });
await page.waitForTimeout(700);
const px2 = await page.screenshot({ clip: { x: 700, y: 200, width: 500, height: 400 } });
assert(!px1.equals(px2), 'map pixels did not change over time');
step(`ambient motion: on, mask level ${amb.a.toFixed(3)} → ${amb.b.toFixed(3)}, pixels change frame to frame`);

const myId = await runFlow(page, { shots: true });
step(`placed own take ${myId}`);

// Step 3 landing reveal
assert(await page.locator('.caption').count() === 0, 'forced WARMING UP replay still present');
await page.waitForFunction(() => { const m = window.__tempcheck; return m.landing && !m.flight && m.view.zoom > 2.4; }, null, { timeout: 6000 });
await page.waitForTimeout(1300);
const land = await page.evaluate(() => {
  const m = window.__tempcheck; const t = m.landing.take; const [x, y] = m.w2s(t.x, t.y);
  return { id: t.id, zoom: m.view.zoom, x, y, rects: m.landingRects, path: !!m.path };
});
assert(land.id === myId && !land.path, 'landing should target own take with no path drawn');
assert(overlapsIn(land.rects) === 0 && land.rects.every((r) => !r.forced), 'landing labels overlap');
assert(await uiClear(page, 'm.landingRects') === 0, 'landing labels under UI');
const card = await page.evaluate(() => ({
  pred: [...document.querySelectorAll('.panel.result .tcompare-nums b')].map((b) => b.textContent),
  status: document.querySelector('.live-status b').textContent,
  neighbors: [...document.querySelectorAll('.panel.result .neighbors li')].map((l) => l.querySelector('.sim').textContent),
  link: document.querySelector('#checkback').value,
  path: [...document.querySelectorAll('.panel.result .row .btn')].map((b) => b.textContent)
}));
assert(card.pred[0] === '72°', 'prediction missing on landing card');
assert(card.neighbors.length >= 2 && card.neighbors.every((n) => /\d+%AGREE|NEWAGREE/.test(n)), 'nearest takes need crowd agree %');
assert(card.link.endsWith(`/?take=${myId}`), 'check-back link wrong');
assert(card.path.some((t) => t.includes('View my 6-vote path')), 'path toggle missing');
assert(/0 votes/.test(card.status), `status should start at 0 votes (${card.status})`);
step(`landing: zoom ${land.zoom.toFixed(2)}, prediction ${card.pred[0]} vs actual ${card.pred[1]}, status "${card.status}", neighbours ${card.neighbors.join(' / ')}, ${land.rects.length} labels, 0 overlaps`);
await layoutCheck(page, 'landing card');
await page.screenshot({ path: `${OUT}/04-landing-reveal.png` }); step(`screenshot ${OUT}/04-landing-reveal.png`);

// optional 6-vote path
await page.getByRole('button', { name: 'View my 6-vote path' }).first().click();
await page.waitForFunction(() => { const m = window.__tempcheck; return m.path && m.path.length === 8 && m.pathDone && !m.flight; }, null, { timeout: 12000 });
await page.waitForTimeout(500);
const pr = await page.evaluate(() => ({ rects: window.__tempcheck.labelRects, zoom: window.__tempcheck.view.zoom, landing: !!window.__tempcheck.landing }));
assert(overlapsIn(pr.rects) === 0 && pr.rects.every((r) => !r.forced), 'path labels overlap');
assert(await uiClear(page, 'm.labelRects') === 0, 'path labels under UI');
assert(pr.zoom < land.zoom, 'path view should zoom back out');
step(`optional path: 8 steps drawn, ${pr.rects.length} labels, 0 overlaps, zoomed out to ${pr.zoom.toFixed(2)}`);
await layoutCheck(page, 'path view');
await page.screenshot({ path: `${OUT}/05-optional-path.png` }); step(`screenshot ${OUT}/05-optional-path.png`);
await page.getByRole('button', { name: 'Hide my path' }).click();
await page.waitForFunction(() => !window.__tempcheck.path && window.__tempcheck.landing, null, { timeout: 4000 });
step('path toggles off → back to landing view');

// explore + coordinate-coloured cursor
await page.getByRole('button', { name: /Explore the map/ }).click();
await page.locator('.dock').waitFor();
assert(await page.getByRole('button', { name: 'View my 6-vote path' }).count() === 1, 'path toggle missing from explore dock');
await page.getByRole('button', { name: 'Reset view' }).click();
await page.waitForTimeout(1100);
await page.mouse.move(720, 450);
for (let k = 0; k < 3; k++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(60); }
await page.waitForTimeout(600);
const spots = await page.evaluate(() => {
  const m = window.__tempcheck; let cool = null, hot = null;
  for (let y = 180; y < 700; y += 9) for (let x = 520; x < 1150; x += 9) {
    const [wx, wy] = m.s2w(x, y); const h = m.heatAt(wx, wy);
    if (h == null) continue;
    const near = m.nearest(x, y, 40);
    if (near) continue;
    if (h < 0.3 && (!cool || h < cool.h)) cool = { x, y, h };
    if (h > 0.78 && (!hot || h > hot.h)) hot = { x, y, h };
  }
  return { cool, hot };
});
assert(spots.cool && spots.hot, 'could not find cool + hot spots for the cursor test');
const cursorAt = async (p) => {
  await page.mouse.move(p.x - 30, p.y + 20); await page.mouse.move(p.x, p.y, { steps: 8 }); await page.waitForTimeout(400);
  return page.evaluate(() => ({ tier: window.__tempcheck.cursorTier, color: window.__tempcheck.cursorColor, heat: window.__tempcheck.cursorHeat }));
};
const cc = await cursorAt(spots.cool), ch = await cursorAt(spots.hot);
assert(cc.tier <= 2 && ch.tier >= 3, `cursor colour should follow field heat (cool tier ${cc.tier}, hot tier ${ch.tier})`);
const ro = await page.locator('.readout').innerText();
step(`cursor: cool spot ${(spots.cool.h * 100).toFixed(0)}° → ${cc.color}, hot spot ${(spots.hot.h * 100).toFixed(0)}° → ${ch.color}; readout "${ro.replace(/\s+/g, ' ')}"`);
// hover a take on a warm edge for the screenshot
const target = await page.evaluate(() => {
  const m = window.__tempcheck;
  const c = m.takes.map((t) => { const [x, y] = m.w2s(t.x, t.y); return { t, x, y }; }).filter((c) => c.x > 560 && c.x < 1000 && c.y > 280 && c.y < 620 && c.t.kind !== 'user');
  c.sort((a, b) => Math.abs(a.t.h - 0.7) - Math.abs(b.t.h - 0.7));
  return c[0] && { x: c[0].x, y: c[0].y };
});
await page.mouse.move(target.x - 40, target.y + 30);
await page.mouse.move(target.x + 2, target.y + 1, { steps: 10 });
await page.locator('.tooltip').waitFor();
await page.waitForTimeout(350);
await layoutCheck(page, 'explore');
await page.screenshot({ path: `${OUT}/06-explore-hover.png` }); step(`screenshot ${OUT}/06-explore-hover.png (tooltip "${await page.locator('.tooltip p').innerText()}")`);

const fps = await page.evaluate(async () => {
  const m = window.__tempcheck; let frames = 0; const t0 = performance.now();
  await new Promise((res) => { const tick = () => { frames++; m.view = { ...m.view, cx: m.view.cx + 0.002 }; if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else res(); }; requestAnimationFrame(tick); });
  return frames / ((performance.now() - t0) / 1000);
});
const idleFps = await page.evaluate(async () => {
  await new Promise((r) => setTimeout(r, 400));
  let frames = 0; const t0 = performance.now();
  await new Promise((res) => { const tick = () => { frames++; if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else res(); }; requestAnimationFrame(tick); });
  return { fps: frames / ((performance.now() - t0) / 1000), alpha: window.__tempcheck.ambientAlpha };
});
step(`perf (headless software GL, 2x DPR): panning ≈ ${fps.toFixed(0)} fps; idle with ambient shimmer (alpha ${idleFps.alpha.toFixed(2)}) ≈ ${idleFps.fps.toFixed(0)} fps`);

// one-shot limit: reload (even at bare /) → straight to my take, no Begin
const other = await browser.newContext();
const op = await other.newPage();
const vr = await op.request.post(BASE + '/api/vote', { data: { takeId: myId, vote: 'agree', guess: 40 } });
assert(vr.ok(), 'vote on own take from another visitor failed');
await page.goto(BASE + '/', { waitUntil: 'networkidle' });
await page.locator('.panel.result .live-status').waitFor();
await page.waitForFunction(() => /1 vote · 100% agreed/.test(document.querySelector('.live-status b')?.textContent || ''), null, { timeout: 6000 });
assert(await page.getByRole('button', { name: /Begin/ }).count() === 0, 'returning visitor could start a second run');
step(`returning visitor: straight to landed take, "${(await page.locator('.live-status').innerText()).replace(/\s+/g, ' ')}", no Begin button`);

// check-back link on another device (no localStorage)
await op.goto(BASE + `/?take=${myId}`, { waitUntil: 'networkidle' });
watch(op, 'checkback');
await op.locator('.panel.result .live-status').waitFor();
const cb = await op.evaluate(() => ({ eyebrow: document.querySelector('.panel.result .eyebrow span').textContent, status: document.querySelector('.live-status').innerText, landing: window.__tempcheck.landing?.take.id }));
assert(cb.eyebrow === 'CHECK-BACK' && /1 vote/.test(cb.status) && cb.landing === myId, 'check-back link view wrong');
step(`/?take=${myId} on a fresh device: "${cb.status.replace(/\s+/g, ' ')}", map targets the take`);
await other.close();

// ?reset=1 clears the run
await page.goto(BASE + '/?reset=1', { waitUntil: 'networkidle' });
await page.getByRole('button', { name: /Begin/ }).waitFor();
const cleared = await page.evaluate(() => ({ run: localStorage.getItem('tc-run'), url: location.search }));
assert(!cleared.run && !cleared.url.includes('reset'), '?reset=1 did not clear');
step('?reset=1: localStorage cleared, fresh intro, param stripped from URL');

// ?blind=1 still hides the legend caption
await page.goto(BASE + '/?blind=1', { waitUntil: 'networkidle' });
await page.getByRole('button', { name: /Begin/ }).waitFor();
assert(await page.locator('.legend figcaption').count() === 0, 'blind mode caption check failed');
step('?blind=1: legend caption hidden');
await ctx.close();

// ================= mobile 390px =================
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const mp = await mctx.newPage();
watch(mp, 'mobile');
await mp.goto(BASE + '/?reset=1', { waitUntil: 'networkidle' });
await runFlow(mp, { take: 'Cold brew is just coffee that took a gap year.', predict: 38 });
await mp.waitForFunction(() => { const m = window.__tempcheck; return m.landing && !m.flight; }, null, { timeout: 6000 });
await mp.waitForTimeout(1300);
const mob = await mp.evaluate(() => {
  const m = window.__tempcheck; const t = m.landing.take; const [x, y] = m.w2s(t.x, t.y);
  const card = document.querySelector('.panel.result').getBoundingClientRect();
  return { x, y, cardTop: card.top, overflow: document.documentElement.scrollWidth > innerWidth, rects: m.landingRects };
});
assert(!mob.overflow, 'horizontal overflow on mobile');
assert(mob.y < mob.cardTop - 30 && mob.x > 20 && mob.x < 370, 'landed take hidden behind the card on mobile');
assert(overlapsIn(mob.rects) === 0 && (await uiClear(mp, 'm.landingRects')) === 0, 'mobile landing labels overlap');
step(`mobile 390px: take at (${mob.x.toFixed(0)}, ${mob.y.toFixed(0)}) above card (top ${mob.cardTop.toFixed(0)}), no overflow, labels clear`);
await mp.evaluate(() => document.querySelector('.panel.result').scrollTo(0, 0));
await mp.screenshot({ path: `${OUT}/07-mobile.png` }); step(`screenshot ${OUT}/07-mobile.png`);
await mp.getByRole('button', { name: 'View my 6-vote path' }).first().click();
await mp.waitForFunction(() => window.__tempcheck.pathDone && !window.__tempcheck.flight, null, { timeout: 12000 });
await mp.waitForTimeout(400);
const mpath = await mp.evaluate(() => window.__tempcheck.labelRects);
assert(overlapsIn(mpath) === 0 && (await uiClear(mp, 'm.labelRects')) === 0, 'mobile path labels overlap UI');
await mp.evaluate(() => document.querySelector(".panel.result")?.scrollTo(0, 0)); await mp.waitForTimeout(200);
await mp.screenshot({ path: `${OUT}/07b-mobile-path.png` }); step(`screenshot ${OUT}/07b-mobile-path.png (mobile path: ${mpath.length} labels, 0 overlaps)`);
await mctx.close();

// recirculation: a fresh visitor gets submitted takes in Step 1
const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const rp = await rctx.newPage();
let found = null;
for (let attempt = 0; attempt < 6 && !found; attempt++) {
  await rp.goto(BASE + '/?reset=1', { waitUntil: 'networkidle' });
  await rp.waitForFunction(() => !document.querySelector('.intro .btn.primary')?.disabled);
  await rp.getByRole('button', { name: /Begin/ }).click();
  for (let i = 0; i < 6; i++) {
    await rp.locator('.warm .take-text').waitFor();
    if (await rp.locator('.warm .tag').count()) { found = { i: i + 1, tag: await rp.locator('.warm .tag').innerText(), text: await rp.locator('.warm .take-text').innerText() }; break; }
    await rp.getByRole('button', { name: 'Agree', exact: true }).click();
    await rp.getByRole('button', { name: /Lock in/ }).click();
    await rp.getByRole('button', { name: /Next take|Drop your take/ }).click();
  }
}
assert(found, 'submitted take never recirculated into the warm-up');
step(`recirculated: warm-up card ${found.i} tagged "${found.tag}": "${found.text}"`);
await rctx.close();

console.log('\nAPI calls:\n  ' + [...new Set(apiCalls)].join('\n  '));
const real = problems.filter((p) => !(p.includes('422') && (p.includes('/api/place') || p.includes('Unprocessable'))));
console.log(real.length ? `\nConsole/network problems:\n  ${real.join('\n  ')}` : '\nConsole: clean (no errors/warnings; the only 4xx is the intentional 422 moderation test)');
await browser.close();
if (real.length) process.exit(1);
