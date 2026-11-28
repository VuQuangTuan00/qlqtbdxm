'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { withTempDir } = require('../../helpers/test-environment');
const {
  validateFileStorageRoot,
  createFileStorageService,
} = require('../../../main/services/file-storage.service');

test('UNC storage root accepts a share and normalizes trailing separators', () => {
  assert.equal(validateFileStorageRoot('  \\\\FILE-SERVER\\QTCN-Files\\  '), '\\\\FILE-SERVER\\QTCN-Files');
  assert.equal(validateFileStorageRoot('//FILE-SERVER/QTCN-Files/'), '\\\\FILE-SERVER\\QTCN-Files');
});

test('storage root rejects local, relative, device, and server-only paths', () => {
  for (const value of [
    'C:\\QTCN-Files',
    'QTCN-Files',
    '\\\\FILE-SERVER',
    '\\\\?\\C:\\QTCN-Files',
    '\\\\.\\pipe\\QTCN-Files',
    '',
  ]) {
    assert.throws(() => validateFileStorageRoot(value), /UNC|dùng chung|file/i, value);
  }
});

test('two clients resolve the same relative database path to the same shared file', async () => {
  await withTempDir('shared-storage-resolve-', async (root) => {
    const create = () => createFileStorageService({
      readConfig: () => ({ fileStorageRoot: root }),
      normalizeRoot: (value) => path.resolve(value),
    });
    const first = create();
    const second = create();
    fs.mkdirSync(path.join(root, 'maintenance-files'));
    fs.writeFileSync(path.join(root, 'maintenance-files', 'manual.pdf'), '%PDF-1.4');

    const expected = path.join(root, 'maintenance-files', 'manual.pdf');
    assert.equal(first.resolveStoredPath('maintenance-files/manual.pdf', 'maintenance-files'), expected);
    assert.equal(second.resolveStoredPath('maintenance-files\\manual.pdf', 'maintenance-files'), expected);
  });
});

test('stored paths are relative, folder-scoped, and cannot escape the shared root', async () => {
  await withTempDir('shared-storage-boundary-', async (root) => {
    const service = createFileStorageService({
      readConfig: () => ({ fileStorageRoot: root }),
      normalizeRoot: (value) => path.resolve(value),
    });
    const imageDir = service.ensureFolder('vehicle-images');
    const imagePath = path.join(imageDir, 'vehicle.png');
    fs.writeFileSync(imagePath, 'image');

    assert.equal(service.toStoredPath(imagePath, 'vehicle-images'), 'vehicle-images/vehicle.png');
    assert.throws(
      () => service.resolveStoredPath(imagePath, 'vehicle-images'),
      /tương đối|absolute|đường dẫn/i,
    );
    assert.throws(
      () => service.resolveStoredPath('../outside.png', 'vehicle-images'),
      /không hợp lệ|ngoài|đường dẫn/i,
    );
    assert.throws(
      () => service.resolveStoredPath('uploads/vehicle.png', 'vehicle-images'),
      /không hợp lệ|thư mục|đường dẫn/i,
    );
    assert.throws(
      () => service.resolveStoredPath('maintenance-files/vehicle.png', 'vehicle-images'),
      /không hợp lệ|thư mục|đường dẫn/i,
    );
  });
});

test('maintenance storage supports split folders and preserves legacy flat paths', async () => {
  await withTempDir('shared-storage-maintenance-folders-', async (root) => {
    const service = createFileStorageService({
      readConfig: () => ({ fileStorageRoot: root }),
      normalizeRoot: (value) => path.resolve(value),
    });
    const pdfDir = service.ensureFolder('maintenance-files/pdf');
    const excelDir = service.ensureFolder('maintenance-files/excel');
    const pdfPath = path.join(pdfDir, 'procedure.pdf');
    const excelPath = path.join(excelDir, 'table.xls');
    const legacyPath = path.join(service.ensureFolder('maintenance-files'), 'legacy.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.4');
    fs.writeFileSync(excelPath, Buffer.from('d0cf11e0a1b11ae1', 'hex'));
    fs.writeFileSync(legacyPath, '%PDF-1.4');

    assert.equal(service.toStoredPath(pdfPath, 'maintenance-files/pdf'), 'maintenance-files/pdf/procedure.pdf');
    assert.equal(service.toStoredPath(excelPath, 'maintenance-files/excel'), 'maintenance-files/excel/table.xls');
    assert.equal(service.resolveStoredPath('maintenance-files/pdf/procedure.pdf', 'maintenance-files'), pdfPath);
    assert.equal(service.resolveStoredPath('maintenance-files/excel/table.xls', 'maintenance-files'), excelPath);
    assert.equal(service.resolveStoredPath('maintenance-files/legacy.pdf', 'maintenance-files'), legacyPath);
    assert.throws(
      () => service.resolveStoredPath('maintenance-files/other/file.pdf', 'maintenance-files'),
      /không hợp lệ/i,
    );
  });
});

test('a symlink inside shared storage cannot escape its approved folder', async (t) => {
  await withTempDir('shared-storage-link-', async (root) => {
    const service = createFileStorageService({
      readConfig: () => ({ fileStorageRoot: root }),
      normalizeRoot: (value) => path.resolve(value),
    });
    const imageDir = service.ensureFolder('vehicle-images');
    const outside = path.join(root, 'outside.png');
    const link = path.join(imageDir, 'linked.png');
    fs.writeFileSync(outside, 'outside');
    try {
      fs.symlinkSync(outside, link, 'file');
    } catch (error) {
      if (['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) {
        t.skip(`symlink creation is not permitted: ${error.code}`);
        return;
      }
      throw error;
    }

    assert.throws(
      () => service.resolveStoredPath('vehicle-images/linked.png', 'vehicle-images'),
      /liên kết|symlink|junction|ngoài/i,
    );
  });
});

test('read-write probe is removed after success and after a write error', async () => {
  await withTempDir('shared-storage-probe-', async (root) => {
    const service = createFileStorageService({
      readConfig: () => ({ fileStorageRoot: root }),
      normalizeRoot: (value) => path.resolve(value),
      createId: () => 'success',
    });
    service.testReadWriteAccess(root);
    assert.deepEqual(fs.readdirSync(root), []);

    const failingFs = Object.create(fs);
    failingFs.writeFileSync = (...args) => {
      fs.writeFileSync(...args);
      throw new Error('simulated write failure');
    };
    const failingService = createFileStorageService({
      fsModule: failingFs,
      readConfig: () => ({ fileStorageRoot: root }),
      normalizeRoot: (value) => path.resolve(value),
      createId: () => 'failure',
    });

    assert.throws(() => failingService.testReadWriteAccess(root), /simulated write failure/);
    assert.deepEqual(fs.readdirSync(root), []);
  });
});
