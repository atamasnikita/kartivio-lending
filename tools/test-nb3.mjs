import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium, webkit} from 'playwright';
import {createPerformanceFixture} from './ui-performance-fixture.mjs';

const {server} = createPerformanceFixture({delay: 5});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const model = 'gemini-nano-banana-3';
const photo = fileURLToPath(new URL('../app/assets/reference/reference-prompt-roses.jpg', import.meta.url));

async function checkStudio(browser, width, paid) {
  const page = await browser.newPage({viewport: {width, height: 900}, reducedMotion: 'reduce'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route(origin + '/v1/me', async route => {
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), has_successful_payment: paid}});
  });
  await page.goto(origin + '/app/');
  await page.locator('#bootSplash.is-hidden').waitFor({state: 'attached'});
  await page.locator('[data-nav="studio"]').click();
  await page.locator('.settings-panel > summary').click();
  const summary = page.locator('#generationSettingsSummary');
  const expected = `Nano Banana 3 · ${paid ? '2K' : '1K'} · 1:1 · 10 кредитов`;
  assert.equal(await summary.textContent(), expected);
  assert.equal(await page.locator('#resolutionChips .is-locked').count(), paid ? 0 : 2);
  assert.ok(await page.locator('#modelChips').evaluate(row =>
    row.scrollWidth <= row.clientWidth + 1 &&
    [...row.querySelectorAll('button')].every(b => b.scrollWidth <= b.clientWidth + 1)));
  assert.equal(await page.locator(`#adminTemplateModelSelect option[value="${model}"]`).count(), 1);

  if (paid) await page.locator('#resolutionChips').getByText('4K').click();
  await page.locator('#ratioChips').getByText('3:4', {exact: true}).click();
  await page.locator('#promptInput').fill('Studio portrait');
  if (paid) await page.locator('#sourceImageInput').setInputFiles(photo);
  const url = origin + '/v1/generations' + (paid ? '/edit' : '');
  const submission = page.waitForRequest(r => r.method() === 'POST' && r.url() === url);
  await page.locator('#createButton').click();
  const request = await submission;
  const body = paid
    ? await new Response(request.postDataBuffer(), {headers: request.headers()}).formData()
    : new Map(Object.entries(request.postDataJSON()));
  assert.equal(body.get('image_model'), model);
  assert.equal(body.get('output_size'), paid ? '3504x4672' : '864x1152');

  const result = await page.evaluate(model => {
    applyTemplateRecommendedSettings({
      recommended_image_model: model, recommended_resolution: '2K', recommended_ratio: '3:4',
    });
    const size = currentOutputSizeSelection();
    const job = {provider_model: model, output_size: '1530x2720'};
    applyGenerationSettingsFromJob(job);
    return {size, history: historyOutputLabel(job), repeat: currentOutputSizeSelection(),
      model: state.selectedImageModel};
  }, model);
  assert.deepEqual(result, {model, size: paid ? '1752x2336' : '864x1152',
    repeat: paid ? '1530x2720' : '756x1344', history: '9:16 · 2K'});

  await page.getByRole('radio', {name: 'Nano Banana 2'}).click();
  assert.match(await summary.textContent(), /^Nano Banana 2 .*10 кредитов/);
  const legacy = await page.evaluate(() => {
    applyGenerationSettingsFromJob({output_size: '896x1200'});
    const restored = currentOutputSizeSelection();
    applyTemplateRecommendedSettings({recommended_image_model: 'gemini-3-pro-image-preview'});
    const template = state.selectedImageModel;
    resetGenerationSettingsToDefaults();
    return {restored, template};
  });
  assert.deepEqual(legacy, {restored: '864x1152', template: paid ? 'gemini-3-pro-image-preview' : model});
  assert.equal(await summary.textContent(), expected);
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  for (const runtime of [chromium, webkit]) {
    const browser = await runtime.launch();
    try {
      await checkStudio(browser, 320, false);
      await checkStudio(browser, 390, true);
      await checkStudio(browser, 1280, false);
      console.log(runtime.name() + ': NB3 generation, editing, templates and history OK');
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
