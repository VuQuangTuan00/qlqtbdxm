'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

function loadVehicleRepository(query) {
  const databasePath = require.resolve('../../../main/database/index');
  const basePath = require.resolve('../../../main/repositories/base.repository');
  const repositoryPath = require.resolve('../../../main/repositories/vehicle.repository');
  const saved = new Map([
    [databasePath, require.cache[databasePath]],
    [basePath, require.cache[basePath]],
    [repositoryPath, require.cache[repositoryPath]],
  ]);

  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: { getDb: () => ({ query }) },
  };
  delete require.cache[basePath];
  delete require.cache[repositoryPath];
  const repository = require(repositoryPath);

  for (const [modulePath, cached] of saved) {
    if (cached) require.cache[modulePath] = cached;
    else delete require.cache[modulePath];
  }
  return repository;
}

test('vehicle file sorting and maintenance totals aggregate both independent tables', async () => {
  const queries = [];
  const repository = loadVehicleRepository(async (sql, params) => {
    queries.push({ sql, params });
    if (/COUNT_BIG/.test(sql)) return { rows: [{ total: 76 }] };
    return { rows: [{ maintenance_count: 5, tech_file_count: 2, norm_file_count: 1 }] };
  });

  const result = await repository.listWithStats({ sort: 'files', page: 2, pageSize: 25 });

  assert.equal(result.items[0].maintenance_count, 5);
  assert.equal(result.total, 76);
  assert.equal(result.page, 2);
  assert.equal(result.pageSize, 25);
  assert.equal(result.totalPages, 4);
  assert.match(queries[1].sql, /FROM tech_process_maintenance/);
  assert.match(queries[1].sql, /FROM norm_ktkt_maintenance/);
  assert.match(queries[1].sql, /ISNULL\(ts\.maintenance_count, 0\) \+ ISNULL\(ns\.maintenance_count, 0\)/);
  assert.match(queries[1].sql, /OFFSET \$1 ROWS FETCH NEXT \$2 ROWS ONLY/);
  assert.ok(queries[1].sql.indexOf('scored_vehicles AS') < queries[1].sql.indexOf('paged_vehicles AS'));
  assert.doesNotMatch(queries[1].sql, /engine_maintenance/);
  assert.deepEqual(queries[1].params, [25, 25]);
});

test('newest vehicle pagination happens before maintenance stats aggregation', async () => {
  const queries = [];
  const repository = loadVehicleRepository(async (sql, params) => {
    queries.push({ sql, params });
    if (/COUNT_BIG/.test(sql)) return { rows: [{ total: 120 }] };
    return { rows: [{ vehicle_id: 51, vehicle_name: 'Xe 51' }] };
  });

  const result = await repository.listWithStats({
    search: 'Xe',
    isActive: true,
    sort: 'newest',
    page: 2,
    pageSize: 50,
  });

  assert.equal(result.page, 2);
  assert.equal(result.totalPages, 3);
  assert.match(queries[1].sql, /WITH paged_vehicles AS/);
  assert.match(queries[1].sql, /OFFSET \$3 ROWS FETCH NEXT \$4 ROWS ONLY/);
  assert.match(queries[1].sql, /INNER JOIN paged_vehicles pv/);
  assert.deepEqual(queries[1].params, ['%Xe%', true, 50, 50]);
});

test('vehicle pagination clamps requested pages and caps page size', async () => {
  const repository = loadVehicleRepository(async (sql) => (
    /COUNT_BIG/.test(sql)
      ? { rows: [{ total: 3 }] }
      : { rows: [{ vehicle_id: 3 }] }
  ));

  const result = await repository.listWithStats({ page: 99, pageSize: 1000, sort: 'newest' });

  assert.equal(result.page, 1);
  assert.equal(result.pageSize, 100);
  assert.equal(result.totalPages, 1);
});

test('vehicle name lookup ignores case and surrounding spaces', async () => {
  let capturedSql = '';
  let capturedParams;
  const expected = { vehicle_id: 1, vehicle_name: 'Máy dò bom f3' };
  const repository = loadVehicleRepository(async (sql, params) => {
    capturedSql = sql;
    capturedParams = params;
    return { rows: [expected] };
  });

  const result = await repository.findByName('MÁY DÒ BOM F3');

  assert.equal(result, expected);
  assert.match(capturedSql, /LOWER\(LTRIM\(RTRIM\(vehicle_name\)\)\)/);
  assert.match(capturedSql, /LOWER\(LTRIM\(RTRIM\(\$1\)\)\)/);
  assert.deepEqual(capturedParams, ['MÁY DÒ BOM F3']);
});
