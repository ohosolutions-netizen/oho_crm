import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pageOwnerWhere } from '../catalyst/page-owner-scope.mjs';

const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
test('owner pushdown follows mine, selected owner, unassigned and visible hierarchy', () => {
  const scope = owner => pageOwnerWhere(new URLSearchParams({ owner }), 'me', ['me', 'report'], quote);
  assert.equal(scope('mine'), "OwnerAppId='me'");
  assert.equal(scope('report'), "OwnerAppId='report'");
  assert.equal(scope('all'), "OwnerAppId IN ('me','report')");
  assert.equal(scope('unassigned'), "(OwnerAppId IS NULL OR OwnerAppId='')");
  assert.equal(scope('outsider'), "AppId='__no_accessible_owner__'");
});

test('page and history readers issue scoped queries and preserve notes and multiple audits', async () => {
  const bundled = await build({
    entryPoints: ['catalyst/native-store.mjs'], bundle: true, write: false,
    platform: 'node', format: 'esm',
    plugins: [{ name: 'read-fixtures', setup(plugin) {
      plugin.onResolve({ filter: /^\.\/client\.mjs$/ }, () => ({ path: 'client', namespace: 'fixture' }));
      plugin.onResolve({ filter: /^\.\/projections\.mjs$/ }, () => ({ path: 'projections', namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'client'
        ? `export const rows=(...args)=>globalThis.__nativeReadFixture.rows(...args);export const first=(...args)=>globalThis.__nativeReadFixture.first(...args);export const quote=${quote.toString()};export const insert=()=>{throw Error('Unexpected write')};export const update=insert,query=insert;`
        : 'export const project=()=>({});', loader: 'js' }));
    } }],
  });
  const store = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
  const calls = [];
  const record = { id: 'lead', module: 'enquiries', owner_id: 'me', company_id: null, data: '{}', updated_at: '2026-12-20' };
  const audit = id => ({ id, target: 'record:lead' });
  const row = value => ({ DataJson: JSON.stringify(value) });
  const empty = () => ({ roles: [], profiles: [], users: [], records: [], settings: [], audit: [] });
  globalThis.__nativeReadFixture = {
    first: async () => null,
    rows: async (table, where) => {
      assert.ok(!where.includes('1=1'), 'ZCQL does not accept constant SQL predicates');
      calls.push({ table, where });
      if (table === 'Leads') return [row({ record, audits: [audit('embedded1'), audit('embedded2')] })];
      if (table === 'Settings' && where.includes('zoho-note:')) return [row({ key: 'zoho-note:lead:1', value: '{"content":"retained"}' })];
      if (table === 'AuditLog') return [row(audit('stored'))];
      return [];
    },
  };
  try {
    const page = await store.nativePageWorkingState('enquiries', empty(), "OwnerAppId='me'");
    assert.equal(page.state.records[0].id, 'lead');
    assert.equal(calls.find(call => call.table === 'Leads').where, "(OwnerAppId='me') AND IsDeleted=false");
    assert.equal(calls.find(call => call.table === 'Enquiries').where, "LeadAppId IN ('lead') AND IsDeleted=false");
    assert.ok(!calls.some(call => call.table === 'AuditLog'));
    calls.length = 0;
    const global = await store.nativePageWorkingState('enquiries', empty(), '1=1');
    assert.equal(global.state.records[0].id, 'lead');
    assert.equal(calls.find(call => call.table === 'Leads').where, 'IsDeleted=false');
    calls.length = 0;
    await store.nativePageWorkingState('enquiries', empty(), '1=1', '8856');
    const numericWhere=calls.find(call => call.table === 'Leads').where;
    assert.ok(numericWhere.includes("DataJson LIKE '*8856*'"));
    assert.ok(numericWhere.includes("DataJson LIKE '*bodyRef*'"));
    calls.length = 0;
    const home = await store.nativeHomeWorkingState(empty(), 'me', ['enquiries']);
    assert.equal(home.state.records[0].id, 'lead');
    assert.ok(calls.some(call => call.table === 'Leads' && call.where === "OwnerAppId='me' AND IsDeleted=false"));
    assert.ok(calls.find(call => call.table === 'AuditLog').where.includes('EventTime>='));
    assert.ok(!calls.some(call => ['Activities', 'Proposals', 'BackendCommits'].includes(call.table)));
    calls.length = 0;
    const history = await store.nativeWorkingState({ id: 'lead', operation: 'history' });
    // metadata() returns no users in this fixture, so supply an actual user row.
    assert.equal(history, null);
    const fixtureRows = globalThis.__nativeReadFixture.rows;
    globalThis.__nativeReadFixture.rows = async (table, where) => table === 'Users' ? [row({ id: 'me' })] : fixtureRows(table, where);
    calls.length = 0;
    const fullHistory = await store.nativeWorkingState({ id: 'lead', operation: 'history' });
    assert.deepEqual(fullHistory.state.audit.map(item => item.id).sort(), ['embedded1', 'embedded2', 'stored']);
    assert.equal(fullHistory.state.settings[0].key, 'zoho-note:lead:1');
    assert.ok(calls.filter(call => ['Activities', 'Proposals', 'Enquiries'].includes(call.table)).every(call => call.where === "AppId='lead' AND IsDeleted=false"));
  } finally { delete globalThis.__nativeReadFixture; }
});
