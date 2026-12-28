'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const plugin = require('../server');
const { summarize, validate } = require('../server/domain');

async function setup(t, config = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  const ctx = { config, db: {
    async migrate(_id, sql) { db.exec(sql); },
    async exec(sql, ...args) { return db.prepare(sql).run(...args); },
    async query(sql, ...args) { return db.prepare(sql).all(...args); },
    async tx(ops) {
      db.exec('BEGIN');
      try {
        const results = ops.map(({ sql, args = [] }) => sql.startsWith('SELECT') ? { rows: db.prepare(sql).all(...args) } : db.prepare(sql).run(...args));
        db.exec('COMMIT'); return { results };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  } };
  await plugin.onLoad(ctx);
  async function call(method, path, body = undefined, userId = 1, query = {}) {
    const route = plugin.routes.find(route => route.method === method && route.path === path);
    assert.ok(route, `${method} ${path}`);
    const result = await route.handler({ user: userId === null ? null : { id: userId }, body, query }, ctx);
    assert.equal(result.headers['cache-control'], 'no-store');
    return { status: result.status, body: JSON.parse(result.body) };
  }
  async function add(kind, body, userId = 1) {
    const endpoint = kind === 'permitStays' ? 'permit-stays' : kind;
    const result = await call('POST', `/${endpoint}/save`, body, userId);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.id;
  }
  async function addLegacyStay(body) {
    const id = randomUUID();
    const record = validate('stays', body, { legacyStay: true });
    await ctx.db.exec('INSERT INTO stays (user_id, id, data, passport_id, visa_id) VALUES (1, ?, ?, ?, ?)',
      id, JSON.stringify(record), record.passportId, record.visaId);
    return id;
  }
  return { ctx, call, add, addLegacyStay };
}
const passport = { holder: '本人', number: 'E12345678', country: '中国', issuedOn: '2018-01-01', expiresOn: '2028-01-01', status: 'current' };
const visa = { destination: '日本', type: '旅游', validFrom: '2026-01-01', validUntil: '2029-01-01', totalEntries: 2 };
const crossing = { departureCountry: 'CN', arrivalCountry: 'JP', crossingDate: '2026-11-01' };
const stay = { destination: '日本', entryDate: '2026-11-01', exitDate: '2026-11-04' };
const permit = {
  holder: '本人', number: 'H12345678', issuedOn: '2020-01-01', expiresOn: '2030-01-01', status: 'current',
  endorsements: {
    hongKong: { type: 'personalTravel', validFrom: '2026-01-01', validUntil: '2026-12-31', totalEntries: 2 },
    macao: { type: 'familyVisit', validFrom: '2026-01-01', validUntil: '2026-12-31', totalEntries: null },
  },
};
const permitStay = {
  permitId: 'permit-id', destination: 'hongKong', entryDate: '2026-11-01', exitDate: '2026-11-04',
  entryPort: 'luohu', exitPort: 'shenzhenBay',
};

test('permit endorsements support all six types and normalize legacy tourism values', () => {
  const types = ['personalTravel', 'groupTravel', 'familyVisit', 'business', 'stay', 'other'];
  for (const type of types) {
    const validated = validate('permits', { ...permit, endorsements: { hongKong: { ...permit.endorsements.hongKong, type }, macao: null } });
    assert.equal(validated.endorsements.hongKong.type, type);
  }
  const legacy = validate('permits', { ...permit, endorsements: { hongKong: { ...permit.endorsements.hongKong, type: 'tourism' }, macao: null } });
  assert.equal(legacy.endorsements.hongKong.type, 'personalTravel');
});

test('initialization can repeat without losing existing personal records', async t => {
  const { ctx, call, add } = await setup(t);
  await add('passports', passport);
  await plugin.onLoad(ctx);
  assert.equal((await call('GET', '/records')).body.passports.length, 1);
});

test('Hong Kong and Macao permit module follows instance setting and preserves data while disabled', async t => {
  const { ctx, call, add } = await setup(t);
  assert.equal((await call('GET', '/records')).body.hongKongMacaoEnabled, false);
  assert.equal((await call('POST', '/permits/save', permit)).status, 403);
  ctx.config.hong_kong_macau_enabled = true;
  const permitId = await add('permits', permit);
  ctx.config.hong_kong_macau_enabled = false;
  const hidden = await call('GET', '/records');
  assert.equal(hidden.body.hongKongMacaoEnabled, false);
  assert.deepEqual(hidden.body.permits, []);
  assert.equal((await call('DELETE', '/permits', undefined, 1, { id: permitId })).status, 403);
  ctx.config.hong_kong_macau_enabled = true;
  assert.equal((await call('GET', '/records')).body.permits.length, 1);
});

test('permit CRUD associates crossings, counts only in-validity reached entries, and guards linked deletion', async t => {
  const { call, add } = await setup(t, { hong_kong_macau_enabled: true });
  const permitId = await add('permits', permit);
  const first = await add('permitStays', { ...permitStay, permitId });
  await add('permitStays', { ...permitStay, permitId, entryDate: '2026-11-10', exitDate: null, entryPort: 'futian', exitPort: '' });
  await add('permitStays', { ...permitStay, permitId, entryDate: '2027-01-02', exitDate: null, entryPort: 'huanggang', exitPort: '' });
  const macaoId = await add('permitStays', { ...permitStay, permitId, destination: 'macao', entryDate: '2026-11-12', exitDate: '2026-11-13', entryPort: 'gongbei', exitPort: 'hengqin' });
  let response = await call('GET', '/records', undefined, 1, { today: '2026-11-20' });
  const current = response.body.permits.find(record => record.id === permitId);
  assert.equal(current.number, 'H12345678');
  assert.equal(current.endorsements.hongKong.usedEntries, 2);
  assert.equal(current.endorsements.hongKong.remainingEntries, 0);
  assert.equal(current.endorsements.macao.usedEntries, 1);
  assert.equal(current.endorsements.macao.remainingEntries, null);
  assert.equal(response.body.permitStays.find(record => record.id === first).phase, 'completed');
  assert.equal(response.body.permitStays.find(record => record.id === macaoId).destination, 'macao');
  assert.equal((await call('DELETE', '/permits', undefined, 1, { id: permitId })).status, 409);
  assert.equal((await call('DELETE', '/permit-stays', undefined, 1, { id: first })).status, 200);
  assert.equal((await call('DELETE', '/permit-stays', undefined, 1, { id: macaoId })).status, 200);
  await call('DELETE', '/permit-stays', undefined, 1, { id: response.body.permitStays.find(record => record.entryDate === '2026-11-10').id });
  await call('DELETE', '/permit-stays', undefined, 1, { id: response.body.permitStays.find(record => record.entryDate === '2027-01-02').id });
  assert.equal((await call('DELETE', '/permits', undefined, 1, { id: permitId })).status, 200);
});

test('permit validation rejects invalid endorsement dates, counts, ownership and ports', async t => {
  const { call, add } = await setup(t, { hong_kong_macau_enabled: true });
  const ownPermit = await add('permits', permit);
  const foreignPermit = await add('permits', permit, 2);
  for (const patch of [
    { ...permit, expiresOn: '2019-01-01' },
    { ...permit, endorsements: { hongKong: { ...permit.endorsements.hongKong, validUntil: '2025-12-31' }, macao: null } },
    { ...permit, endorsements: { hongKong: { ...permit.endorsements.hongKong, totalEntries: 0 }, macao: null } },
  ]) assert.equal((await call('POST', '/permits/save', patch)).status, 400);
  const record = { ...permitStay, permitId: ownPermit };
  assert.equal((await call('POST', '/permit-stays/save', { ...record, permitId: foreignPermit }, 1)).status, 404);
  assert.equal((await call('POST', '/permit-stays/save', { ...record, entryPort: 'macaoAirport' })).status, 400);
  assert.equal((await call('POST', '/permit-stays/save', { ...record, entryDate: '2026-02-30' })).status, 400);
  assert.equal((await call('POST', '/permit-stays/save', { ...record, exitDate: '', exitPort: 'luohu' })).status, 400);
  assert.equal((await call('GET', '/records', undefined, 2)).body.permits.length, 1);
});

test('new passport can travel with a visa in an archived passport; CRUD persists manual values', async t => {
  const { call, add, addLegacyStay } = await setup(t);
  const oldId = await add('passports', { ...passport, status: 'archived' });
  const newId = await add('passports', { ...passport, number: 'NEW123' });
  const visaId = await add('visas', { ...visa, passportId: oldId });
  const stayId = await addLegacyStay({ ...stay, passportId: newId, visaId, stayDaysOverride: 3, adjustmentReason: '以盖章记录为准' });
  let response = await call('GET', '/records', undefined, 1, { today: '2026-11-20' });
  assert.equal(response.body.visas[0].passportId, oldId);
  assert.equal(response.body.stays[0].passportId, newId);
  assert.equal(response.body.stays[0].calculatedDays, 4);
  assert.equal(response.body.stays[0].effectiveDays, 3);
  assert.equal(response.body.visas[0].effectiveRemaining, 1);
  assert.equal((await call('POST', '/visas/save', { ...visa, id: visaId, passportId: oldId, remainingEntriesOverride: 0 })).status, 200);
  response = await call('GET', '/records');
  assert.equal(response.body.visas[0].effectiveRemaining, 0);
  assert.equal((await call('DELETE', '/passports', undefined, 1, { id: oldId })).status, 409);
  assert.equal((await call('DELETE', '/passports', undefined, 1, { id: newId })).status, 409);
  assert.equal((await call('DELETE', '/visas', undefined, 1, { id: visaId })).status, 409);
  assert.equal((await call('DELETE', '/stays', undefined, 1, { id: stayId })).status, 200);
  assert.equal((await call('DELETE', '/visas', undefined, 1, { id: visaId })).status, 200);
  assert.equal((await call('DELETE', '/passports', undefined, 1, { id: oldId })).status, 200);
});

test('authentication and ownership gate every CRUD action and document reference', async t => {
  const { call, add } = await setup(t);
  const p1 = await add('passports', passport);
  const p2 = await add('passports', passport, 2);
  const v1 = await add('visas', { ...visa, passportId: p1 });
  const s1 = await add('stays', { ...crossing, passportId: p1, visaId: v1 });
  for (const route of plugin.routes) assert.equal((await call(route.method, route.path, {}, null)).status, 401);
  assert.deepEqual((await call('GET', '/records', undefined, 2)).body.visas, []);
  assert.deepEqual((await call('GET', '/records', undefined, 2)).body.stays, []);
  for (const [kind, recordId, input] of [['passports', p1, passport], ['visas', v1, { ...visa, passportId: p2 }], ['stays', s1, { ...crossing, passportId: p2 }]]) {
    assert.equal((await call('POST', `/${kind}/save`, { ...input, id: recordId }, 2)).status, 404);
    assert.equal((await call('DELETE', `/${kind}`, undefined, 2, { id: recordId })).status, 404);
  }
  assert.equal((await call('POST', '/visas/save', { ...visa, passportId: p1 }, 2)).status, 404);
  assert.equal((await call('POST', '/stays/save', { ...crossing, passportId: p1 }, 2)).status, 404);
  assert.equal((await call('POST', '/stays/save', { ...crossing, passportId: p2, visaId: v1 }, 2)).status, 404);
  // A forged owner in the body has no effect.
  await add('passports', { ...passport, user_id: 1 }, 2);
  assert.equal((await call('GET', '/records')).body.passports.length, 1);
});

test('rejects malformed dates, inverted ranges, missing fields, invalid numbers and SQL ids', async t => {
  const { call, add } = await setup(t);
  const p = await add('passports', passport);
  for (const patch of [{ expiresOn: '2026-02-30' }, { expiresOn: '2017-01-01' }, { number: '' }, { status: 'invalid' }, { holder: 123 }, { notes: 123 }, { notes: 'x'.repeat(5001) }]) {
    assert.equal((await call('POST', '/passports/save', { ...passport, ...patch })).status, 400);
  }
  for (const patch of [{ totalEntries: -1 }, { totalEntries: '2' }, { totalEntries: 1.2 }, { remainingEntriesOverride: -2 }, { maxStayDays: 1000001 }, { validUntil: '2025-01-01' }]) {
    assert.equal((await call('POST', '/visas/save', { ...visa, passportId: p, ...patch })).status, 400);
  }
  assert.equal((await call('POST', '/stays/save', { ...crossing, passportId: p, crossingDate: '2026-02-30' })).status, 400);
  assert.equal((await call('DELETE', '/passports', undefined, 1, { id: "' OR 1=1 --" })).status, 400);
  assert.equal((await call('GET', '/records', undefined, 1, { today: '2026-02-30' })).status, 400);
});

test('calendar days include both endpoints, survive DST, support missing exit and manual zero', () => {
  const result = summarize({ passports: [], visas: [{ id: 'v', totalEntries: 1, remainingEntriesOverride: null }, { id: 'unlimited', totalEntries: null, remainingEntriesOverride: null }], stays: [
    { id: 'a', visaId: 'v', entryDate: '2026-03-07', exitDate: '2026-03-09' },
    { id: 'b', visaId: 'v', entryDate: '2026-11-20', exitDate: null, stayDaysOverride: 0 },
    { id: 'c', visaId: 'v', entryDate: '2026-12-01', exitDate: null },
    { id: 'd', entryDate: '2026-11-19', exitDate: '2026-12-01' },
  ] }, '2026-11-20');
  assert.equal(result.stays[0].effectiveDays, 3);
  assert.equal(result.stays[1].calculatedDays, 1);
  assert.equal(result.stays[1].effectiveDays, 0);
  assert.equal(result.stays[1].phase, 'ongoing');
  assert.equal(result.stays[2].effectiveDays, 0);
  assert.equal(result.stays[2].phase, 'planned');
  assert.equal(result.stays[3].effectiveDays, 2);
  assert.equal(result.visas[0].usedEntries, 2);
  assert.equal(result.visas[0].calculatedRemaining, 0);
  assert.equal(result.visas[1].effectiveRemaining, null);
});

test('clearing overrides restores calculated results, including unlimited entries and visa-free stays', async t => {
  const { call, add, addLegacyStay } = await setup(t);
  const p = await add('passports', passport);
  const v = await add('visas', { ...visa, passportId: p, totalEntries: null, remainingEntriesOverride: 0 });
  assert.equal((await call('POST', '/visas/save', { ...visa, id: v, passportId: p, totalEntries: null, remainingEntriesOverride: null })).status, 200);
  const s = await addLegacyStay({ ...stay, passportId: p, stayDaysOverride: 0 });
  assert.equal((await call('POST', '/stays/save', { ...stay, id: s, passportId: p, stayDaysOverride: null })).status, 200);
  const response = await call('GET', '/records', undefined, 1, { today: '2026-11-20' });
  assert.equal(response.body.visas[0].effectiveRemaining, null);
  assert.equal(response.body.stays[0].effectiveDays, 4);
  assert.equal(response.body.stays[0].visaId, null);
});

test('user export and idempotent account erasure cover only that user', async t => {
  const { ctx, call, add, addLegacyStay } = await setup(t);
  const p1 = await add('passports', passport);
  await add('passports', passport, 2);
  const v = await add('visas', { ...visa, passportId: p1 });
  await addLegacyStay({ ...stay, passportId: p1, visaId: v });
  await add('applications', { passportId: p1, destination: 'Japan', type: 'Tourist', status: 'refused', submittedOn: '2026-01-01', applicationLocation: 'Online' });
  const exported = await plugin.exportUserData({ userId: 1 }, ctx);
  assert.equal(exported.passports.length, 1);
  assert.equal(exported.visas.length, 1);
  assert.equal(exported.stays.length, 1);
  assert.equal(exported.applications.length, 1);
  await plugin.deleteUserData({ userId: 1 }, ctx);
  await plugin.deleteUserData({ userId: 1 }, ctx);
  const response = await call('GET', '/records');
  assert.deepEqual(response.body.passports, []);
  assert.deepEqual(response.body.visas, []);
  assert.deepEqual(response.body.stays, []);
  assert.deepEqual(response.body.applications, []);
  assert.equal((await call('GET', '/records', undefined, 2)).body.passports.length, 1);
});

test('API validation errors follow the requested language and default to English', async t => {
  const { call, add } = await setup(t);
  const invalid = { ...passport, expiresOn: '2017-01-01' };
  assert.equal((await call('POST', '/passports/save', invalid)).body.error, 'Passport expiry must not precede its issue date');
  assert.equal((await call('POST', '/passports/save', invalid, 1, { lang: 'zh-CN' })).body.error, '护照到期日期不能早于签发日期');
  assert.equal((await call('POST', '/passports/save', invalid, 1, { lang: 'fr-FR' })).body.error, 'Passport expiry must not precede its issue date');
  assert.equal((await call('POST', '/passports/save', { ...passport, number: '' })).body.error, 'Passport number is required');
  assert.equal((await call('POST', '/passports/save', { ...passport, number: '' }, 1, { lang: 'zh-CN' })).body.error, '护照号码不能为空');
  assert.equal((await call('GET', '/records', undefined, null, { lang: 'zh-CN' })).body.error, '请先登录 TREK');
  const p = await add('passports', passport);
  await add('visas', { ...visa, passportId: p });
  assert.match((await call('DELETE', '/passports', undefined, 1, { id: p })).body.error, /still has linked records/);
  assert.match((await call('DELETE', '/passports', undefined, 1, { id: p, lang: 'zh-CN' })).body.error, /仍有关联记录/);
});

test('storage errors are localized without disclosing database details', async t => {
  const { ctx, call } = await setup(t);
  ctx.db.tx = async () => { throw new Error('sensitive database path'); };
  assert.equal((await call('GET', '/records')).body.error, 'Unable to save or load records. Please try again later.');
  assert.equal((await call('GET', '/records', undefined, 1, { lang: 'zh-CN' })).body.error, '保存或读取失败，请稍后重试');
});

const application = { destination: '日本', type: '旅游', status: 'submitted', submittedOn: '2026-01-01', applicationLocation: '上海签证中心', notes: '申请备注' };

test('application numbers are optional and can be added to legacy records', async t => {
  const { ctx, call, add } = await setup(t);
  const passportId = await add('passports', passport);
  const id = randomUUID();
  const legacy = { ...application, passportId };
  await ctx.db.exec('INSERT INTO applications (user_id, id, passport_id, data) VALUES (1, ?, ?, ?)',
    id, passportId, JSON.stringify(legacy));
  const read = async () => (await call('GET', '/records')).body.applications[0];
  assert.equal(Object.hasOwn(await read(), 'applicationNumber'), false);

  const applicationNumber = `0001-Jp-${'x'.repeat(72)}`;
  const save = value => call('POST', '/applications/save', { ...legacy, id, applicationNumber: value }, 1, { lang: 'zh-CN' });
  assert.equal((await save(`  ${applicationNumber}  `)).status, 200);
  assert.equal((await read()).applicationNumber, applicationNumber);

  const rejected = await save(`${applicationNumber}x`);
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error, '申请编号不能超过 80 个字符');
  assert.equal((await save(1234)).status, 400);
  assert.equal((await read()).applicationNumber, applicationNumber);

  assert.equal((await save('  ')).status, 200);
  assert.equal((await read()).applicationNumber, '');
});

test('multiple application attempts keep their outcomes and remain private', async t => {
  const { call, add } = await setup(t);
  const p1 = await add('passports', passport);
  const p2 = await add('passports', passport, 2);
  for (const status of ['submitted', 'reviewing', 'approved', 'refused', 'withdrawn']) await add('applications', { ...application, passportId: p1, status });
  const response = await call('GET', '/records');
  assert.equal(response.body.applications.length, 5);
  assert.equal(response.body.visas.length, 0, 'an outcome alone must not invent a usable visa');
  assert.deepEqual((await call('GET', '/records', undefined, 2)).body.applications, []);
  const first = response.body.applications[0];
  assert.equal((await call('POST', '/applications/save', { ...application, id: first.id, passportId: p2 }, 2)).status, 404);
  assert.equal((await call('DELETE', '/applications', undefined, 2, { id: first.id })).status, 404);
  assert.equal((await call('POST', '/applications/save', { ...application, passportId: p1 }, 2)).status, 404);
  assert.equal((await call('POST', '/applications/save', { ...application, passportId: p1, status: 'draft' })).status, 400);
  assert.equal((await call('POST', '/applications/save', { ...application, passportId: p1, decidedOn: '2025-12-31' })).status, 400);
  assert.equal((await call('DELETE', '/passports', undefined, 1, { id: p1 })).status, 409);
});

test('only approved applications can create a linked visa, once and for the same owner/passport/country', async t => {
  const { call, add } = await setup(t);
  const p1 = await add('passports', passport);
  const p2 = await add('passports', { ...passport, number: 'OTHER' });
  const foreignPassport = await add('passports', passport, 2);
  for (const status of ['submitted', 'reviewing', 'refused', 'withdrawn']) {
    const appId = await add('applications', { ...application, passportId: p1, status });
    assert.equal((await call('POST', '/visas/save', { ...visa, passportId: p1, applicationId: appId })).status, 404);
  }
  const appId = await add('applications', { ...application, passportId: p1, status: 'approved' });
  for (const input of [{ ...visa, passportId: p2 }, { ...visa, passportId: p1, destination: 'Canada' }]) {
    assert.equal((await call('POST', '/visas/save', { ...input, applicationId: appId })).status, 404);
  }
  assert.equal((await call('POST', '/visas/save', { ...visa, passportId: foreignPassport, applicationId: appId }, 2)).status, 404);
  const attempts = await Promise.all([1, 2].map(() => call('POST', '/visas/save', { ...visa, passportId: p1, applicationId: appId })));
  assert.deepEqual(attempts.map(result => result.status).sort(), [201, 404]);
  assert.equal((await call('GET', '/records')).body.visas.length, 1);
  for (const change of [{ status: 'refused' }, { passportId: p2 }, { destination: 'Canada' }]) {
    assert.equal((await call('POST', '/applications/save', { ...application, id: appId, passportId: p1, status: 'approved', ...change })).status, 409);
  }
  assert.equal((await call('DELETE', '/applications', undefined, 1, { id: appId })).status, 409);
  const visaId = attempts.find(result => result.status === 201).body.id;
  assert.equal((await call('POST', '/visas/save', { ...visa, id: visaId, passportId: p1, applicationId: null })).status, 200);
  assert.equal((await call('POST', '/applications/save', { ...application, id: appId, passportId: p1, status: 'refused' })).status, 200);
});

test('entry and departure locations accept different countries and legacy destinations still open', async t => {
  const { call, add, addLegacyStay } = await setup(t);
  const p = await add('passports', passport);
  const id = await addLegacyStay({ passportId: p, entryDate: '2026-11-01', exitDate: '2026-11-04', entryLocation: 'Paris, France', exitLocation: 'Brussels, Belgium' });
  const response = await call('GET', '/records');
  assert.equal(response.body.stays[0].entryLocation, 'Paris, France');
  assert.equal(response.body.stays[0].exitLocation, 'Brussels, Belgium');
  assert.equal((await call('POST', '/stays/save', { ...stay, id, passportId: p })).status, 200);
  assert.equal((await call('GET', '/records')).body.stays[0].entryLocation, '日本');
});

test('legacy adjustment reasons are retained in Notes and survive editing', async t => {
  const { ctx, call, add } = await setup(t);
  const p = await add('passports', passport);
  await ctx.db.exec('INSERT INTO visas (user_id, id, passport_id, data) VALUES (?, ?, ?, ?)', 1, 'legacy-visa', p, JSON.stringify({ ...visa, passportId: p, notes: 'Original note', adjustmentReason: 'Old adjustment', remainingEntriesOverride: null, maxStayDays: null }));
  const record = (await call('GET', '/records')).body.visas[0];
  assert.equal(record.notes, 'Original note\n\nOld adjustment');
  assert.equal('adjustmentReason' in record, false);
  assert.equal((await call('POST', '/visas/save', record)).status, 200);
  assert.equal((await call('GET', '/records')).body.visas[0].notes, 'Original note\n\nOld adjustment');
});

test('crossings save once for a single leg or twice for a dated return', async t => {
  const { call, add } = await setup(t);
  const passportId = await add('passports', passport);
  const visaId = await add('visas', { ...visa, passportId });
  const body = { ...crossing, passportId, visaId, departurePlace: 'PVG', arrivalPlace: 'HND' };
  const oneWay = await call('POST', '/stays/save', body);
  assert.equal(oneWay.status, 201);
  assert.equal(oneWay.body.returnId, undefined);
  const roundTrip = await call('POST', '/stays/save', {
    ...body, visaId: null, crossingDate: '2026-11-10', returnDate: '2026-11-10',
    returnDeparturePlace: 'NRT', returnArrivalPlace: 'SHA',
  });
  assert.equal(roundTrip.status, 201);
  const { stays, visas } = (await call('GET', '/records', undefined, 1, { today: '2026-11-08' })).body;
  assert.equal(stays.length, 3);
  const first = stays.find(item => item.id === oneWay.body.id);
  assert.equal(first.phase, 'crossed');
  assert.equal(first.effectiveDays, undefined);
  assert.equal(visas[0].usedEntries, 1);
  const outbound = stays.find(item => item.id === roundTrip.body.id);
  assert.equal(outbound.returnCrossing, undefined);
  const returnLeg = stays.find(item => item.id === roundTrip.body.returnId);
  assert.deepEqual(returnLeg, {
    id: roundTrip.body.returnId, departureCountry: 'JP', arrivalCountry: 'CN',
    crossingDate: '2026-11-10', departurePlace: 'NRT', arrivalPlace: 'SHA',
    passportId, visaId: null, notes: '', phase: 'planned',
  });
  assert.equal((await call('POST', '/stays/save', { ...body, id: oneWay.body.id, returnDate: '2026-11-12' })).status, 400);
  assert.equal((await call('POST', '/stays/save', { ...body, id: oneWay.body.id, arrivalPlace: 'NRT' })).status, 200);
  const updated = (await call('GET', '/records')).body.stays;
  assert.equal(updated.length, 3);
  assert.equal(updated.find(item => item.id === oneWay.body.id).arrivalPlace, 'NRT');
});

test('crossings distinguish an unlinked visa, visa-free travel, and a visa on arrival', async t => {
  const { call, add, addLegacyStay } = await setup(t);
  const passportId = await add('passports', passport);
  const visaId = await add('visas', { ...visa, passportId });
  const body = { ...crossing, passportId };
  const legacyId = await addLegacyStay({ ...stay, passportId });
  const freeId = await add('stays', { ...body, visaMode: 'visaFree' });
  const roundTrip = await call('POST', '/stays/save', { ...body, visaMode: 'visaOnArrival', returnDate: '2026-11-02' });
  assert.equal(roundTrip.status, 201);
  const read = async () => (await call('GET', '/records', undefined, 1, { today: '2026-11-10' })).body;
  const initial = await read();
  const byId = (records, id) => records.stays.find(record => record.id === id);
  assert.equal(byId(initial, legacyId).visaMode, undefined);
  assert.equal(byId(initial, freeId).visaMode, 'visaFree');
  assert.equal(byId(initial, freeId).visaId, null);
  assert.equal(byId(initial, roundTrip.body.id).visaMode, 'visaOnArrival');
  assert.equal(byId(initial, roundTrip.body.id).visaId, null);
  assert.equal(byId(initial, roundTrip.body.returnId).visaMode, undefined);
  assert.equal(byId(initial, roundTrip.body.returnId).visaId, null);
  assert.equal(initial.visas[0].usedEntries, 0);

  assert.equal((await call('POST', '/stays/save', { ...body, id: freeId, visaId, visaMode: 'visaFree' })).status, 400);
  assert.equal((await call('POST', '/stays/save', { ...body, id: freeId, visaMode: 'invalid' })).status, 400);
  assert.equal(byId(await read(), freeId).visaMode, 'visaFree');
  assert.equal((await call('POST', '/stays/save', { ...body, id: freeId, visaId })).status, 200);
  const linked = await read();
  assert.equal(byId(linked, freeId).visaId, visaId);
  assert.equal(byId(linked, freeId).visaMode, undefined);
  assert.equal(linked.visas[0].usedEntries, 1);

  assert.equal((await call('POST', '/stays/save', { ...body, id: freeId })).status, 200);
  assert.equal((await call('POST', '/stays/save', { ...stay, id: legacyId, passportId, visaMode: 'visaOnArrival' })).status, 200);
  const updated = await read();
  assert.equal(byId(updated, freeId).visaId, null);
  assert.equal(byId(updated, freeId).visaMode, undefined);
  assert.equal(byId(updated, legacyId).visaMode, 'visaOnArrival');
  assert.equal(updated.visas[0].usedEntries, 0);
});

test('crossing validation and failed return insertion leave no partial records', async t => {
  const { ctx, call, add } = await setup(t);
  const passportId = await add('passports', passport);
  const body = { ...crossing, passportId, returnDate: '2026-11-02' };
  for (const patch of [
    { departureCountry: '' }, { arrivalCountry: '' }, { arrivalCountry: 'cn' },
    { arrivalCountry: 'ZZ' }, { crossingDate: '' }, { crossingDate: '2026-02-30' },
    { returnDate: '2026-10-31' }, { returnDate: '2026-11-31' },
  ]) {
    assert.equal((await call('POST', '/stays/save', { ...body, ...patch })).status, 400);
  }
  assert.equal((await call('POST', '/stays/save', { ...stay, passportId })).status, 400);
  assert.equal((await call('POST', '/stays/save', { ...body, visaId: 'missing' })).status, 404);
  assert.deepEqual((await call('GET', '/records')).body.stays, []);

  await ctx.db.exec(`CREATE TRIGGER fail_return BEFORE INSERT ON stays
    WHEN json_extract(NEW.data, '$.arrivalCountry') = 'CN'
    BEGIN SELECT RAISE(ABORT, 'Simulated database failure'); END`);
  assert.equal((await call('POST', '/stays/save', body)).status, 500);
  assert.deepEqual((await call('GET', '/records')).body.stays, []);
  await ctx.db.exec('DROP TRIGGER fail_return');
  assert.equal((await call('POST', '/stays/save', body)).status, 201);
  assert.equal((await call('GET', '/records')).body.stays.length, 2);
});

async function tripSetup(t) {
  const fixture = await setup(t, { hong_kong_macau_enabled: true });
  const { ctx, call, add } = fixture;
  const roster = [{ id: 2, username: 'reader' }, { id: 3, username: 'manager' }];
  ctx.trips = {
    async getById(id) {
      if (id === 99) throw new Error('RESOURCE_FORBIDDEN');
      return { id, user_id: 1, owner_username: 'owner', title: 'Tokyo', start_date: '2027-02-04', end_date: '2027-02-20' };
    },
    async members() { return roster; },
  };
  const passportId = await add('passports', { ...passport, notes: 'personal note' });
  const other = await add('passports', { ...passport, number: 'PRIVATE' });
  const visaId = await add('visas', { ...visa, passportId, number: 'V0987654' });
  const permitId = await add('permits', permit);
  const selected = { passports: [passportId], visas: [visaId], permits: [permitId] };
  const crossingData = { ...crossing, passportId, visaId, returnDate: '2026-11-10' };
  const request = (actor, method, url, body, query) => call(method, url, body, actor, { tripId: '10', ownerId: '1', ...query });
  const view = (actor, query) => request(actor, 'GET', '/records', undefined, query);
  const select = (documents = selected) => request(1, 'POST', '/trip/documents', documents);
  const grant = (memberId, role) => request(1, 'POST', '/trip/share', { changes: [{ memberId, role }] });
  assert.equal((await select()).status, 200);
  return { ...fixture, roster, selected, crossingData, permitId, other, view, request, select, grant };
}

test('trip access is private, validated against the live membership and limited to explicitly selected documents', async t => {
  const { ctx, call, request, view, select, grant, roster, selected, other, crossingData } = await tripSetup(t);
  assert.equal((await view(2)).status, 403);
  assert.equal((await view(1, { tripId: '99' })).status, 403);
  assert.equal((await view(2, { tripId: '1.5' })).status, 400);
  assert.equal((await call('GET', '/records', undefined, 2, { ownerId: 1 })).status, 400);
  assert.equal((await grant(1, 'manage')).status, 403);
  assert.equal((await grant(4, 'read')).status, 403);
  assert.equal((await grant(2, 'owner')).status, 400);
  assert.equal((await select({ ...selected, passports: ['unknown'] })).status, 404);
  assert.equal((await request(1, 'POST', '/trip/share', { changes: [{ memberId: 2, role: 'read' }, { memberId: 9, role: 'manage' }] })).status, 403);
  assert.equal((await view(2)).status, 403);
  assert.equal((await grant(2, 'read')).status, 200);
  const own = await view(2, { ownerId: '2' });
  assert.deepEqual(own.body.trip.owners.map(person => person.id), [2, 1]);
  const res = await view(2);
  assert.equal(res.body.trip.role, 'read');
  assert.deepEqual(res.body.trip.recipients, []);
  assert.deepEqual(res.body.applications, []);
  assert.equal(res.body.passports.length, 1);
  assert.equal(res.body.passports[0].number, '•••• 5678');
  for (const value of [passport.number, 'V0987654', permit.number, other, 'personal note']) {
    assert.equal(JSON.stringify(res.body).includes(value), false);
  }
  assert.equal((await request(2, 'POST', '/stays/save', crossingData)).status, 403);
  assert.equal((await request(2, 'DELETE', '/stays', undefined, { id: 'any' })).status, 403);
  assert.equal((await view(2, { tripId: '11' })).status, 403);
  assert.equal((await view(4)).status, 403);
  assert.equal((await view(1, { tripId: '11' })).body.passports.length, 0);
  assert.equal((await call('GET', '/records', undefined, 2)).body.passports.length, 0);
  assert.equal((await grant(2, 'manage')).status, 200);
  assert.equal((await view(2)).body.passports[0].number, passport.number);
  const departed = roster.shift();
  assert.equal((await view(2)).status, 403);
  assert.equal((await request(2, 'POST', '/stays/save', crossingData)).status, 403);
  assert.equal((await view(1)).body.trip.recipients.length, 1);
  roster.push(departed);
  assert.equal((await view(2)).status, 403);
  ctx.trips.members = async () => { throw new Error('connection lost'); };
  assert.equal((await view(1)).status, 503);
});

test('management can write paired crossings only within one grant, without changing original records or sharing', async t => {
  const { add, call, request, view, select, selected, grant, crossingData, other } = await tripSetup(t);
  const privateId = await add('stays', { ...crossing, passportId: other, tripId: 10 });
  await grant(3, 'manage');
  for (const [path, body] of [['/passports/save', passport], ['/trip/documents', selected], ['/trip/share', { changes: [{ memberId: 2, role: 'manage' }] }]]) {
    assert.equal((await request(3, 'POST', path, body)).status, 403);
  }
  assert.equal((await request(3, 'DELETE', '/passports', undefined, { id: other })).status, 403);
  assert.equal((await request(3, 'POST', '/stays/save', { ...crossingData, passportId: other })).status, 403);
  const created = await request(3, 'POST', '/stays/save', crossingData);
  assert.equal(created.status, 201);
  const { id, returnId } = created.body;
  assert.equal((await view(1)).body.stays.length, 2);
  assert.equal((await view(3)).body.stays.length, 2);
  assert.equal((await call('GET', '/records')).body.stays.length, 3);
  assert.equal((await call('GET', '/records', undefined, 3)).body.stays.length, 0);
  const edit = { ...crossingData, returnDate: '', id, notes: 'edit' };
  assert.equal((await request(3, 'POST', '/stays/save', { ...edit, id: privateId })).status, 403);
  assert.equal((await request(3, 'DELETE', '/stays', undefined, { id: privateId })).status, 403);
  assert.equal((await request(3, 'POST', '/stays/save', edit)).status, 200);
  assert.equal((await request(3, 'POST', '/stays/save', { ...edit, passportId: other })).status, 403);
  assert.equal((await call('POST', '/stays/save', { ...edit, notes: 'owner edit', tripId: 11 })).status, 200);
  assert.equal((await view(3)).body.stays.find(s => s.id === id).notes, 'owner edit');
  assert.equal((await select({ ...selected, visas: [] })).status, 200);
  assert.deepEqual((await view(3)).body.stays.map(s => s.id), [returnId]);
  assert.equal((await request(3, 'DELETE', '/stays', undefined, { id })).status, 403);
  assert.equal((await call('GET', '/records')).body.stays.length, 3);
  assert.equal((await request(3, 'DELETE', '/stays', undefined, { id: returnId })).status, 200);
  await select();
  await grant(3, 'read');
  assert.equal((await request(3, 'POST', '/stays/save', edit)).status, 403);
  await grant(3, null);
  assert.equal((await view(3)).status, 403);
  assert.equal((await view(1)).body.stays.length, 1);
});

test('permit crossings, instance switch, export and erasure respect trip ownership', async t => {
  const { ctx, grant, view, request, permitId, selected, select } = await tripSetup(t);
  await grant(3, 'manage');
  await grant(2, 'read');
  const input = { ...permitStay, permitId };
  const created = await request(3, 'POST', '/permit-stays/save', input);
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.equal((await request(3, 'POST', '/permit-stays/save', { ...input, id, notes: 'updated' })).status, 200);
  assert.equal((await view(2)).body.permitStays[0].notes, 'updated');
  ctx.config.hong_kong_macau_enabled = false;
  assert.deepEqual((await view(3)).body.permitStays, []);
  assert.deepEqual((await view(3)).body.permits, []);
  assert.equal((await request(3, 'DELETE', '/permit-stays', undefined, { id })).status, 403);
  await select({ ...selected, permits: [] });
  ctx.config.hong_kong_macau_enabled = true;
  assert.equal((await view(3)).body.permits.length, 1);
  assert.equal((await request(3, 'DELETE', '/permit-stays', undefined, { id })).status, 200);
  assert.equal((await plugin.exportUserData({ userId: 3 }, ctx)).passports.length, 0);
  assert.equal((await plugin.exportUserData({ userId: 1 }, ctx)).tripDocuments.length, 3);
  await plugin.deleteUserData({ userId: 3 }, ctx);
  assert.equal((await view(3)).status, 403);
  assert.equal((await view(2)).status, 200);
  await plugin.deleteUserData({ userId: 1 }, ctx);
  assert.equal((await view(2)).status, 403);
  assert.deepEqual((await plugin.exportUserData({ userId: 1 }, ctx)).tripDocuments, []);
});

test('revocation between the membership check and write prevents both legs from being inserted', async t => {
  const { ctx, grant, view, request, crossingData } = await tripSetup(t);
  await grant(3, 'manage');
  const exec = ctx.db.exec;
  ctx.db.exec = async (sql, ...args) => {
    if (sql.startsWith('INSERT INTO stays')) await grant(3, null);
    return exec(sql, ...args);
  };
  assert.equal((await request(3, 'POST', '/stays/save', crossingData)).status, 403);
  assert.deepEqual((await view(1)).body.stays, []);
});

test('the trip creator can receive a member’s grant, and deleting the original clears its selections', async t => {
  const { ctx, request, add, call, view } = await tripSetup(t);
  const doc = await add('passports', { ...passport, number: 'AB12' }, 2);
  const asMember = { ownerId: '2' };
  await request(2, 'POST', '/trip/documents', { passports: [doc], visas: [], permits: [] }, asMember);
  await request(2, 'POST', '/trip/share', { changes: [{ memberId: 1, role: 'read' }] }, asMember);
  const shared = await view(1, asMember);
  assert.equal(shared.body.passports[0].number, '••••');
  assert.equal((await call('DELETE', '/passports', undefined, 2, { id: doc })).status, 200);
  assert.deepEqual((await plugin.exportUserData({ userId: 2 }, ctx)).tripDocuments, []);
  assert.deepEqual((await view(1, asMember)).body.passports, []);
});

test('the personal trip picker returns only the fields needed from the acting user’s trips', async t => {
  const { call, ctx } = await tripSetup(t);
  ctx.trips.listMine = async () => [
    { id: 10, title: 'Tokyo', start_date: '2027-02-04', end_date: '2027-02-20', description: 'private' },
    { id: 11, title: 'Undated' },
  ];
  assert.deepEqual((await call('GET', '/trips')).body.trips, [
    { id: 10, title: 'Tokyo', start: '2027-02-04', end: '2027-02-20' }, { id: 11, title: 'Undated' },
  ]);
  assert.equal((await call('GET', '/trips', undefined, null)).status, 401);
  assert.equal((await call('GET', '/trips', undefined, 1, { ownerId: 2 })).status, 403);
  ctx.trips.listMine = async () => [];
  assert.deepEqual((await call('GET', '/trips')).body.trips, []);
  ctx.trips.listMine = async () => { throw new Error('offline'); };
  assert.equal((await call('GET', '/trips')).status, 503);
});

test('linking a round trip adds only missing documents after confirming the current sharing scope', async t => {
  const { call, select, grant, view, crossingData, other, permitId } = await tripSetup(t);
  await select({ passports: [other], visas: [], permits: [permitId] });
  await grant(2, 'read');
  const body = { ...crossingData, linkTripId: '10', notes: 'shared note' };
  const { confirmLink } = (await call('POST', '/stays/save', body)).body;
  assert.deepEqual(confirmLink.missing, [['passports', body.passportId], ['visas', body.visaId]]);
  assert.deepEqual(confirmLink.grants, [[2, 'read']]);
  assert.equal((await call('GET', '/records')).body.stays.length, 0);
  assert.deepEqual((await view(1)).body.passports.map(p => p.id), [other]);
  await grant(3, 'manage');
  const changed = await call('POST', '/stays/save', { ...body, confirmLink });
  assert.deepEqual(changed.body.confirmLink.grants, [[2, 'read'], [3, 'manage']]);
  assert.equal((await view(2)).body.stays.length, 0);
  const saved = await call('POST', '/stays/save', { ...body, confirmLink: changed.body.confirmLink });
  assert.equal(saved.status, 201);
  assert.ok(saved.body.returnId);
  const shared = (await view(2)).body;
  assert.equal(shared.passports.length, 2);
  assert.equal(shared.permits[0].id, permitId);
  assert.equal(shared.visas[0].id, body.visaId);
  assert.deepEqual(shared.stays.map(row => row.tripId), [10, 10]);
  assert.equal((await view(3)).body.stays.length, 2);
  assert.equal((await call('GET', '/records')).body.stays.length, 2);
  const existing = { ...body, id: saved.body.id, returnDate: '', linkTripId: 11 };
  assert.equal((await call('POST', '/stays/save', existing)).status, 409);
  assert.deepEqual((await view(1, { tripId: '11' })).body.stays, []);
});

test('linking existing ordinary and legacy crossings preserves their IDs and existing document selections', async t => {
  const { call, add, addLegacyStay, view, selected, other, grant } = await tripSetup(t);
  const passportId = selected.passports[0];
  const input = { ...crossing, passportId, visaMode: 'visaFree' };
  const id = await add('stays', input);
  const saved = await call('POST', '/stays/save', { ...input, id, linkTripId: 10 });
  assert.deepEqual(saved.body, { id });
  const legacy = { ...stay, passportId: other };
  const legacyId = await addLegacyStay(legacy);
  const edit = { ...legacy, id: legacyId, linkTripId: 10 };
  const { confirmLink } = (await call('POST', '/stays/save', edit)).body;
  assert.deepEqual(confirmLink.missing, [['passports', other]]);
  assert.equal((await call('POST', '/stays/save', { ...edit, confirmLink })).body.id, legacyId);
  assert.equal((await view(1)).body.stays.length, 2);
  await grant(2, 'read');
  const shared = await call('POST', '/stays/save', { ...input, linkTripId: 10 });
  assert.deepEqual(shared.body.confirmLink.missing, []);
  assert.deepEqual(shared.body.confirmLink.grants, [[2, 'read']]);
  await grant(2, null);
  const changed = await call('POST', '/stays/save', { ...input, linkTripId: 10, confirmLink: shared.body.confirmLink });
  assert.deepEqual(changed.body.confirmLink.grants, []);
  assert.equal((await view(1)).body.stays.length, 2);
});

test('a member can link their own permit crossing without copying the owner’s documents or changing endorsement use', async t => {
  const { add, call, view } = await tripSetup(t);
  const permitId = await add('permits', permit, 2);
  const input = { ...permitStay, permitId };
  const id = await add('permitStays', input, 2);
  const before = (await call('GET', '/records', undefined, 2)).body;
  const body = { ...input, id, linkTripId: 10 };
  const { confirmLink } = (await call('POST', '/permit-stays/save', body, 2)).body;
  assert.deepEqual(confirmLink.missing, [['permits', permitId]]);
  assert.deepEqual((await call('POST', '/permit-stays/save', { ...body, confirmLink }, 2)).body, { id });
  const linked = (await view(2, { ownerId: '2' })).body;
  assert.equal(linked.permitStays[0].tripId, 10);
  assert.equal(linked.permitStays[0].endorsementId, before.permitStays[0].endorsementId);
  assert.equal(linked.passports.length, 0);
  assert.deepEqual((await view(1)).body.permitStays, []);
  assert.equal((await call('POST', '/permit-stays/save', { ...body, linkTripId: 11 }, 2)).status, 409);
});

test('a link cannot bypass membership, document ownership or an existing trip context', async t => {
  const { call, request, crossingData, grant, roster, add, view } = await tripSetup(t);
  const input = { ...crossingData, linkTripId: 10 };
  assert.equal((await call('POST', '/stays/save', { ...input, linkTripId: 'bad' })).status, 400);
  assert.equal((await call('POST', '/stays/save', { ...input, linkTripId: 99 })).status, 403);
  assert.equal((await call('POST', '/stays/save', input, 2)).status, 404);
  await grant(3, 'manage');
  assert.equal((await request(3, 'POST', '/stays/save', input)).status, 403);
  const doc = await add('passports', passport, 2);
  const body = { ...crossing, passportId: doc, linkTripId: '10' };
  const { confirmLink } = (await call('POST', '/stays/save', body, 2)).body;
  roster.shift();
  assert.equal((await call('POST', '/stays/save', { ...body, confirmLink }, 2)).status, 403);
  assert.deepEqual((await call('GET', '/records', undefined, 2)).body.stays, []);
  assert.deepEqual((await view(1)).body.stays, []);
});

test('a failed selection rolls back both legs, and a stale grant cannot select any documents', async t => {
  const { ctx, call, crossingData, view } = await tripSetup(t);
  const body = { ...crossingData, linkTripId: 11 };
  const { confirmLink } = (await call('POST', '/stays/save', body)).body;
  await ctx.db.exec(`CREATE TRIGGER fail_selection BEFORE INSERT ON trip_documents
    WHEN NEW.kind = 'visas' BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
  assert.equal((await call('POST', '/stays/save', { ...body, confirmLink })).status, 500);
  await ctx.db.exec('DROP TRIGGER fail_selection');
  const tx = ctx.db.tx;
  ctx.db.tx = async ops => {
    if (ops[0].sql.startsWith('INSERT INTO stays')) {
      await ctx.db.exec("INSERT INTO trip_shares VALUES (11, 1, 3, 'manage')");
    }
    return tx(ops);
  };
  assert.equal((await call('POST', '/stays/save', { ...body, confirmLink })).status, 403);
  assert.deepEqual((await call('GET', '/records')).body.stays, []);
  assert.deepEqual((await view(1, { tripId: '11' })).body.passports, []);
});

test('moving or unlinking one leg preserves the other leg, both trips’ documents and grants', async t => {
  const { call, request, grant, view, selected, crossingData } = await tripSetup(t);
  await grant(2, 'read');
  await grant(3, 'manage');
  const { id, returnId } = (await request(1, 'POST', '/stays/save', crossingData)).body;
  const target = { tripId: '11' };
  await request(1, 'POST', '/trip/share', { changes: [{ memberId: 3, role: 'read' }] }, target);
  const edit = { ...crossingData, returnDate: '', id, previousTripId: 10, linkTripId: '11', notes: 'moved' };
  const save = changes => call('POST', '/stays/save', { ...edit, ...changes });
  for (const actor of [1, 3]) {
    for (const linkTripId of ['', '11']) {
      assert.equal((await request(actor, 'POST', '/stays/save', { ...edit, linkTripId })).status, 403);
    }
  }
  assert.equal((await save({ linkTripId: 99 })).status, 403);
  const { confirmLink } = (await save()).body;
  assert.deepEqual(confirmLink.grants, [[3, 'read']]);
  assert.deepEqual(confirmLink.missing, [['passports', edit.passportId], ['visas', edit.visaId]]);
  assert.equal((await view(2)).body.stays.length, 2);
  assert.deepEqual((await view(3, target)).body.stays, []);
  assert.deepEqual((await save({ confirmLink })).body, { id });
  const source = (await view(2)).body;
  assert.deepEqual(source.stays.map(r => r.id), [returnId]);
  assert.deepEqual(source.visas.map(v => v.id), selected.visas);
  assert.deepEqual(source.passports.map(p => p.id), selected.passports);
  assert.equal((await view(3)).body.trip.role, 'manage');
  assert.deepEqual((await view(3, target)).body.stays.map(r => [r.id, r.notes]), [[id, 'moved']]);
  assert.equal((await save({ linkTripId: '' })).status, 409);
  assert.deepEqual((await save({ previousTripId: 11, linkTripId: '' })).body, { id });
  const detached = (await view(3, target)).body;
  assert.deepEqual(detached.stays, []);
  assert.deepEqual(detached.visas.map(v => v.id), selected.visas);
  assert.equal(detached.trip.role, 'read');
  const personal = (await call('GET', '/records')).body.stays;
  assert.equal(personal.length, 2);
  assert.equal(personal.find(r => r.id === id).tripId, undefined);
  assert.equal(personal.find(r => r.id === returnId).tripId, 10);
});

test('permit links survive an unloaded picker and can be changed or cleared after leaving a trip', async t => {
  const { call, request, grant, view, permitId, ctx } = await tripSetup(t);
  const input = { ...permitStay, permitId };
  const { id } = (await request(1, 'POST', '/permit-stays/save', input)).body;
  const save = changes => call('POST', '/permit-stays/save', { ...input, id, previousTripId: 10, ...changes });
  await grant(3, 'manage');
  const read = async () => (await call('GET', '/records')).body.permitStays[0];
  const initial = await read();
  assert.deepEqual((await save({})).body, { id });
  assert.deepEqual((await save({ linkTripId: '10' })).body, { id });
  assert.equal((await read()).tripId, 10);
  const target = { tripId: '11' };
  await request(1, 'POST', '/trip/documents', { permits: [permitId], passports: [], visas: [] }, target);
  assert.deepEqual((await save({ linkTripId: '11' })).body, { id });
  assert.equal((await view(3)).body.permits[0].id, permitId);
  assert.deepEqual((await view(3)).body.permitStays, []);
  assert.equal((await view(1, target)).body.permitStays[0].endorsementId, initial.endorsementId);
  ctx.trips.getById = async () => { throw new Error('RESOURCE_FORBIDDEN'); };
  assert.deepEqual((await save({ previousTripId: 11, linkTripId: '' })).body, { id });
  const personal = await read();
  assert.equal(personal.tripId, undefined);
  assert.equal(personal.endorsementId, initial.endorsementId);
});

test('a failed move keeps the old link and a stale confirmation cannot undo an unlink', async t => {
  const { ctx, call, request, view, crossingData } = await tripSetup(t);
  const input = { ...crossingData, returnDate: '' };
  const { id } = (await request(1, 'POST', '/stays/save', input)).body;
  const save = changes => call('POST', '/stays/save', { ...input, id, previousTripId: 10, linkTripId: 11, ...changes });
  const { confirmLink } = (await save()).body;
  await ctx.db.exec("CREATE TRIGGER fail_move BEFORE INSERT ON trip_documents BEGIN SELECT RAISE(ABORT, 'failed'); END");
  assert.equal((await save({ confirmLink })).status, 500);
  await ctx.db.exec('DROP TRIGGER fail_move');
  assert.equal((await view(1)).body.stays[0].id, id);
  assert.deepEqual((await save({ linkTripId: '' })).body, { id });
  assert.equal((await save({ confirmLink })).status, 409);
  assert.equal((await call('GET', '/records')).body.stays[0].tripId, undefined);
  assert.deepEqual((await view(1, { tripId: '11' })).body.passports, []);
});
