'use strict';

const { InputError, id } = require('./domain');

const schema = `
CREATE TABLE IF NOT EXISTS trip_documents (
  trip_id INTEGER NOT NULL, user_id INTEGER NOT NULL, kind TEXT NOT NULL, document_id TEXT NOT NULL,
  PRIMARY KEY (trip_id, user_id, kind, document_id)
);
CREATE TABLE IF NOT EXISTS trip_shares (
  trip_id INTEGER NOT NULL, user_id INTEGER NOT NULL, member_id INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('read', 'manage')),
  PRIMARY KEY (trip_id, user_id, member_id), CHECK (user_id != member_id)
);
CREATE INDEX IF NOT EXISTS trip_shares_member ON trip_shares(trip_id, member_id);
`;

function denied() { throw new InputError('errors.tripDenied', {}, 403); }
function positive(value) {
  if (!['number', 'string'].includes(typeof value) || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new InputError('errors.invalidRecord');
  }
  return Number(value);
}

// TREK checks both calls against the authenticated session. The trip creator
// lives on the trip itself and may not be in the separate member roster.
async function scope(req, ctx) {
  const tripId = positive(req.query?.tripId);
  const actor = req.user.id;
  const owner = req.query?.ownerId === undefined ? actor : positive(req.query.ownerId);
  let trip, roster;
  try {
    [trip, roster] = await Promise.all([ctx.trips.getById(tripId), ctx.trips.members(tripId)]);
  } catch (error) {
    if (/RESOURCE_FORBIDDEN|no access to trip/i.test(error.message)) denied();
    throw new InputError('errors.tripUnavailable', {}, 503);
  }
  if (trip?.id !== tripId || !Array.isArray(roster)) denied();
  const members = new Map();
  for (const user of roster) {
    members.set(user.id, user.display_name && user.username && user.display_name !== user.username
      ? `${user.display_name} (@${user.username})` : user.username || user.display_name || `#${user.id}`);
  }
  if (trip.user_id && !members.has(trip.user_id)) {
    let name = trip.user_id === actor ? req.user.username : trip.owner_username;
    if (!name && req.method === 'GET' && ctx.trips.listMine) name = (await ctx.trips.listMine()).find(item => item.id === tripId)?.owner_username;
    members.set(trip.user_id, name || `#${trip.user_id}`);
  }
  if (!members.has(actor) || !members.has(owner)) denied();
  if (owner !== actor) {
    const [grant] = await ctx.db.query('SELECT role FROM trip_shares WHERE trip_id = ? AND user_id = ? AND member_id = ?', tripId, owner, actor);
    if (!grant || (req.method !== 'GET' && grant.role !== 'manage')) denied();
  }
  return {
    tripId, owner, actor, members,
    title: trip.title, start: trip.start_date, end: trip.end_date,
  };
}

const documents = { passports: 'passports', visas: 'visas', permits: 'permits' };

async function listMine(ctx) {
  try {
    const trips = await ctx.trips.listMine();
    return trips.map(({ id, title, start_date, end_date }) => ({
      id, title, start: start_date, end: end_date,
    }));
  } catch {
    throw new InputError('errors.tripUnavailable', {}, 503);
  }
}

// A personal crossing may be linked only by its owner. Recompute the selection
// and audience on confirmation, including when another member has left.
async function prepareLink(req, ctx, record, conditions, args) {
  const { tripId, actor, members, title } = await scope({
    user: req.user, method: 'POST', query: { tripId: req.body.linkTripId },
  }, ctx);
  const needed = record.permitId ? [['permits', record.permitId]] : [['passports', record.passportId]];
  if (record.visaId) needed.push(['visas', record.visaId]);
  const audienceSql = `SELECT json_group_array(json_array(member_id, role)) FROM (
    SELECT member_id, role FROM trip_shares WHERE trip_id = ? AND user_id = ?
    AND member_id IN (SELECT value FROM json_each(?)) ORDER BY member_id)`;
  const audienceArgs = [tripId, actor, JSON.stringify([...members.keys()])];
  const { results } = await ctx.db.tx([
    ...needed.map(([kind, documentId]) => ({
      sql: `SELECT id, EXISTS (SELECT 1 FROM trip_documents WHERE trip_id = ? AND user_id = ?
        AND kind = ? AND document_id = ?) AS selected FROM ${documents[kind]} WHERE user_id = ? AND id = ?`,
      args: [tripId, actor, kind, documentId, actor, documentId],
    })),
    { sql: `SELECT (${audienceSql}) AS audience`, args: audienceArgs },
  ]);
  const missing = needed.filter((_, index) => {
    const [doc] = results[index].rows;
    if (!doc) throw new InputError('errors.missingReference', {}, 404);
    return !doc.selected;
  });
  const { audience } = results.at(-1).rows[0];
  const grants = JSON.parse(audience);
  const preview = { tripId, title, missing, grants };
  if ((missing.length || grants.length || req.body.confirmLink) && JSON.stringify(req.body.confirmLink) !== JSON.stringify(preview)) {
    return { confirmLink: preview };
  }

  // A change between the preview read and the write must not widen sharing
  // or silently reselect a document the owner just removed.
  conditions.push(`(${audienceSql}) = ?`);
  args.push(...audienceArgs, audience);
  for (const doc of needed) {
    if (missing.includes(doc)) continue;
    conditions.push('EXISTS (SELECT 1 FROM trip_documents WHERE trip_id = ? AND user_id = ? AND kind = ? AND document_id = ?)');
    args.push(tripId, actor, ...doc);
  }
  return { tripId, missing };
}

async function saveCrossing(ctx, userId, link, sql, args) {
  if (!link?.missing.length) return ctx.db.exec(sql, ...args);
  // Both legs and the missing selections commit together. A guarded write
  // affecting zero rows must leave the trip's document selection untouched.
  const { results } = await ctx.db.tx([{ sql, args }, {
    sql: `INSERT INTO trip_documents (trip_id, user_id, kind, document_id)
      SELECT ?, ?, json_extract(value, '$[0]'), json_extract(value, '$[1]')
      FROM json_each(?) WHERE changes() > 0 ON CONFLICT DO NOTHING`,
    args: [link.tripId, userId, JSON.stringify(link.missing)],
  }]);
  return results[0];
}

async function selectDocuments(body, ctx, { tripId, actor, owner }) {
  if (owner !== actor) denied();
  const ops = [];
  for (const [kind, table] of Object.entries(documents)) {
    if (kind === 'permits' && ctx.config?.hong_kong_macau_enabled !== true) {
      if (body?.permits?.length) denied();
      continue;
    }
    if (!Array.isArray(body?.[kind])) throw new InputError('errors.invalidRecord');
    const ids = [...new Set(body[kind].map(value => id(value, 'fields.recordId')))];
    const args = [tripId, actor, kind];
    ops.push({ sql: 'DELETE FROM trip_documents WHERE trip_id = ? AND user_id = ? AND kind = ?', args });
    if (!ids.length) continue;
    const list = JSON.stringify(ids);
    const [row] = await ctx.db.query(`SELECT COUNT(*) AS total FROM ${table} WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`, actor, list);
    if (row.total !== ids.length) throw new InputError('errors.missingReference', {}, 404);
    ops.push({
      sql: `INSERT INTO trip_documents (trip_id, user_id, kind, document_id)
        SELECT ?, ?, ?, id FROM ${table} WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
      args: [...args, actor, list],
    });
  }
  await ctx.db.tx(ops);
}

async function share(body, ctx, { tripId, actor, owner, members }) {
  if (owner !== actor) denied();
  if (!Array.isArray(body?.changes) || !body.changes.length || body.changes.length > 100) throw new InputError('errors.invalidRecord');
  const operations = body.changes.map(change => {
    const member = positive(change?.memberId);
    if (actor === member) denied();
    const args = [tripId, actor, member];
    if (change.role === null) return {
      sql: 'DELETE FROM trip_shares WHERE trip_id = ? AND user_id = ? AND member_id = ?', args,
    };
    if (!members.has(member)) denied();
    if (!['read', 'manage'].includes(change.role)) throw new InputError('errors.invalidRecord');
    return {
      sql: `INSERT INTO trip_shares (trip_id, user_id, member_id, role) VALUES (?, ?, ?, ?)
        ON CONFLICT(trip_id, user_id, member_id) DO UPDATE SET role = excluded.role`,
      args: [...args, change.role],
    };
  });
  await ctx.db.tx(operations);
}

// Scope the database read itself. The grant lookup shares its snapshot with
// the records so a downgrade cannot return numbers from a previous grant.
function readQuery(scope, kind, table) {
  const conditions = ['user_id = ?'];
  const args = [scope.owner];
  if (Object.hasOwn(documents, kind)) {
    conditions.push('id IN (SELECT document_id FROM trip_documents WHERE trip_id = ? AND user_id = ? AND kind = ?)');
    args.push(scope.tripId, scope.owner, kind);
  } else if (kind === 'stays' || kind === 'permitStays') {
    crossingConditions(scope, kind, true, null, conditions, args);
  } else {
    // Applications and any future record types stay private.
    conditions.push('0');
  }
  return { sql: `SELECT id, data FROM ${table} WHERE ${conditions.join(' AND ')} ORDER BY rowid DESC`, args };
}

function grantQueries({ tripId, actor, members }) {
  // TREK provides the current roster, without a membership history. Retire
  // stale grants when either party's view observes the other has left.
  const roster = JSON.stringify([...members.keys()]);
  return [
    {
      sql: `DELETE FROM trip_shares WHERE trip_id = ? AND (
        (user_id = ? AND member_id NOT IN (SELECT value FROM json_each(?))) OR
        (member_id = ? AND user_id NOT IN (SELECT value FROM json_each(?))))`,
      args: [tripId, actor, roster, actor, roster],
    },
    { sql: 'SELECT user_id, member_id, role FROM trip_shares WHERE trip_id = ? AND (user_id = ? OR member_id = ?)', args: [tripId, actor, actor] },
  ];
}

function filter(data, scope, shares) {
  const { tripId, actor, owner, title, start, end, members } = scope;
  const role = owner === actor ? 'owner' : shares.rows.find(row => row.user_id === owner && row.member_id === actor)?.role;
  if (!role) denied();
  const owners = [{ id: actor, name: members.get(actor), role: 'owner' }];
  const outgoing = new Map();
  for (const row of shares.rows) {
    if (row.user_id === actor) outgoing.set(row.member_id, row.role);
    else if (members.has(row.user_id)) owners.push({ id: row.user_id, name: members.get(row.user_id), role: row.role });
  }
  const recipients = owner === actor ? [...members].filter(([id]) => id !== actor)
    .map(([id, name]) => ({ id, name, role: outgoing.get(id) ?? null })) : [];
  const passports = new Set(data.passports.map(doc => doc.id));
  for (const kind of Object.keys(documents)) {
    for (const doc of data[kind]) {
      delete doc.applicationId;
      if (!passports.has(doc.passportId)) delete doc.passportId;
      if (role !== 'owner') delete doc.notes;
      if (role === 'read' && doc.number) {
        doc.number = doc.number.length > 4 ? '•••• ' + doc.number.slice(-4) : '••••';
      }
    }
  }
  data.trip = { id: tripId, title, start, end, actor, owner, role, owners, recipients };
}

// Repeat the permission check inside the mutation. Both the original and
// replacement crossing must reference documents currently selected for this trip.
function guard(scope, kind, existing, record, conditions, args) {
  const { tripId, actor, owner } = scope;
  if (owner !== actor) {
    conditions.push("EXISTS (SELECT 1 FROM trip_shares WHERE trip_id = ? AND user_id = ? AND member_id = ? AND role = 'manage')");
    args.push(tripId, owner, actor);
  }
  crossingConditions(scope, kind, existing, record, conditions, args);
}

function crossingConditions({ tripId, owner }, kind, existing, record, conditions, args) {
  function selected(type, column, value) {
    const check = `EXISTS (SELECT 1 FROM trip_documents d WHERE d.trip_id = ? AND d.user_id = ? AND d.kind = ? AND d.document_id = ${column})`;
    conditions.push(column === 'visa_id' ? `(visa_id IS NULL OR ${check})` : check);
    args.push(tripId, owner, type);
    if (column === '?') args.push(value);
  }
  if (existing) {
    conditions.push("json_extract(data, '$.tripId') = ?");
    args.push(tripId);
    if (kind === 'permitStays') selected('permits', 'permit_id');
    else {
      selected('passports', 'passport_id');
      selected('visas', 'visa_id');
    }
  }
  if (record) {
    if (kind === 'permitStays') selected('permits', '?', record.permitId);
    else {
      selected('passports', '?', record.passportId);
      if (record.visaId) selected('visas', '?', record.visaId);
    }
  }
}

module.exports = { schema, scope, listMine, prepareLink, saveCrossing, selectDocuments, share, readQuery, grantQueries, filter, guard, denied };
