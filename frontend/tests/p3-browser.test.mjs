import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import { join } from 'node:path';
import { createServer } from 'vite';

const { chromium } = await import(process.env.P3_PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.P3_TEST_URL || 'http://localhost:3000';
const standalone = new URL('../../Design_Preview.html', import.meta.url);
const standaloneFallback = base + '/__p3-standalone-offline';
const screenshots = process.env.P3_SCREENSHOTS;
if (screenshots) await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.P3_CHROMIUM,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

async function openApp(page, url = base) {
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
}

async function capture(page, name) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
  });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false, name + ' viewport overflow');
  if (screenshots && !name.startsWith('standalone')) await page.screenshot({ path: join(screenshots, name + '.png'), fullPage: true, animations: 'disabled' });
}

async function advanceToSymptoms(page) {
  await page.getByRole('button', { name: /begin assessment/i }).click();
  await page.getByRole('button', { name: /next: injuries/i }).click();
}

async function consentAndSubmit(page) {
  await page.getByRole('button', { name: /next: consent/i }).click();
  await page.getByRole('checkbox', { name: /i consent/i }).check();
  await page.getByRole('button', { name: /run safety screening/i }).click();
}

for (const [name, width, height, url] of [
  ['desktop', 1440, 960, base],
  ['mobile', 390, 844, base],
  ['standalone', 1280, 900, standalone],
]) {
  test(name + ' onboarding, synthetic capture, replay, export and discomfort stop', async () => {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    let page = await context.newPage();
    const errors = [];
    context.on('page', opened => opened.on('pageerror', error => errors.push(error.message)));
    page.on('pageerror', error => errors.push(error.message));
    try {
      if (name === 'standalone') {
        const html = await readFile(url, 'utf8');
        await context.route('**/*', route => route.request().url() === standaloneFallback
          ? route.fulfill({ contentType: 'text/html', body: html })
          : route.abort());
        try {
          await openApp(page, url.href);
        } catch (error) {
          if (!String(error).includes('ERR_BLOCKED_BY_ADMINISTRATOR')) throw error;
          await page.close();
          page = await context.newPage();
          await openApp(page, standaloneFallback);
        }
      } else {
        await openApp(page, url);
      }
      await capture(page, name + '-00-landing');
      await page.getByRole('button', { name: /begin assessment/i }).click();
      await page.getByLabel('Primary Sport or Activity').fill('Track and field');
      await capture(page, name + '-01-profile');
      await page.getByRole('button', { name: /next: injuries/i }).click();
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.locator('.p3-regions').getByRole('button', { name: 'Back', exact: true }).click();
      assert.match(await page.locator('.p3-ledger').innerText(), /Selected: Back/);
      await page.locator('.p3-regions').getByRole('button', { name: 'Back', exact: true }).click();
      await capture(page, name + '-01-body-map');
      await page.getByRole('button', { name: /activity$/i }).click();
      assert.equal(await page.getByLabel('Primary Sport or Activity').inputValue(), 'Track and field');
      await page.getByRole('button', { name: /next: injuries/i }).click();
      await consentAndSubmit(page);
      assert.match(await page.getByRole('status').innerText(), /synthetic demo only/i);
      await capture(page, name + '-02-safety');
      await page.getByRole('button', { name: /choose movement/i }).click();
      assert.equal(await page.getByRole('button', { name: /running gait/i }).isDisabled(), true);
      await capture(page, name + '-03-movements');
      await page.getByRole('button', { name: /enter calibration/i }).click();
      assert.equal(await page.getByRole('button', { name: /enable live camera/i }).count(), 0);
      await capture(page, name + '-04-calibration');
      await page.getByRole('button', { name: /play synthetic squat/i }).click();
      await page.getByText('CALIBRATION: LOCKED').waitFor();
      await page.getByRole('button', { name: /^pause$/i }).click();
      await page.getByRole('button', { name: /^resume$/i }).click();
      await page.getByText('CALIBRATION: LOCKED').waitFor();
      await capture(page, name + '-05-live-lab-demo');
      await page.getByText(/synthetic capture complete/i).waitFor({ timeout: 45000 });
      const finish = page.getByRole('button', { name: /finish & view evidence/i });
      assert.ok(await finish.isEnabled(), await page.locator('.p3-lab-layout aside').innerText());
      await finish.click();
      await page.getByRole('heading', { name: /movement field dossier/i }).waitFor();
      await page.getByRole('slider', { name: /scrub replay frame/i }).focus();
      await page.keyboard.press('End');
      assert.ok(Number(await page.getByRole('slider', { name: /scrub replay frame/i }).inputValue()) > 20);
      const lastFrame = Number(await page.getByRole('slider', { name: /scrub replay frame/i }).inputValue());
      await page.getByRole('button', { name: 'Previous frame' }).click();
      assert.equal(Number(await page.getByRole('slider', { name: /scrub replay frame/i }).inputValue()), lastFrame - 1);
      await page.getByRole('button', { name: 'Next frame' }).click();
      assert.equal(Number(await page.getByRole('slider', { name: /scrub replay frame/i }).inputValue()), lastFrame);
      await page.getByRole('button', { name: /jump to .* seconds/i }).first().click();
      assert.equal(await page.getByRole('slider', { name: /scrub replay frame/i }).inputValue(), '0');
      await page.getByRole('button', { name: /play replay/i }).click();
      await page.waitForFunction(() => Number(document.querySelector('[aria-label="Scrub replay frame"]').value) > 0);
      await page.getByRole('button', { name: /pause replay/i }).click();
      const downloadEvent = page.waitForEvent('download');
      await page.getByRole('button', { name: /export record/i }).click();
      const download = await downloadEvent;
      const record = JSON.parse(await readFile(await download.path(), 'utf8'));
      assert.equal(record.data_mode, 'synthetic');
      assert.equal(record.backend_analysis, null);
      assert.equal(record.backend_forecast, null);
      assert.equal(await page.getByRole('button', { name: /request .* forecast/i }).count(), 0);
      assert.ok(record.frames.every(frame => frame.landmarks.length === 33));
      assert.ok(record.repetitions >= 1 && record.repetitions <= 3);
      assert.ok(await page.getByRole('button', { name: /send to p4 coaching/i }).isDisabled());
      await capture(page, name + '-06-dossier');
      await page.getByRole('button', { name: /reassess/i }).click();
      await page.getByRole('button', { name: /play synthetic squat/i }).click();
      await page.getByRole('button', { name: /discomfort stop/i }).click();
      assert.match(await page.getByRole('status').innerText(), /consult.*local safety stop/i);
      assert.ok(await page.getByRole('button', { name: /choose movement/i }).isDisabled());
      assert.ok(await page.getByRole('button', { name: /evidence & replay/i }).isDisabled());
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

test('urgent symptoms block capture immediately without consent', async () => {
  const page = await browser.newPage();
  try {
    await openApp(page);
    await advanceToSymptoms(page);
    await page.getByRole('checkbox', { name: /urgent symptoms/i }).check();
    assert.match(await page.getByRole('alert').innerText(), /immediate medical evaluation/i);
    await page.getByRole('button', { name: /view safety stop/i }).click();
    assert.match(await page.getByRole('status').innerText(), /urgent.*local safety stop/i);
    assert.ok(await page.getByRole('button', { name: /choose movement/i }).isDisabled());
  } finally {
    await page.close();
  }
});

test('camera permission denial is recoverable and cannot start an assessment', async () => {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException('Denied by fixture', 'NotAllowedError');
    };
  });
  try {
    await openApp(page);
    await page.getByRole('button', { name: /check camera setup/i }).click();
    assert.ok(await page.getByRole('button', { name: /enable live camera/i }).isDisabled());
    await page.getByRole('checkbox', { name: /i consent/i }).check();
    await page.getByRole('button', { name: /enable live camera/i }).click();
    await page.getByText(/camera permission denied/i).waitFor();
    assert.ok(await page.getByRole('button', { name: /retry camera/i }).isEnabled());
    assert.equal(await page.getByRole('button', { name: /finish & view evidence/i }).count(), 0);
  } finally {
    await page.close();
  }
});

test('MediaPipe video inference sees the vendor pose fixture, loses tracking and stops on freeze', {
  skip: !process.env.P3_POSE_IMAGE,
  timeout: 60000,
}, async () => {
  const image = (await readFile(process.env.P3_POSE_IMAGE)).toString('base64');
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  if (process.env.P3_WASM_DIR && process.env.P3_POSE_TASK) {
    await page.route('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm/*', route => {
      const file = new URL(route.request().url()).pathname.split('/').pop();
      return route.fulfill({
        path: join(process.env.P3_WASM_DIR, file),
        contentType: file.endsWith('.wasm') ? 'application/wasm' : 'application/javascript',
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    });
    await page.route('https://storage.googleapis.com/mediapipe-models/**', route => route.fulfill({
      path: process.env.P3_POSE_TASK,
      contentType: 'application/octet-stream',
      headers: { 'Access-Control-Allow-Origin': '*' },
    }));
  }
  page.on('console', message => {
    if (process.env.P3_DEBUG && message.type() !== 'debug') process.stderr.write(message.text() + '\n');
  });
  page.on('requestfailed', request => {
    if (process.env.P3_DEBUG) process.stderr.write(request.url() + ' ' + request.failure()?.errorText + '\n');
  });
  await page.addInitScript(fixture => {
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 600 });
      const ctx = canvas.getContext('2d');
      const pose = new Image();
      pose.src = 'data:image/jpeg;base64,' + fixture;
      await pose.decode();
      const stream = canvas.captureStream(0);
      const [track] = stream.getVideoTracks();
      window.fixtureTrack = track;
      window.fixtureDraw = true;
      window.fixturePose = true;
      const paint = () => {
        if (track.readyState !== 'live') return;
        if (window.fixtureDraw) {
          ctx.fillStyle = '#cfc7b7';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          if (window.fixturePose) {
            const width = 650;
            const height = pose.height * width / pose.width;
            ctx.drawImage(pose, (800 - width) / 2, (600 - height) / 2, width, height);
          }
          track.requestFrame();
        }
        requestAnimationFrame(paint);
      };
      paint();
      return stream;
    };
  }, image);
  try {
    await openApp(page);
    await page.getByRole('button', { name: /check camera setup/i }).click();
    await page.getByRole('checkbox', { name: /i consent/i }).check();
    await page.getByRole('button', { name: /enable live camera/i }).click();
    await page.getByText(/mediapipe active|camera unavailable/i).waitFor({ timeout: 30000 });
    assert.match(await page.getByRole('status').innerText(), /mediapipe active/i);
    await page.locator('.p3-joint-pill.ok').first().waitFor({ timeout: 15000 });
    assert.ok(await page.locator('.p3-joint-pill.ok').count() >= 3);
    await page.evaluate(() => { window.fixturePose = false; });
    await page.getByText(/show your head and feet/i).waitFor({ timeout: 15000 });
    assert.equal(await page.locator('.p3-joint-pill.ok').count(), 0);
    await page.evaluate(() => { window.fixtureDraw = false; });
    await page.getByText(/camera stopped delivering frames/i).waitFor({ timeout: 10000 });
    assert.equal(await page.evaluate(() => window.fixtureTrack.readyState), 'ended');
  } finally {
    await page.close();
  }
});

test('forecast uses the measured P1 identifiers and displays only matching real responses', async () => {
  const fixtures = JSON.parse(await readFile(new URL('../../contracts/fixtures/movement.json', import.meta.url), 'utf8')).cases;
  const analysis = { ...fixtures.squat.value, data_mode: 'real' };
  const forecast = { ...fixtures.forecast.value, data_mode: 'real' };
  const vite = await createServer({
    envDir: false,
    define: { 'import.meta.env.VITE_API_MODE': '"real"' },
    server: { host: '127.0.0.1', port: 0 },
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let requests = 0;
  try {
    await vite.listen();
    const url = 'http://127.0.0.1:' + vite.httpServer.address().port;
    await page.route(url + '/__p3-forecast-test', async route => {
      const html = await vite.transformIndexHtml('/__p3-forecast-test', `<!doctype html>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <div id="root"></div>
        <script type="module">
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { EvidenceReport } from '/src/features/assessment/EvidenceReport.tsx';
          import '/src/features/assessment/p3.css';
          createRoot(document.getElementById('root')).render(React.createElement(EvidenceReport, {
            assessmentId: 'test-assessment',
            sessionId: ${JSON.stringify(analysis.session_id)},
            getToken: () => 'test-bearer',
            result: {
              movement: 'squat', mode: 'live', view: 'side',
              reps: 0, frames: [], findings: [], captureQuality: { observed: 0, accepted: 0 },
              backendAnalysis: ${JSON.stringify(analysis)}
            }
          }));
        </script>`);
      await route.fulfill({ contentType: 'text/html', body: html });
    });
    await page.route(url + '/api/movement/predict', async route => {
      const request = route.request();
      assert.equal(request.headers().authorization, 'Bearer test-bearer');
      assert.deepEqual(request.postDataJSON(), {
        session_id: analysis.session_id,
        analysis_id: analysis.analysis_id,
        movement: 'squat',
        horizon_ms: 1000,
        data_mode: 'real',
      });
      requests++;
      await route.fulfill({ json: requests === 1 ? { ...forecast, data_mode: 'synthetic' } : forecast });
    });
    await openApp(page, url + '/__p3-forecast-test');
    await page.getByRole('button', { name: 'Request 1-second forecast' }).click();
    await page.getByText(/P1 forecast unavailable/).waitFor();
    await page.getByRole('button', { name: 'Retry forecast' }).click();
    const table = page.getByRole('table', { name: 'Predicted joint angles' });
    await table.waitFor();
    assert.match(await table.innerText(), /500 ms.*80°.*85% confidence/s);
    assert.equal(requests, 2);

    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: /export record/i }).click();
    const record = JSON.parse(await readFile(await (await downloadEvent).path(), 'utf8'));
    assert.deepEqual(record.backend_forecast, forecast);
  } finally {
    await page.close();
    await vite.close();
  }
});

test.after(() => browser.close());
