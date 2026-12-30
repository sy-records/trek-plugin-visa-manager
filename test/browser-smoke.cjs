'use strict';
// Isolated SDK preview + real SQLite. Requires this repository's Playwright.
const { chromium } = require('playwright');
const { expect } = require('@playwright/test');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

async function expectInlineSearch(input) {
  await expect.poll(() => input.evaluate(node => {
    const field = node.getBoundingClientRect();
    const toolbar = node.closest('.toolbar');
    const icon = toolbar.querySelector('.search-icon').getBoundingClientRect();
    const close = toolbar.querySelector('#toggle-crossing-search').getBoundingClientRect();
    const add = toolbar.querySelector('#add').getBoundingClientRect();
    return field.width > 150 && icon.left > field.left && icon.right < close.left
      && Math.abs(close.right - field.right) < 1 && field.right < add.left
      && Math.abs(field.top + field.height / 2 - (add.top + add.height / 2)) < 1
      && toolbar.scrollWidth <= toolbar.clientWidth;
  })).toBe(true);
}

(async () => {
  const source = path.resolve(__dirname, '..');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'trek-visa-'));
  const pluginDir = path.join(scratch, 'visa-manager');
  fs.mkdirSync(pluginDir);
  for (const file of ['server', 'client', 'trek-plugin.json', 'package.json']) fs.cpSync(path.join(source, file), path.join(pluginDir, file), { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'dev-fixtures.json'), JSON.stringify({
    config: { hong_kong_macau_enabled: true },
    trips: {
      11: { members: [1, 2], data: { id: 11, user_id: 1, title: 'Tokyo', start_date: '2027-04-01', end_date: '2027-04-10' } },
      12: { members: [1], data: { id: 12, user_id: 1, title: 'Undated trip' } },
    },
    users: { 1: { id: 1, username: 'owner' }, 2: { id: 2, username: 'friend' } },
  }));
  const localSdk = path.resolve(source, '../../plugin-sdk/dist/cli/dev.js');
  const installedSdk = path.resolve(source, 'node_modules/trek-plugin-sdk/dist/cli/dev.js');
  const sdkEntry = fs.existsSync(localSdk) ? localSdk : installedSdk;
  const sdkUrl = pathToFileURL(sdkEntry).href;
  const port = 14317 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import {runDev} from ${JSON.stringify(sdkUrl)}; await runDev(${JSON.stringify(pluginDir)}, {port:${port}});`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let browser;
  let serverOutput = '';
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`SDK preview did not start: ${serverOutput}`)), 15000);
      child.stdout.on('data', chunk => { serverOutput += chunk; if (serverOutput.includes('themed host preview')) { clearTimeout(timeout); resolve(); } });
      child.stderr.on('data', chunk => { serverOutput += chunk; });
      child.once('exit', code => { clearTimeout(timeout); reject(new Error(`SDK preview exited (${code}): ${serverOutput}`)); });
    });
    browser = await chromium.launch(fs.existsSync(chromium.executablePath()) ? { executablePath: chromium.executablePath() } : { channel: 'chrome' });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error('Page error:', error.message); });
    let recordReads = 0;
    let releaseInitialLoad;
    const initialLoad = new Promise(resolve => { releaseInitialLoad = resolve; });
    await page.route('**/api/records?**', async route => {
      recordReads += 1;
      if (recordReads === 1) {
        await initialLoad;
        return route.fulfill({ status: 503, json: { error: 'Temporary test failure' } });
      }
      return route.continue();
    });
    await page.goto(`http://127.0.0.1:${port}/preview`);
    const frame = page.frameLocator('iframe');
    async function setLanguage(locale) {
      await expect(frame.locator('#records')).toHaveAttribute('aria-busy', 'false');
      const context = await frame.locator('body').evaluate(() => window.trek.context);
      await page.evaluate(({ context, locale }) => {
        document.querySelector('iframe').contentWindow.postMessage({ ...context, type: 'trek:context', locale }, '*');
      }, { context, locale });
      await expect(frame.locator('html')).toHaveAttribute('lang', locale === 'zh-CN' ? 'zh-CN' : 'en');
    }
    await expect(frame.locator('#notice')).toHaveText('Loading records…');
    await expect(frame.locator('#records')).toHaveAttribute('aria-busy', 'true');
    await expect(frame.locator('#add')).toBeDisabled();
    await expect(frame.locator('#crossing-search')).toBeDisabled();
    await expect(frame.locator('#toggle-crossing-search')).toBeHidden();
    releaseInitialLoad();
    await expect(frame.locator('#refresh')).toHaveCount(0);
    await expect(frame.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(frame.locator('#error')).toContainText('Unable to load records');
    await expect(frame.locator('#toggle-crossing-search')).toBeDisabled();
    await expect(frame.locator('#crossing-search')).toBeDisabled();
    await setLanguage('zh-CN');
    await expect(frame.getByRole('button', { name: '重试', exact: true })).toBeVisible();
    await setLanguage('en');
    await frame.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(frame.getByRole('heading', { name: 'No passports yet' })).toBeVisible();
    await expect(frame.locator('#retry')).not.toBeVisible();
    await expect(frame.locator('#error')).not.toBeVisible();
    await expect(frame.locator('#overview')).toContainText('HK & Macao permit records');
    await expect(frame.locator('#overview')).toContainText('HK & Macao crossings');
    assert.equal(recordReads, 2, 'retry should recover the failed initial load');
    await expect(frame.getByRole('heading', { name: 'Passports & Visas', exact: true })).toBeVisible();
    await expect(frame.locator('.footnote')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => frame.locator('body').evaluate(() => window.innerWidth)).toBeLessThanOrEqual(390);
    assert.equal(await frame.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth), true, 'English mobile layout must fit the viewport');
    await page.setViewportSize({ width: 1440, height: 1100 });
    await expect.poll(() => frame.locator('body').evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(900);
    const [toolbarBox, tabsBox, actionsBox] = await frame.locator('.toolbar').evaluate(toolbar =>
      [toolbar, toolbar.querySelector('#tabs'), toolbar.querySelector('.actions')]
        .map(node => node.getBoundingClientRect().toJSON()));
    assert.ok(tabsBox && actionsBox &&
      Math.abs((tabsBox.y + tabsBox.height / 2) - (actionsBox.y + actionsBox.height / 2)) < 1,
    `desktop tabs and actions should be centered on the same row: ${JSON.stringify({ toolbarBox, tabsBox, actionsBox })}`);
    assert.ok(toolbarBox && tabsBox && actionsBox && tabsBox.width <= toolbarBox.width - actionsBox.width - 11, 'tab background should wrap its labels instead of filling the toolbar');
    assert.ok(toolbarBox && actionsBox && toolbarBox.x + toolbarBox.width - actionsBox.x - actionsBox.width < 2, 'toolbar actions should stay at the far right');
    await setLanguage('de-DE');
    await expect(frame.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
    async function fill(key, value) {
      await frame.locator(`#field-${key}`).fill(value);
    }
    async function select(key, value) { await frame.locator(`#field-${key}`).selectOption(value, { force: true }); }
    async function chooseRegion(key, query, name) {
      const input = frame.locator(`#region-${key}`);
      await input.fill(query);
      await frame.getByRole('option', { name, exact: true }).click();
    }
    async function save() {
      await frame.getByRole('button', { name: '保存记录', exact: true }).click();
      await expect(frame.locator('#editor')).not.toBeVisible();
      await expect(frame.locator('#records')).toHaveAttribute('aria-busy', 'false');
      await expect(frame.locator('#save')).toBeEnabled();
    }
    async function tab(name) {
      const button = frame.getByRole('tab', { name, exact: true });
      await button.scrollIntoViewIfNeeded();
      await button.click();
      await expect(button).toHaveAttribute('aria-selected', 'true');
    }
    function detailField(card, label, scope = frame) {
      return card.locator('.details > div').filter({ has: scope.getByText(label, { exact: true }) });
    }
    async function expectDetailRow(card, leftLabel, rightLabel, scope = frame) {
      const left = await detailField(card, leftLabel, scope).boundingBox();
      const right = await detailField(card, rightLabel, scope).boundingBox();
      assert.ok(left && right && left.x < right.x && Math.abs(left.y - right.y) < 1,
        `${leftLabel} and ${rightLabel} must share one row`);
    }
    async function answerDelete(button, yes = true) {
      const confirmation = page.waitForEvent('dialog', { timeout: 5000 }).then(async dialog => {
        assert.equal(dialog.type(), 'confirm');
        assert.match(dialog.message(), /删除/);
        if (yes) await dialog.accept();
        else await dialog.dismiss();
      });
      await Promise.all([confirmation, button.click()]);
    }
    async function newPassport(number, status) {
      await frame.locator('#add').click();
      await fill('holder', '演示用户'); await fill('number', number); await fill('country', '中国');
      await select('status', status); await fill('issuedOn', '2020-01-01'); await fill('expiresOn', '2030-01-01');
      await expect(frame.locator('#field-expiresOn')).toHaveAttribute('type', 'date');
      await expect(frame.locator('#field-expiresOn')).toHaveAttribute('min', '1900-01-01');
      await expect(frame.locator('#field-expiresOn')).toHaveAttribute('max', '2199-12-31');
      await save();
    }
    // Locale changes must retain unsaved values in native date inputs.
    await frame.locator('#add').click();
    await fill('holder', 'Unsaved name');
    await fill('issuedOn', '2020-01-01');
    await setLanguage('zh-CN');
    await expect(frame.getByRole('heading', { name: '新增护照', exact: true })).toBeVisible();
    await expect(frame.locator('#field-holder')).toHaveValue('Unsaved name');
    await expect(frame.locator('#field-issuedOn')).toHaveValue('2020-01-01');
    await fill('issuedOn', '2020-01-04');
    await expect(frame.locator('#field-issuedOn')).toHaveValue('2020-01-04');
    await frame.getByRole('button', { name: '取消', exact: true }).click();
    await expect(frame.locator('#editor')).not.toBeVisible();
    await newPassport('OLD001234', 'archived');
    await newPassport('NEW005678', 'current');
    await expect(frame.locator('#records')).not.toContainText('OLD001234');
    await page.reload(); await setLanguage('zh-CN');
    await expect(frame.locator('#records article')).toHaveCount(2);
    await tab('签证');
    await frame.locator('#add').click();
    const oldId = await frame.locator('#field-passportId option').evaluateAll(options => options.find(o => o.textContent.includes('旧护照')).value);
    await select('passportId', oldId); await fill('destination', '日本'); await fill('type', '旅游 · 多次往返');
    await fill('number', 'VISA123456'); await fill('validFrom', '2026-01-01'); await fill('validUntil', '2029-01-01');
    await fill('totalEntries', '5'); await fill('maxStayDays', '30'); await fill('remainingEntriesOverride', '3');
    await expect(frame.locator('#fields')).not.toContainText('手动剩余');
    await expect(frame.locator('#fields')).toContainText('剩余入境次数');
    await expect(frame.locator('#field-adjustmentReason')).toHaveCount(0);
    await fill('notes', '补录前已有两次入境'); await save();
    await expect(frame.locator('#records')).toContainText('3 次');
    await expect(frame.locator('#records')).not.toContainText('（手动）');
    await expect(frame.locator('#records')).toContainText('旧护照');
    await expectDetailRow(frame.locator('#records article'), '签证有效期', '签证所属护照');
    await tab('出入境记录');
    const records = frame.locator('#records');
    const cards = records.locator('article');
    const openTrip = records.getByRole('button', { name: '进入行程', exact: true });
    const editor = frame.locator('#editor');
    const formError = frame.locator('#form-error');
    const saveButton = frame.locator('#save');
    const outbound = cards.filter({ hasText: '从中国出境 → 进入日本' });
    const returnLeg = cards.filter({ hasText: '从日本出境 → 进入中国' });
    const searchToggle = frame.getByRole('button', { name: '搜索记录' });
    const closeSearch = frame.getByRole('button', { name: '清空并收起搜索' });
    const crossingSearch = frame.getByRole('searchbox', { name: '按国家或地区搜索' });
    const departureRegion = frame.locator('#region-departureCountry');
    const arrivalRegion = frame.locator('#region-arrivalCountry');
    const visaChoice = frame.locator('#field-visaSelection');
    const visaField = frame.locator('.field[data-key="visaSelection"]');
    const tripPicker = frame.locator('#field-linkTripId');
    const tripField = frame.locator('.field[data-key="linkTripId"]');
    async function chooseVisa(label) {
      await visaField.getByRole('button').click();
      const menu = visaField.getByRole('listbox');
      await expect(menu).toBeVisible();
      const fits = await menu.evaluate(list => list.scrollWidth <= list.clientWidth &&
        [...list.children].every(option => option.scrollWidth <= option.clientWidth));
      assert.ok(fits, 'visa options must fit without horizontal scrolling');
      await visaField.getByRole('option', { name: label, exact: true }).click();
    }
    const usedVisa = card => detailField(card, '使用签证').locator('dd');
    await expect(records.getByRole('heading', { name: '还没有出入境记录' })).toBeVisible();
    await expect(openTrip).toHaveCount(0);
    await expect(crossingSearch).toBeHidden();
    await expect(searchToggle).toBeHidden();
    await records.getByRole('button', { name: '新增', exact: true }).click();
    await expect(frame.locator('#editor-title')).toBeFocused();
    await expect(visaChoice).toHaveValue('');
    await expect(visaChoice.locator('option').first()).toHaveText('未关联签证');
    await expect(departureRegion).not.toBeFocused();
    await expect(frame.locator('#field-departureCountry')).toHaveValue('');
    const order = await frame.locator('#fields .field').evaluateAll(fields => fields.map(field => field.dataset.key));
    assert.ok(order.indexOf('departureCountry') < order.indexOf('arrivalCountry'));
    await expect(frame.locator('#field-returnDeparturePlace')).not.toBeVisible();
    await expect(frame.locator('#field-exitDate')).toHaveCount(0);
    await saveButton.click();
    await expect(formError).toContainText('出境国家');
    await expect(cards).toHaveCount(0);
    await departureRegion.fill('无匹配国家');
    await expect(editor.getByRole('status')).toHaveText('没有匹配的国家或地区。');
    await saveButton.click();
    await expect(formError).toContainText('请从搜索结果中选择国家或地区');
    await expect(cards).toHaveCount(0);
    await departureRegion.fill('  cHiNa  ');
    await departureRegion.press('ArrowDown');
    await expect(editor.getByRole('option', { name: '中国 (CN)', exact: true })).toHaveAttribute('aria-selected', 'true');
    await departureRegion.press('Enter');
    await expect(departureRegion).toHaveValue('中国');
    await expect(departureRegion).toHaveAttribute('aria-expanded', 'false');
    await chooseRegion('arrivalCountry', 'cn', '中国 (CN)');
    await fill('crossingDate', '2026-11-01');
    const newId = await frame.locator('#field-passportId option').evaluateAll(options => options.find(o => o.value && !o.textContent.includes('旧护照')).value);
    await select('passportId', newId);
    await saveButton.click();
    await expect(formError).toContainText('不能相同');
    await chooseRegion('arrivalCountry', '日本', '日本 (JP)');
    await fill('crossingDate', '2200-01-01');
    await saveButton.click();
    await expect(formError).toContainText('日期不正确');
    await fill('crossingDate', '2026-11-01');
    await fill('departurePlace', '上海浦东'); await fill('arrivalPlace', '东京羽田');
    await chooseVisa('免签');
    await expect(frame.locator('#field-returnDate')).toHaveValue('');
    await save();
    await expect(cards).toHaveCount(1);
    await expect(outbound).toContainText('上海浦东');
    await expect(openTrip).toHaveCount(0);
    await expect(outbound).toContainText('东京羽田');
    await expect(outbound).toContainText('2026-11-01');
    await expect(usedVisa(outbound)).toHaveText('免签');
    await expectDetailRow(outbound, '出行护照', '使用签证');
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(crossingSearch).toBeHidden();
    await searchToggle.press('Enter');
    await expect(closeSearch).toHaveAttribute('aria-expanded', 'true');
    await expect(crossingSearch).toBeFocused();
    await expect(crossingSearch).toBeEnabled();
    await expect(crossingSearch).toHaveAttribute('placeholder', '按国家或地区搜索');
    await expectInlineSearch(crossingSearch);
    await expect(records.locator('label[for="crossing-search"]')).toHaveCount(0);
    await expect(records.getByRole('button', { name: '清空搜索' })).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => frame.locator('body').evaluate(() => window.innerWidth)).toBeLessThanOrEqual(390);
    // Wait for the SDK preview to apply the content height after the width change.
    await expect.poll(() => frame.locator('main').evaluate(el => el.offsetHeight <= innerHeight + 1)).toBe(true);
    await frame.locator('#add').click();
    await expect(editor).toBeVisible();
    await chooseRegion('departureCountry', '中国', '中国 (CN)');
    await chooseRegion('arrivalCountry', 'Jap', '日本 (JP)');
    await select('passportId', newId);
    const japanVisaLabel = '日本 · 旅游 · 多次往返 · 2029-01-01';
    const visaId = await visaChoice.locator('option').filter({ hasText: japanVisaLabel }).getAttribute('value');
    await chooseVisa(japanVisaLabel);
    await expect(visaField.getByRole('button')).toHaveText(japanVisaLabel);
    await expect(visaChoice).toHaveValue(visaId);
    await fill('crossingDate', '2026-11-05'); await fill('returnDate', '2026-11-04');
    await saveButton.click();
    await expect(formError).toContainText('返程日期不能早于');
    await expect(cards).toHaveCount(1);
    await fill('returnDate', '2026-11-10');
    await expect(frame.locator('#return-route')).toHaveText('从日本出境 → 进入中国');
    await fill('returnDeparturePlace', '东京成田'); await fill('returnArrivalPlace', '上海虹桥');
    await setLanguage('en');
    await expect(frame.locator('#field-departureCountry')).toHaveValue('CN');
    await expect(departureRegion).toHaveValue('China');
    await expect(frame.locator('#field-returnDate')).toHaveValue('2026-11-10');
    await expect(frame.locator('#field-returnDeparturePlace')).toHaveValue('东京成田');
    await expect(frame.locator('#return-route')).toHaveText('Leave Japan → Enter China');
    await expect(visaChoice).toHaveValue(visaId);
    await setLanguage('zh-CN');
    assert.equal(await frame.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth), true, 'mobile page must fit the viewport');
    assert.equal(await editor.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth), true, 'mobile form must fit the viewport');
    await expect(saveButton).toBeVisible();

    let releaseSave;
    const pendingSave = new Promise(resolve => { releaseSave = resolve; });
    const savePath = '**/api/stays/save?**';
    const failSave = async route => {
      await pendingSave;
      await route.fulfill({ status: 503, json: { error: 'Temporary test failure' } });
    };
    await page.route(savePath, failSave);
    await saveButton.click();
    await expect(saveButton).toHaveText('正在保存…');
    await expect(saveButton).toBeDisabled();
    releaseSave();
    await expect(formError).toContainText('请再次点击“保存记录”重试');
    await expect(saveButton).toBeEnabled();
    await expect(frame.locator('#field-returnDate')).toHaveValue('2026-11-10');
    await expect(visaChoice).toHaveValue(visaId);
    await expect(cards).toHaveCount(1);
    await page.unroute(savePath, failSave);
    await save();
    await expect(cards).toHaveCount(3);
    await expect(outbound).toHaveCount(2);
    const outboundWithVisa = outbound.filter({ hasText: '2026-11-05' });
    await expect(usedVisa(outboundWithVisa)).toHaveText(japanVisaLabel);
    await expect(detailField(outboundWithVisa, '出行护照')).toContainText('5678');
    await expect(returnLeg).toContainText('2026-11-10');
    await expect(returnLeg).toContainText('东京成田');
    await expect(returnLeg).toContainText('上海虹桥');
    await expect(usedVisa(returnLeg)).toHaveText('未关联签证');
    await page.setViewportSize({ width: 1440, height: 1100 });
    await crossingSearch.fill('  jP  ');
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).toContainText('2026-11-10');
    await expect(outbound).toHaveCount(2);
    await expect(returnLeg).toHaveCount(1);
    await crossingSearch.fill('FR');
    await expect(records.getByRole('status')).toHaveText('没有符合搜索条件的出入境记录。');
    await expect(cards).toHaveCount(0);
    await closeSearch.click();
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(searchToggle).toBeFocused();
    await expect(crossingSearch).toBeHidden();
    await expect(cards).toHaveCount(3);
    await searchToggle.click();
    await expect(crossingSearch).toHaveValue('');
    await crossingSearch.fill('FR');
    await crossingSearch.press('Escape');
    await expect(searchToggle).toBeFocused();
    await expect(crossingSearch).toBeHidden();
    await expect(cards).toHaveCount(3);

    await page.reload(); await setLanguage('zh-CN'); await tab('出入境记录');
    await expect(cards).toHaveCount(3);
    await expect(records).toHaveAttribute('aria-busy', 'false');
    await searchToggle.click();
    await crossingSearch.fill('JP');
    const editReturn = returnLeg.getByRole('button', { name: '编辑', exact: true });
    await editReturn.scrollIntoViewIfNeeded();
    await editReturn.click();
    await expect(editor).toBeVisible();
    await expect(frame.locator('#field-departureCountry')).toHaveValue('JP');
    await expect(frame.locator('#field-arrivalCountry')).toHaveValue('CN');
    await expect(departureRegion).toHaveValue('日本');
    await expect(arrivalRegion).toHaveValue('中国');
    await departureRegion.click();
    await departureRegion.press('Escape');
    await expect(departureRegion).toHaveAttribute('aria-expanded', 'false');
    await expect(editor).toBeVisible();
    await expect(frame.locator('#field-returnDate')).toHaveCount(0);
    await expect(visaChoice).toHaveValue('');
    await chooseVisa('落地签');
    await fill('departurePlace', '');
    await fill('arrivalPlace', '深圳宝安');
    await chooseRegion('departureCountry', '法国', '法国 (FR)');
    async function checkDuringSaveRefresh(check) {
      let releaseRefresh;
      const pendingRefresh = new Promise(resolve => { releaseRefresh = resolve; });
      await page.route('**/api/records?**', async route => {
        await pendingRefresh;
        await route.continue();
      }, { times: 1 });
      try {
        await saveButton.click();
        await expect(editor).toBeHidden();
        await expect(records).toHaveAttribute('aria-busy', 'true');
        await expect(frame.locator('#notice')).toHaveText('正在加载记录…');
        await check();
      } finally {
        releaseRefresh();
      }
      await expect(records).toHaveAttribute('aria-busy', 'false');
    }
    await checkDuringSaveRefresh(async () => {
      await expect(crossingSearch).toBeDisabled();
      await expect(closeSearch).toBeDisabled();
    });
    await expect(crossingSearch).toBeEnabled();
    await expect(crossingSearch).toHaveValue('JP');
    await expect(cards).toHaveCount(2);
    await crossingSearch.fill('jAp');
    await expect(cards).toHaveCount(2);
    await expect(outbound).toHaveCount(2);
    await crossingSearch.fill('法国');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('从法国出境');
    await expect(cards.first()).toContainText('深圳宝安');
    await expect(usedVisa(cards.first())).toHaveText('落地签');
    await expectDetailRow(cards.first(), '出行护照', '使用签证');
    await cards.first().getByRole('button', { name: '编辑', exact: true }).click();
    await expect(visaField.getByRole('button', { name: '落地签' })).toBeVisible();
    await frame.locator('#cancel').click();
    await tab('签证');
    await expect(crossingSearch).toBeHidden();
    await expect(searchToggle).toBeHidden();
    if (process.env.VISA_SCREENSHOT) {
      fs.mkdirSync(path.join(source, 'docs'), { recursive: true });
      await setLanguage('en');
      await frame.locator('body').screenshot({ path: path.join(source, 'docs/screenshot.png'), animations: 'disabled' });
      await setLanguage('zh-CN');
    }
    const deleteButton = frame.getByRole('button', { name: '删除', exact: true });
    await answerDelete(deleteButton, false);
    await expect(frame.locator('#records article')).toHaveCount(1);
    await answerDelete(deleteButton);
    await expect(frame.locator('#error')).toContainText('仍有关联记录');
    await expect(frame.locator('#retry')).not.toBeVisible();
    await tab('出入境记录');
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(crossingSearch).toBeHidden();
    await expect(cards).toHaveCount(3);
    for (let remaining = 3; remaining > 0; remaining -= 1) {
      await answerDelete(cards.first().getByRole('button', { name: '删除', exact: true }));
      await expect(cards).toHaveCount(remaining - 1);
    }
    await expect(frame.getByRole('heading', { name: '还没有出入境记录' })).toBeVisible();
    await page.reload(); await setLanguage('zh-CN'); await tab('出入境记录');
    await expect(frame.getByRole('heading', { name: '还没有出入境记录' })).toBeVisible();
    await tab('签证申请');
    await expect(records.getByRole('heading', { name: '还没有签证申请' })).toBeVisible();
    const applicationNumberInput = frame.getByRole('textbox', { name: '申请编号', exact: true });
    const applicationNumberDetail = card => detailField(card, '申请编号').locator('dd');
    async function newApplication(status, place, number) {
      await frame.locator('#add').click();
      await expect(frame.locator('#field-adjustmentReason')).toHaveCount(0);
      await expect(applicationNumberInput).toHaveValue('');
      await select('passportId', oldId);
      await fill('destination', '日本'); await fill('type', '旅游');
      await select('status', status); await fill('applicationLocation', place);
      await fill('submittedOn', '2026-10-01');
      if (status !== 'reviewing') await fill('decidedOn', '2026-10-10');
      await fill('notes', status === 'refused' ? '材料不足，保留拒签历史' : '申请备注');
      if (number) await applicationNumberInput.fill(number);
      await save();
    }
    await newApplication('refused', '上海签证中心');
    await expect(frame.locator('#records')).toContainText('拒签');
    await expect(applicationNumberDetail(records)).toHaveCount(0);
    await expect(detailField(records, '申请地点')).toHaveClass('detail-wide');
    await expect(frame.getByRole('button', { name: '生成签证', exact: true })).toHaveCount(0);
    await newApplication('reviewing', 'OnlineVisaApplicationCentre'.repeat(5), '  0042-Jp-abCD  ');
    const reviewing = frame.locator('#records article').filter({ hasText: '审核中' });
    const revealNumbers = frame.getByRole('checkbox', { name: '显示证件号码' });
    await expect(reviewing.locator('.record-subtitle')).toHaveText('旅游');
    await expect(reviewing.getByText('2026-10-01', { exact: true })).toHaveCount(1);
    await expectDetailRow(reviewing, '申请地点', '申请编号');
    await expectDetailRow(reviewing, '申请日期', '结果日期');
    await expect(detailField(reviewing, '结果日期').locator('dd')).toHaveText('未填写');
    await expect(applicationNumberDetail(reviewing)).toHaveText('•••• abCD');
    await expect(reviewing).not.toContainText('0042-Jp-abCD');
    await revealNumbers.check();
    await expect(applicationNumberDetail(reviewing)).toHaveText('0042-Jp-abCD');
    await revealNumbers.uncheck();
    await reviewing.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(applicationNumberInput).toHaveValue('0042-Jp-abCD');
    await applicationNumberInput.fill('A'.repeat(81));
    await saveButton.click();
    await expect(formError).toHaveText('申请编号不能超过 80 个字符');
    await expect(editor).toBeVisible();
    const editedApplicationNumber = `0098-jP-${'A'.repeat(68)}Zz09`;
    await applicationNumberInput.fill(editedApplicationNumber);
    await select('status', 'approved');
    let releaseApplicationSave;
    const pendingApplicationSave = new Promise(resolve => { releaseApplicationSave = resolve; });
    await page.route('**/api/applications/save?**', async route => {
      await pendingApplicationSave;
      await route.fulfill({ status: 503, json: { error: 'Temporary test failure' } });
    }, { times: 1 });
    try {
      await saveButton.click();
      await expect(saveButton).toHaveText('正在保存…');
      await expect(applicationNumberInput).toBeDisabled();
    } finally {
      releaseApplicationSave();
    }
    await expect(formError).toContainText('请再次点击“保存记录”重试');
    await expect(applicationNumberInput).toHaveValue(editedApplicationNumber);
    await save();
    await expect(frame.locator('#records article')).toHaveCount(2);
    const approved = frame.locator('#records article').filter({ hasText: '获批' });
    await frame.getByRole('button', { name: '生成签证', exact: true }).click();
    await expect(frame.getByRole('heading', { name: '新增签证', exact: true })).toBeVisible();
    await expect(frame.locator('#field-passportId')).toHaveValue(oldId);
    await expect(frame.locator('#field-destination')).toHaveValue('日本');
    await expect(frame.locator('#field-type')).toHaveValue('旅游');
    const applicationId = await frame.locator('#field-applicationId').inputValue();
    assert.ok(applicationId);
    assert.notEqual(applicationId, editedApplicationNumber);
    await expect(frame.locator('#field-number')).toHaveValue('');
    await fill('validFrom', '2026-11-01'); await fill('validUntil', '2027-11-01');
    await save();
    await expect(frame.locator('#records article')).toHaveCount(2);
    await tab('签证申请');
    await expect(frame.getByRole('button', { name: '生成签证', exact: true })).toHaveCount(0);
    await expect(detailField(approved, '关联签证')).toHaveClass('detail-wide');
    await approved.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(editor).toBeVisible();
    await select('status', 'refused');
    await frame.getByRole('button', { name: '保存记录', exact: true }).click();
    await expect(frame.locator('#form-error')).toContainText('已关联签证');
    await frame.getByRole('button', { name: '取消', exact: true }).click();
    await answerDelete(approved.getByRole('button', { name: '删除', exact: true }));
    await expect(frame.locator('#error')).toContainText('仍有关联记录');
    await page.route('**/api/records?**', async route => {
      const response = await route.fetch();
      const allRecords = await response.json();
      const legacyApplication = allRecords.applications.find(record => record.status === 'refused');
      delete legacyApplication.applicationNumber;
      await route.fulfill({ response, json: allRecords });
    }, { times: 1 });
    await page.reload(); await setLanguage('zh-CN'); await tab('签证申请');
    await expect(frame.locator('#records article')).toHaveCount(2);
    await expect(frame.locator('#records')).toContainText('拒签');
    await expect(frame.locator('#records')).toContainText('获批');
    const refused = cards.filter({ hasText: '拒签' });
    await expect(applicationNumberDetail(refused)).toHaveCount(0);
    await refused.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(applicationNumberInput).toHaveValue('');
    await save();
    await expect(applicationNumberDetail(approved)).toHaveText('•••• Zz09');
    const narrowPage = await browser.newPage({ viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await narrowPage.goto(`http://127.0.0.1:${port}/preview`);
      const narrow = narrowPage.frameLocator('iframe');
      await expect(narrow.locator('#records')).toHaveAttribute('aria-busy', 'false');
      await narrow.locator('#tab-applications').tap();
      await narrow.locator('#reveal').check();
      const card = narrow.locator('#records article').filter({ has: narrow.getByText('Approved', { exact: true }) });
      await expect(detailField(card, 'Application number', narrow).locator('dd')).toHaveText(editedApplicationNumber);
      await expectDetailRow(card, 'Application date', 'Decision date', narrow);
      assert.ok(await card.evaluate(node => [node, ...node.querySelectorAll('.details > div, .record-actions')]
        .every(block => block.scrollWidth <= block.clientWidth)), 'application details and actions must fit the card');
      for (const label of ['Application location', 'Application number']) {
        const lines = await detailField(card, label, narrow).locator('dd').evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length;
        });
        assert.ok(lines > 1, `${label} must wrap long values`);
      }
    } finally {
      await narrowPage.close();
    }
    await approved.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(applicationNumberInput).toHaveValue(editedApplicationNumber);
    await applicationNumberInput.fill('');
    await save();
    await expect(applicationNumberDetail(approved)).toHaveCount(0);
    if (process.env.VISA_SCREENSHOT) {
      await setLanguage('en');
      await frame.locator('body').screenshot({ path: path.join(source, 'docs/applications.png'), animations: 'disabled' });
      await setLanguage('zh-CN');
    }
    await tab('出入境记录');
    await tab('港澳通行证');
    await frame.locator('#add').click();
    await fill('holder', '港澳演示用户'); await fill('number', 'H12345678');
    await select('status', 'current'); await fill('issuedOn', '2020-01-01'); await fill('expiresOn', '2030-01-01');
    await select('hkEndorsementType', 'personalTravel');
    await fill('hkEndorsementValidFrom', '2026-01-01'); await fill('hkEndorsementValidUntil', '2026-12-31'); await fill('hkEndorsementTotalEntries', '2');
    await save();
    await expect(frame.locator('#records')).toContainText('港澳演示用户');
    await expect(frame.locator('#records')).toContainText('香港签注');
    await expect(frame.locator('#overview .metric').filter({ hasText: '港澳通行证档案' }).locator('strong')).toHaveText('1');
    await tab('港澳出入境记录');
    const permitSearch = frame.getByRole('searchbox', { name: '按目的地或口岸搜索' });
    await expect(frame.getByRole('heading', { name: '还没有港澳出入境记录' })).toBeVisible();
    await expect(searchToggle).toBeHidden();
    await expect(permitSearch).toBeHidden();
    await frame.locator('#add').click();
    const permitId = await frame.locator('#field-permitId option').nth(1).getAttribute('value');
    await select('permitId', permitId);
    await select('destination', 'hongKong');
    await fill('entryDate', '2026-11-20'); await select('entryPort', 'luohu');
    const exitPort = frame.locator('#field-exitPort');
    const exitField = frame.locator('.field[data-key="exitPort"]');
    const exitTrigger = exitField.getByRole('button');
    async function chooseExitPort(name) {
      await exitTrigger.click();
      await exitField.getByRole('option', { name, exact: true }).click();
    }
    await expect(exitPort).toHaveClass(/trek-select-native-hidden/);
    await expect(exitField).toBeHidden();
    await fill('exitDate', '2026-11-21');
    await expect(exitTrigger).toBeVisible();
    await expect(exitPort).toHaveJSProperty('required', true);
    await chooseExitPort('深圳湾');
    await save();
    const crossing = destination => frame.locator('#records article').filter({ has: frame.getByRole('heading', { name: destination, exact: true }) });
    const hongKong = crossing('香港');
    const departureDetail = card => card.locator('.details > div').filter({ has: frame.getByText('离境口岸', { exact: true }) }).locator('dd');
    await expect(hongKong.locator('.record-subtitle')).toHaveText('罗湖 / 罗湖口岸 → 深圳湾');
    await expect(departureDetail(hongKong)).toHaveText('深圳湾');
    await expect(permitSearch).toBeHidden();
    await searchToggle.click();
    await expect(permitSearch).toBeFocused();
    await permitSearch.fill('shenzhen bay');
    await expect(hongKong).toBeVisible();
    await expect(cards).toHaveCount(1);
    await expect(frame.locator('#overview .metric').filter({ hasText: '港澳出入境记录' }).locator('strong')).toHaveText('1');
    await tab('港澳通行证');
    await expect(frame.locator('#records')).toContainText('1 次 / 2 次');

    await tab('港澳出入境记录');
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(permitSearch).toBeHidden();
    await hongKong.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(exitPort).toHaveValue('shenzhenBay');
    await fill('exitDate', '');
    await expect(exitField).toBeHidden();
    await save();
    await expect(hongKong.locator('.record-subtitle')).toHaveText('罗湖 / 罗湖口岸 → 尚未离境');
    await expect(departureDetail(hongKong)).toHaveText('未填写');

    await frame.locator('#add').click();
    await select('permitId', permitId);
    await select('destination', 'macao');
    await fill('entryDate', '2026-11-20'); await select('entryPort', 'gongbei');
    await fill('exitDate', '2026-11-21');
    await chooseExitPort('横琴 / 莲花口岸');
    await setLanguage('en');
    await expect(exitPort).toHaveValue('hengqin');
    await expect(frame.locator('#field-entryPort')).toHaveValue('gongbei');
    await chooseExitPort('Other (enter port name)');
    await fill('exitPortOther', '澳门临时客运码头');
    await setLanguage('zh-CN');
    await expect(frame.locator('#field-exitPortOther')).toHaveValue('澳门临时客运码头');
    await save();

    const macao = crossing('澳门');
    await expect(macao.locator('.record-subtitle')).toHaveText('拱北 / 关闸 → 澳门临时客运码头');
    await expect(departureDetail(macao)).toHaveText('澳门临时客运码头');
    await searchToggle.press('Space');
    await expect(permitSearch).toHaveAttribute('placeholder', '按目的地或口岸搜索');
    await expectInlineSearch(permitSearch);
    for (const [query, destination] of [
      ['  hOnG kOnG  ', '香港'], ['罗湖', '香港'], ['Portas do Cerco', '澳门'],
      ['临时客运', '澳门'], ['Macau', '澳门'],
    ]) {
      await permitSearch.fill(query);
      await expect(cards).toHaveCount(1);
      await expect(crossing(destination)).toBeVisible();
    }
    await permitSearch.fill('深圳湾');
    await expect(records.getByRole('status')).toHaveText('没有符合搜索条件的出入境记录。');
    await closeSearch.click();
    await expect(permitSearch).toBeHidden();
    await expect(searchToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(cards).toHaveCount(2);
    await page.reload(); await setLanguage('zh-CN'); await tab('港澳出入境记录');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => frame.locator('body').evaluate(() => window.innerWidth <= 390)).toBe(true);
    await expect(macao.locator('.record-subtitle')).toBeVisible();
    await expect(departureDetail(macao)).toHaveText('澳门临时客运码头');
    assert.equal(await frame.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth), true, 'crossings must fit the mobile viewport');
    // The real page host uses fill mode. Width-only previews leave body scrolling
    // enabled and cannot catch a missing scroll container inside the plugin.
    const phoneContext = await browser.newContext({
      viewport: { width: 440, height: 956 }, isMobile: true, hasTouch: true,
    });
    try {
      const phone = await phoneContext.newPage();
      phone.on('pageerror', error => errors.push(error.message));
      await phone.goto(`http://127.0.0.1:${port}/preview`);
      await phone.addStyleTag({ content: `
        html, body, .stage, .wrap { height: 100%; }
        body { overflow: hidden; }
        header, .hint { display: none !important; }
        .stage { padding: 0; }
        iframe { height: 100% !important; }
      ` });
      const phoneFrame = phone.frameLocator('iframe');
      await expect(phoneFrame.locator('#records')).toHaveAttribute('aria-busy', 'false');
      const context = await phoneFrame.locator('body').evaluate(() => window.trek.context);
      await phone.evaluate(context => {
        document.querySelector('iframe').contentWindow.postMessage({
          ...context,
          viewport: { formFactor: 'phone', surface: 'plugin-page', fill: true },
        }, '*');
      }, context);
      await expect(phoneFrame.locator('html')).toHaveAttribute('data-fill', '');
      const scroller = phoneFrame.locator('main');
      const session = await phoneContext.newCDPSession(phone);
      await session.send('Input.synthesizeScrollGesture', {
        x: 190, y: 640, yDistance: -400, speed: 600,
        gestureSourceType: 'touch', preventFling: true,
      });
      await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
      async function assertDateFieldsFit() {
        const layout = await phoneFrame.locator('#editor').evaluate(dialog => ({
          fits: dialog.scrollWidth <= dialog.clientWidth,
          dates: [...dialog.querySelectorAll('input[type="date"]')].filter(input => input.getClientRects().length).map(input => ({
            name: input.name,
            width: input.getBoundingClientRect().width,
            available: input.parentElement.getBoundingClientRect().width,
          })),
        }));
        assert.equal(layout.fits, true, 'date fields must not make the dialog scroll horizontally');
        for (const input of layout.dates) {
          assert.ok(input.width <= input.available + 1, `${input.name} must fit its form column`);
        }
      }
      for (const recordKind of ['passports', 'visas', 'applications', 'stays', 'permits', 'permitStays']) {
        await phoneFrame.locator(`#tab-${recordKind}`).tap();
        await expect(phoneFrame.locator(`#tab-${recordKind}`)).toHaveAttribute('aria-selected', 'true');
        if (recordKind === 'visas') {
          await expectDetailRow(phoneFrame.locator('#records article').first(), 'Visa validity', 'Passport holding the visa', phoneFrame);
        }
        await phoneFrame.locator('#add').tap();
        await expect(phoneFrame.locator('#editor')).toBeVisible();
        await expect(phoneFrame.locator('#editor-title')).toBeFocused();
        await expect(phoneFrame.locator('#close')).not.toBeFocused();
        if (recordKind === 'applications') {
          const number = phoneFrame.getByRole('textbox', { name: 'Application number', exact: true });
          await number.tap();
          await number.fill('001-Track-A');
          await expect(number).toHaveValue('001-Track-A');
          await assertDateFieldsFit();
        }
        await phoneFrame.locator('#cancel').tap();
        await expect(phoneFrame.locator('#editor')).toBeHidden();
      }
      await phoneFrame.locator('#tab-stays').tap();
      await expect(phoneFrame.locator('#tab-stays')).toHaveAttribute('aria-selected', 'true');
      await phoneFrame.locator('#add').tap();
      await expect(phoneFrame.locator('#editor')).toBeVisible();
      await assertDateFieldsFit();
      await phoneFrame.locator('#region-departureCountry').tap();
      await phoneFrame.locator('#region-departureCountry').fill('中国');
      await assertDateFieldsFit();
      await phoneFrame.getByRole('option', { name: 'China (CN)', exact: true }).tap();
      await phoneFrame.locator('#region-arrivalCountry').tap();
      await phoneFrame.locator('#region-arrivalCountry').fill('jp');
      await phoneFrame.getByRole('option', { name: 'Japan (JP)', exact: true }).tap();
      await phoneFrame.locator('#field-crossingDate').fill('2026-11-24');
      await phoneFrame.locator('#field-returnDate').fill('2026-11-25');
      await assertDateFieldsFit();
      await phoneFrame.locator('#field-returnDate').fill('');
      await phoneFrame.locator('#field-passportId').selectOption(newId, { force: true });
      await phoneFrame.locator('#save').tap();
      await expect(phoneFrame.locator('#editor')).toBeHidden();
      const phoneCards = phoneFrame.locator('#records article');
      await expect(phoneCards).toHaveCount(1);
      await expectDetailRow(phoneCards, 'Travel passport', 'Visa used', phoneFrame);
      await expect(detailField(phoneCards, 'Visa used', phoneFrame).locator('dd')).toHaveText('No linked visa');
      const phoneSearchToggle = phoneFrame.getByRole('button', { name: 'Search records' });
      const phoneCloseSearch = phoneFrame.getByRole('button', { name: 'Clear and close search' });
      const phoneSearch = phoneFrame.getByRole('searchbox', { name: 'Search by country or region' });
      await expect(phoneSearch).toBeHidden();
      await phoneSearchToggle.tap();
      await expect(phoneSearch).toHaveAttribute('placeholder', 'Search by country or region');
      await expect(phoneSearch).toBeFocused();
      await expectInlineSearch(phoneSearch);
      await expect(phoneFrame.locator('#reveal')).toBeHidden();
      await phoneSearch.fill('France');
      await expect(phoneFrame.getByText('No crossings match your search.')).toBeVisible();
      await phoneCloseSearch.tap();
      await expect(phoneSearch).toBeHidden();
      await expect(phoneFrame.locator('#reveal')).toBeVisible();
      await expect(phoneCards).toHaveCount(1);
      assert.ok(await phoneFrame.locator('main').evaluate(node => node.scrollWidth <= node.clientWidth));
      await phoneCards.getByRole('button', { name: 'Edit', exact: true }).tap();
      await expect(phoneFrame.locator('#editor')).toBeVisible();
      await phoneFrame.locator('#cancel').tap();
      await expect(phoneFrame.locator('#editor')).toBeHidden();
      await phoneFrame.locator('#tab-permitStays').tap();
      const phonePermitSearch = phoneFrame.getByRole('searchbox', { name: 'Search by destination or port' });
      await expect(phonePermitSearch).toBeHidden();
      await phoneSearchToggle.tap();
      await expect(phonePermitSearch).toBeFocused();
      await expectInlineSearch(phonePermitSearch);
      await phonePermitSearch.fill('Lo Wu');
      await expect(phoneCards).toHaveCount(1);
      await expect(phoneCards.first()).toContainText('Hong Kong');
      await phoneCloseSearch.tap();
      await expect(phonePermitSearch).toBeHidden();
      await expect(phoneCards).toHaveCount(2);
      assert.ok(await phoneFrame.locator('main').evaluate(node => node.scrollWidth <= node.clientWidth));
      await phoneFrame.locator('#tab-passports').tap();
      await expect(phoneFrame.locator('#tab-passports')).toHaveAttribute('aria-selected', 'true');
    } finally {
      await phoneContext.close();
    }
    await page.route('**/api/records?**', async route => {
      const response = await route.fetch();
      const allRecords = await response.json();
      allRecords.stays.push({
        id: 'legacy-stay', passportId: newId, entryLocation: '日本旧记录',
        entryDate: '2025-06-10', phase: 'completed', days: 2,
      });
      await route.fulfill({ response, json: allRecords });
    }, { times: 1 });
    await page.reload(); await setLanguage('zh-CN'); await tab('出入境记录');
    const legacyCard = cards.filter({ hasText: '日本旧记录' });
    await expect(legacyCard).toBeVisible();
    await expect(usedVisa(legacyCard)).toHaveText('未关联签证');
    await expectDetailRow(legacyCard, '出行护照', '使用签证');
    await page.setViewportSize({ width: 1440, height: 1100 });
    await legacyCard.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(tripPicker).toHaveValue('');
    const legacyVisa = await visaField.boundingBox();
    const legacyLink = await tripField.boundingBox();
    assert.ok(legacyVisa.x < legacyLink.x && Math.abs(legacyVisa.y - legacyLink.y) < 1);
    await frame.locator('#cancel').click();
    await searchToggle.click();
    await crossingSearch.fill('日本');
    await expect(cards).toHaveCount(1);
    await expect(legacyCard).toHaveCount(0);
    await crossingSearch.fill('');
    await expect(legacyCard).toBeVisible();
    // The SDK preview defaults to a personal page. Simulate the two planner
    // contexts while keeping real plugin routes and the same SQLite database.
    async function visitTrip(id, name) {
      const context = await frame.locator('body').evaluate(() => window.trek.context);
      await page.evaluate(({ context, id }) => {
        document.querySelector('iframe').contentWindow.postMessage({
          ...context, type: 'trek:context', tripId: id, viewport: { surface: 'trip-tab', formFactor: 'phone', fill: true },
          locale: 'zh-CN', theme: 'dark',
        }, '*');
      }, { context, id });
      await expect(frame.locator('.heading')).toContainText(name);
      await expect(frame.locator('#trip-bar')).toBeVisible();
      await expect(frame.locator('#tab-applications')).toBeHidden();
    }
    async function saveSettings() {
      await frame.locator('#settings-save').click();
      await expect(frame.locator('#trip-settings')).toBeHidden();
      await expect(frame.locator('#records')).toHaveAttribute('aria-busy', 'false');
    }
    await page.setViewportSize({ width: 393, height: 852 });
    // The planner uses a fixed frame between the phone's top and bottom bars.
    // The SDK preview otherwise resizes the frame when a dialog changes height.
    await page.addStyleTag({ content: `
      header, .hint { display: none !important; }
      .stage { padding: 0; }
      iframe { height: calc(100dvh - 176px) !important; }
    ` });
    // The preview always acts as user 1. Seed the other member's grant in its isolated DB.
    function setIncomingShare(role) {
      const db = new DatabaseSync(path.join(pluginDir, '.trek-dev', 'db.sqlite'));
      try {
        if (role) db.prepare('INSERT OR REPLACE INTO trip_shares (trip_id, user_id, member_id, role) VALUES (11, 2, 1, ?)').run(role);
        else db.exec('DELETE FROM trip_shares WHERE trip_id = 11 AND user_id = 2 AND member_id = 1');
      } finally {
        db.close();
      }
    }
    setIncomingShare('read');
    await visitTrip(11, 'Tokyo');
    const ownerControl = frame.locator('#trip-bar .trip-picker');
    const ownerPicker = frame.getByRole('combobox', { name: '选择资料所属人' });
    await expect(ownerPicker).toBeVisible();
    await expect(frame.locator('#trip-role, #trip-audience')).toHaveCount(0);
    await expect(ownerPicker.locator('option:checked')).toHaveText('我的资料');
    for (const [width, height] of [[440, 956], [320, 720], [293, 696], [393, 852]]) {
      await page.setViewportSize({ width, height });
      // The sandbox can have a smaller viewport even when the host iframe fits.
      await expect.poll(() => frame.locator('body').evaluate(() => [innerWidth, innerHeight]))
        .toEqual([width, height - 176]);
      const controls = await frame.locator('#trip-bar button, #trip-owner').evaluateAll(nodes =>
        nodes.map(node => Math.round(node.getBoundingClientRect().top)));
      assert.equal(controls.length, 3);
      assert.equal(new Set(controls).size, 1, 'selector and actions must share one row');
      const fits = await ownerPicker.evaluate(select => {
        const style = getComputedStyle(select);
        const available = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const context = document.createElement('canvas').getContext('2d');
        context.font = style.font;
        return context.measureText(select.selectedOptions[0].text).width <= available;
      });
      assert.ok(fits, `the selected owner label must fit at ${width}px`);
      const tabsFit = await frame.locator('#tabs button:visible').evaluateAll(tabs => tabs.every(tab => {
        const text = document.createRange();
        text.selectNodeContents(tab);
        return text.getClientRects().length === 1 && tab.scrollWidth <= tab.clientWidth;
      }));
      assert.ok(tabsFit, `empty trip tab labels and counts must fit on one line at ${width}px`);
      assert.ok(await frame.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await expect(cards).toHaveCount(0);
    await page.route('**/api/records?**', route => route.fulfill({ status: 503, json: { error: 'offline' } }), { times: 1 });
    await frame.locator('#choose-documents').click();
    await expect(frame.locator('#settings-retry')).toBeVisible();
    await frame.locator('#settings-retry').click();
    const archive = frame.locator('#settings-personal');
    await expect(archive).toBeVisible();
    const footer = frame.locator('#trip-settings .dialog-actions');
    assert.ok(await footer.evaluate(el => {
      const [personal, cancel, save] = [...el.querySelectorAll('button:not([hidden])')].map(b => b.getBoundingClientRect());
      const box = el.getBoundingClientRect();
      return Math.abs(personal.x - box.x) < 1 && personal.right < cancel.left && cancel.right < save.left &&
        Math.abs(box.right - save.right) < 1 && personal.top === cancel.top && cancel.top === save.top;
    }), 'personal archive should sit at the left of the footer with both actions on the right');
    await archive.click();
    await expect(page.locator('#toast')).toContainText('/plugins/visa-manager');
    await frame.locator(`input[value="${newId}"]`).check();
    await frame.locator(`input[value="${permitId}"]`).check();
    await saveSettings();
    await expect(cards).toHaveCount(1);
    await expect(frame.locator('#add')).toBeHidden();
    await frame.locator('#share').click();
    await expect(archive).toBeHidden();
    const pickers = frame.locator('#trip-owner, #settings-list select');
    await expect(pickers).toHaveCount(2);
    for (const picker of await pickers.all()) {
      const layout = await picker.evaluate(select => {
        const arrow = getComputedStyle(select.parentElement, '::after');
        return {
          appearance: getComputedStyle(select).appearance,
          height: select.getBoundingClientRect().height,
          arrow: arrow.content,
          inset: parseFloat(arrow.insetInlineEnd),
          pointerEvents: arrow.pointerEvents,
        };
      });
      assert.equal(layout.appearance, 'none');
      assert.ok(layout.height >= 44);
      assert.notEqual(layout.arrow, 'none');
      assert.ok(layout.inset >= 12 && layout.inset <= 18);
      assert.equal(layout.pointerEvents, 'none');
    }
    for (const selector of ['main', '#trip-bar', '#tabs', '#trip-settings']) {
      assert.ok(await frame.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth), selector + ' must fit the phone');
    }
    await frame.locator('#settings-list select').selectOption('read');
    await saveSettings();
    await frame.locator('#share').click();
    await expect(frame.locator('#settings-list select')).toHaveValue('read');
    await frame.locator('#settings-cancel').click();
    for (const role of ['read', 'manage']) {
      if (role === 'manage') setIncomingShare(role);
      await ownerPicker.selectOption('2');
      await expect(ownerPicker).toHaveValue('2');
      await expect(frame.locator('#share')).toBeHidden();
      await expect(frame.locator('#reveal')).toBeVisible({ visible: role === 'manage' });
      await ownerPicker.selectOption('1');
      await expect(frame.locator('#share')).toBeVisible();
    }
    // Our outgoing grant remains active after the last incoming grant is revoked.
    setIncomingShare(null);
    await frame.locator('body').evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(ownerControl).toBeHidden();
    await expect(frame.locator('#choose-documents')).toBeVisible();
    await expect(frame.locator('#share')).toBeVisible();
    assert.ok(await frame.locator('#trip-bar').evaluate(bar =>
      bar.lastElementChild.getClientRects().length === 0 &&
      Math.abs(bar.querySelector('#share').getBoundingClientRect().right - bar.getBoundingClientRect().right) < 1));
    await frame.locator('#tab-permitStays').click();
    await frame.locator('#add').click();
    await expect(tripField).toHaveCount(0);
    await expect(frame.locator('#field-entryDate')).toHaveValue('2027-04-01');
    await expect(frame.locator('#field-exitDate')).toHaveValue('2027-04-10');
    await select('destination', 'hongKong');
    await select('entryPort', 'luohu');
    await chooseExitPort('深圳湾');
    await save();
    await expect(cards).toHaveCount(1);
    await expect(openTrip).toHaveCount(0);
    await visitTrip(12, 'Undated trip');
    await expect(ownerControl).toBeHidden();
    await expect(cards).toHaveCount(0);
    await frame.locator('#share').click();
    await expect(frame.locator('#settings-list')).toContainText('暂无其他成员');
    await frame.locator('#settings-cancel').click();
    await frame.locator('#choose-documents').click();
    await frame.locator(`input[value="${newId}"]`).check();
    await saveSettings();
    await frame.locator('#tab-stays').click();
    await frame.locator('#add').click();
    await expect(frame.locator('#field-crossingDate')).toHaveValue('');
    await expect(frame.locator('#field-returnDate')).toHaveValue('');
    await fill('crossingDate', '2027-06-01');
    await chooseRegion('departureCountry', '中国', '中国 (CN)');
    await chooseRegion('arrivalCountry', '日本', '日本 (JP)');
    await save();
    await expect(cards).toHaveCount(1);
    await expect(openTrip).toHaveCount(0);
    await frame.locator('#reveal').check();
    const addBeforeSearch = await frame.locator('#add').boundingBox();
    await searchToggle.click();
    await expectInlineSearch(crossingSearch);
    assert.deepEqual(await frame.locator('#add').boundingBox(), addBeforeSearch);
    await crossingSearch.fill('FR');
    await expect(cards).toHaveCount(0);
    await closeSearch.click();
    await expect(frame.locator('#reveal')).toBeChecked();
    await expect(cards).toHaveCount(1);
    await searchToggle.click();
    await crossingSearch.fill('日本');
    await expect(cards).toHaveCount(1);
    await visitTrip(11, 'Tokyo');
    await expect(ownerControl).toBeHidden();
    await expect(crossingSearch).toBeHidden();
    await expect(frame.locator('#crossing-search')).toHaveValue('');
    await frame.locator('#share').click();
    await expect(frame.locator('#settings-list select')).toHaveValue('read');
    await frame.locator('#settings-cancel').click();
    await expect(frame.locator('#tab-permits')).toContainText('1');
    // The SDK preview displays the destination sent through trek.navigate.
    await page.reload();
    await setLanguage('zh-CN');
    for (const [label, id] of [['出入境记录', 12], ['港澳出入境记录', 11]]) {
      await tab(label);
      await expect(openTrip).toHaveCount(1);
      await expect(records).not.toContainText('关联行程');
      await expect(records).not.toContainText(`#${id}`);
      await openTrip.click();
      await expect(page.locator('#toast')).toContainText(`/trips/${id}?tab=plan`);
    }
    await tab('出入境记录');
    await cards.filter({ hasText: '进入行程' }).getByRole('button', { name: '编辑', exact: true }).click();
    await expect(tripPicker).toHaveValue('12');
    await checkDuringSaveRefresh(() => expect(openTrip).toBeHidden());
    await expect(openTrip).toBeVisible();

    await tab('港澳出入境记录');
    const tripListPath = '**/api/trips?**';
    await page.route(tripListPath, route => route.fulfill({ json: { trips: [] } }), { times: 1 });
    await frame.locator('#add').click();
    await expect(tripField).toContainText('暂无可关联的行程');
    await expect(saveButton).toBeEnabled();
    await frame.locator('#cancel').click();
    const linkedPermit = cards.filter({ hasText: '进入行程' }).getByRole('button', { name: '编辑', exact: true });
    await page.route(tripListPath, route => route.fulfill({ json: { trips: [] } }), { times: 1 });
    await linkedPermit.click();
    await expect(tripPicker).toHaveValue('11');
    await expect(tripPicker.locator('option:checked')).toHaveText('原行程（当前不可用）');
    await select('linkTripId', '');
    await setLanguage('en');
    await expect(tripPicker).toHaveValue('');
    await setLanguage('zh-CN');
    await frame.locator('#cancel').click();
    await page.route(tripListPath, route => route.fulfill({ status: 503, json: { error: 'offline' } }), { times: 1 });
    await linkedPermit.click();
    await expect(tripField.getByRole('button', { name: /重试/ })).toBeVisible();
    await save();
    await expect(openTrip).toHaveCount(1);

    await tab('出入境记录');
    let releaseTrips;
    const pendingTrips = new Promise(resolve => { releaseTrips = resolve; });
    await page.route(tripListPath, async route => {
      await pendingTrips;
      await route.fulfill({ status: 503, json: { error: 'offline' } });
    }, { times: 1 });
    await frame.locator('#add').click();
    try { await expect(tripField).toContainText('正在加载行程'); }
    finally { releaseTrips(); }
    await tripField.getByRole('button', { name: /重试/ }).click();
    await expect(tripPicker).toHaveValue('');
    await expect(tripPicker.locator('option')).toHaveText([
      '不关联行程', 'Tokyo · 2027-04-01 – 2027-04-10', 'Undated trip · 日期未定',
    ]);
    await chooseRegion('departureCountry', '中国', '中国 (CN)');
    await chooseRegion('arrivalCountry', '日本', '日本 (JP)');
    await fill('crossingDate', '2027-04-01');
    await fill('returnDate', '2027-04-10');
    await select('passportId', newId);
    await select('visaSelection', visaId);
    await select('linkTripId', '11');
    const phoneVisa = await visaField.boundingBox();
    const phoneLink = await tripField.boundingBox();
    assert.ok(phoneVisa.y + phoneVisa.height <= phoneLink.y && Math.abs(phoneVisa.x - phoneLink.x) < 1);
    async function answerLink(yes, missingVisa) {
      const confirmation = page.waitForEvent('dialog', { timeout: 5000 }).then(async dialog => {
        const message = dialog.message();
        if (yes) await dialog.accept();
        else await dialog.dismiss();
        assert.match(message, /Tokyo.*阅读 1 人，管理 0 人.*备注/s);
        if (missingVisa) assert.match(message, /同时选入本次使用的签证/);
        else assert.doesNotMatch(message, /同时选入/);
      });
      await Promise.all([confirmation, saveButton.click()]);
      await expect(saveButton).toBeEnabled();
    }
    await answerLink(false, true);
    await expect(tripPicker).toHaveValue('11');
    await expect(openTrip).toHaveCount(1);
    await answerLink(true, true);
    await expect(editor).toBeHidden();
    await expect(openTrip).toHaveCount(3);
    // Already-selected permits still require review when notes will be shared.
    await tab('港澳出入境记录');
    await frame.locator('#add').click();
    await select('permitId', permitId);
    await select('destination', 'hongKong');
    await fill('entryDate', '2027-04-09');
    await select('entryPort', 'luohu');
    await select('linkTripId', '11');
    await answerLink(true, false);
    await expect(editor).toBeHidden();
    await expect(openTrip).toHaveCount(2);
    await visitTrip(11, 'Tokyo');
    await frame.locator('#tab-permitStays').click();
    await expect(cards).toHaveCount(2);
    await frame.locator('#tab-stays').click();
    await expect(cards).toHaveCount(2);
    await expect(frame.locator('#tab-visas')).toContainText('1');
    await page.reload();
    await setLanguage('zh-CN');
    await tab('出入境记录');
    const outboundEdit = cards.filter({ hasText: '2027-04-01' }).getByRole('button', { name: '编辑', exact: true });
    await outboundEdit.click();
    await expect(tripPicker).toHaveValue('11');
    await select('visaSelection', '');
    await select('linkTripId', '12');
    await save();
    await outboundEdit.click();
    await expect(tripPicker).toHaveValue('12');
    await select('linkTripId', '11');
    await answerLink(false, false);
    await frame.locator('#cancel').click();
    await outboundEdit.click();
    await expect(tripPicker).toHaveValue('12');
    await select('linkTripId', '');
    await save();
    await expect(openTrip).toHaveCount(2);
    await expect(cards.filter({ hasText: '2027-04-01' })).not.toContainText('进入行程');
    await visitTrip(11, 'Tokyo');
    await frame.locator('#tab-stays').click();
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText('2027-04-10');
    await expect(frame.locator('#tab-visas')).toContainText('1');
    assert.deepEqual(errors, []);
    console.log('Browser smoke passed: visa and permit records, permit ports and usage counts, application numbers and outcomes, country and port searches, crossing visa choices and card layout, legacy and paired crossings, validation, loading and saving retry, persistence, guarded deletion, phone touch, trip selection, membership, sharing, undated trips, linking and confirmation.');
  } finally {
    if (browser) await browser.close();
    const exited = new Promise(resolve => child.once('exit', resolve));
    if (child.exitCode === null) { child.kill('SIGTERM'); await exited; }
    fs.rmSync(scratch, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
