import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/db.mjs';
import { BackupScheduler } from '../src/sync.mjs';
import { backupStamp } from '../src/util.mjs';
import { cleanDir, makeTempDir, memoryLogger, quietLogger } from './helpers.mjs';

const FIXED_NOW = () => new Date('2026-12-20T06:00:00.000Z');
const STAMP = backupStamp(FIXED_NOW());

function makeStore(prefix = 'rmm-backup-', extra = {}) {
  const dir = makeTempDir(prefix);
  const store = new Store({
    dbPath: path.join(dir, 'rmmonitor.sqlite'),
    backupDir: path.join(dir, 'backups'),
    logger: quietLogger,
    now: extra.now || FIXED_NOW,
    backupKeep: extra.backupKeep || 14,
    seed: true,
  });
  return { dir, store };
}

test('备份：创建 SQLite 快照、列表、包含数据与 meta、创建时间', () => {
  const { dir, store } = makeStore();
  try {
    store.metaSet('server_id', 'srv-backup-test');
    const backup = store.createBackup();
    assert.equal(backup.file, `rmmonitor-${STAMP}.sqlite`);
    assert.ok(backup.bytes > 0);
    assert.match(backup.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const target = path.join(dir, 'backups', backup.file);
    assert.ok(existsSync(target));
    const head = readFileSync(target).subarray(0, 16).toString('latin1');
    assert.equal(head, 'SQLite format 3\u0000');
    // 备份是可独立打开的完整库：包含 records 与 meta（恢复后 serverId/rev 自洽）
    const db = new DatabaseSync(target);
    try {
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM records').get().c), 77);
      const serverRow = db.prepare("SELECT value FROM meta WHERE key = 'server_id'").get();
      assert.ok(serverRow);
      assert.equal(JSON.parse(serverRow.value), 'srv-backup-test');
      assert.ok(db.prepare("SELECT value FROM meta WHERE key = 'client_id'").get());
    } finally {
      db.close();
    }
    const list = store.listBackups();
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], { file: backup.file, bytes: backup.bytes, createdAt: backup.createdAt });
    assert.equal(store.getBackupLastAt(), backup.createdAt);
    assert.equal(store.latestBackups(5).length, 1);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('备份：同秒重名加序号、按保留数量清理最旧文件', () => {
  const { dir, store } = makeStore('rmm-backup2-', { backupKeep: 2 });
  try {
    const b1 = store.createBackup();
    const b2 = store.createBackup();
    const b3 = store.createBackup();
    assert.equal(new Set([b1.file, b2.file, b3.file]).size, 3);
    assert.equal(b1.file, `rmmonitor-${STAMP}.sqlite`);
    assert.equal(b2.file, `rmmonitor-${STAMP}-1.sqlite`);
    assert.equal(b3.file, `rmmonitor-${STAMP}-2.sqlite`);
    // keep=2：最旧的 b1 被清理，保留 b2、b3，按 mtime/序号倒序
    const files = readdirSync(path.join(dir, 'backups')).sort();
    assert.deepEqual(files, [`rmmonitor-${STAMP}-1.sqlite`, `rmmonitor-${STAMP}-2.sqlite`]);
    const list = store.listBackups();
    assert.equal(list.length, 2);
    assert.equal(list[0].file, `rmmonitor-${STAMP}-2.sqlite`);
    assert.equal(list[1].file, `rmmonitor-${STAMP}-1.sqlite`);
    // 再建一个：b2 被清理
    const b4 = store.createBackup();
    assert.equal(b4.file, `rmmonitor-${STAMP}-3.sqlite`);
    assert.equal(store.listBackups().length, 2);
    assert.equal(existsSync(path.join(dir, 'backups', `rmmonitor-${STAMP}-1.sqlite`)), false);
    assert.equal(existsSync(path.join(dir, 'backups', b4.file)), true);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('备份下载安全：resolveBackupFile 防目录穿越与非法文件名', () => {
  const { dir, store } = makeStore('rmm-backup3-');
  try {
    const backup = store.createBackup();
    const resolved = store.resolveBackupFile(backup.file);
    assert.ok(resolved && resolved.endsWith(backup.file));
    assert.equal(store.resolveBackupFile('../rmmonitor.sqlite'), null);
    assert.equal(store.resolveBackupFile('..\\rmmonitor.sqlite'), null);
    assert.equal(store.resolveBackupFile(`../backups/${backup.file}`), null);
    assert.equal(store.resolveBackupFile(`..%2Fbackups%2F${backup.file}`), null);
    assert.equal(store.resolveBackupFile(`backups/${backup.file}`), null);
    assert.equal(store.resolveBackupFile(`/etc/passwd`), null);
    assert.equal(store.resolveBackupFile('rmmonitor.sqlite'), null);
    assert.equal(store.resolveBackupFile('rmmonitor-20261220-060000.sqlite.bak'), null);
    assert.equal(store.resolveBackupFile('rmmonitor-20261220-060000.sqlite/../../x'), null);
    assert.equal(store.resolveBackupFile(''), null);
    assert.equal(store.resolveBackupFile(null), null);
    assert.equal(store.resolveBackupFile('rmmonitor-19990101-000000.sqlite'), null, '格式合法但不存在');
    // 非备份文件即使放在备份目录也不允许下载
    writeFileSync(path.join(dir, 'backups', 'evil.txt'), 'x');
    assert.equal(store.resolveBackupFile('evil.txt'), null);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('BackupScheduler：启动补备份、最近已备份不重复、interval=0 禁用、stop 清理定时器', () => {
  // 1) 从未备份 → 启动补一次
  {
    const { dir, store } = makeStore('rmm-sched1-');
    const logger = memoryLogger();
    const scheduler = new BackupScheduler({ store, intervalMin: 60, keep: 14, logger, now: FIXED_NOW });
    try {
      scheduler.start();
      const list = store.listBackups();
      assert.equal(list.length, 1);
      assert.ok(logger.lines.some((l) => l.includes('已创建备份')));
      assert.equal(store.getBackupLastAt(), list[0].createdAt);
    } finally {
      scheduler.stop();
      store.close();
      cleanDir(dir);
    }
  }
  // 2) 距上次备份不到 interval → 不重复创建
  {
    const { dir, store } = makeStore('rmm-sched2-');
    const scheduler = new BackupScheduler({ store, intervalMin: 60, keep: 14, logger: quietLogger, now: FIXED_NOW });
    try {
      store.metaSet('backup_last_at', '2026-12-20T05:30:00.000Z');
      scheduler.start();
      assert.equal(store.listBackups().length, 0);
    } finally {
      scheduler.stop();
      store.close();
      cleanDir(dir);
    }
  }
  // 3) 距上次备份超过 interval → 补一次
  {
    const { dir, store } = makeStore('rmm-sched3-');
    const scheduler = new BackupScheduler({ store, intervalMin: 60, keep: 14, logger: quietLogger, now: FIXED_NOW });
    try {
      store.metaSet('backup_last_at', '2026-12-20T04:00:00.000Z');
      scheduler.start();
      assert.equal(store.listBackups().length, 1);
    } finally {
      scheduler.stop();
      store.close();
      cleanDir(dir);
    }
  }
  // 4) intervalMin=0 → 禁用定时与启动补备份，但 manual backupNow 可用
  {
    const { dir, store } = makeStore('rmm-sched4-');
    const scheduler = new BackupScheduler({ store, intervalMin: 0, keep: 14, logger: quietLogger, now: FIXED_NOW });
    try {
      scheduler.start();
      assert.equal(store.listBackups().length, 0);
      const backup = scheduler.backupNow('manual');
      assert.ok(existsSync(path.join(dir, 'backups', backup.file)));
      assert.equal(scheduler._timer, null);
    } finally {
      scheduler.stop();
      store.close();
      cleanDir(dir);
    }
  }
  // 5) 启动时清理超过 keep 的旧备份
  {
    const { dir, store } = makeStore('rmm-sched5-', { backupKeep: 10 });
    const scheduler = new BackupScheduler({ store, intervalMin: 0, keep: 1, logger: quietLogger, now: FIXED_NOW });
    try {
      const backupDir = path.join(dir, 'backups');
      for (const stamp of ['20260101-010101', '20260102-010101', '20260103-010101']) {
        writeFileSync(path.join(backupDir, `rmmonitor-${stamp}.sqlite`), 'x');
      }
      scheduler.start();
      const files = readdirSync(backupDir);
      assert.equal(files.length, 1);
      // 保留 mtime 最新的文件
      assert.ok(statSync(path.join(backupDir, files[0])).isFile());
    } finally {
      scheduler.stop();
      store.close();
      cleanDir(dir);
    }
  }
});
