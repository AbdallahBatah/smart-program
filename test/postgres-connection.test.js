import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPostgresConnection } from '../server/postgres/connection.js';

function fixture(options) {
  const clients = [];
  const statements = [];
  class Client extends EventEmitter {
    async connect() {}
    async end() { this.emit('end'); }
    async query(text) {
      statements.push({ client: clients.indexOf(this), text });
      if (this.failure) {
        const error = this.failure;
        this.failure = null;
        throw error;
      }
      return { rows: [{ ok: true }], rowCount: 1 };
    }
  }
  const db = createPostgresConnection(() => {
    const client = new Client();
    clients.push(client);
    return client;
  }, options);
  const disconnect = () => clients.at(-1).emit('error', new Error('Connection terminated unexpectedly'));
  return { db, clients, statements, disconnect };
}

test('PostgreSQL restores an idle disconnected connection and UTC for the next operation', async () => {
  const { db, clients, statements, disconnect } = fixture();
  try {
    await db.connect();
    disconnect();
    assert.deepEqual((await db.query('SELECT 1')).rows, [{ ok: true }]);
    assert.equal(clients.length, 2);
    assert.deepEqual(statements.map((row) => row.text), ["SET TIME ZONE 'UTC'", "SET TIME ZONE 'UTC'", 'SELECT 1']);
  } finally { await db.end(); }
});

test('PostgreSQL never retries a failed write, but recovers for a later request', async () => {
  const { db, clients, statements } = fixture();
  try {
    await db.connect();
    clients[0].failure = Object.assign(new Error('socket failure'), { code: 'ECONNRESET' });
    await assert.rejects(db.query('INSERT INTO example VALUES (1)'), { code: 'ECONNRESET' });
    await db.query('SELECT 1');
    assert.equal(clients.length, 2);
    assert.equal(statements.filter((row) => row.text.startsWith('INSERT')).length, 1);
  } finally { await db.end(); }
});

test('A lost transaction rejects further statements until rollback, then permits a new connection', async () => {
  const { db, clients, statements, disconnect } = fixture();
  try {
    await db.query('BEGIN');
    disconnect();
    await assert.rejects(db.query('INSERT INTO example VALUES (1)'), { code: '08007' });
    await assert.rejects(db.query('COMMIT'), { code: '08007' });
    assert.equal(clients.length, 1);
    await db.query('ROLLBACK');
    await db.query('SELECT 1');
    assert.equal(clients.length, 2);
    assert.equal(statements.filter((row) => /INSERT|COMMIT/.test(row.text)).length, 0);
  } finally { await db.end(); }
});

test('An uncertain COMMIT is not replayed on a replacement connection', async () => {
  const { db, clients, statements } = fixture();
  try {
    await db.query('BEGIN');
    await db.query('INSERT INTO example VALUES (1)');
    clients[0].failure = Object.assign(new Error('Connection terminated unexpectedly'), { code: '08006' });
    await assert.rejects(db.query('COMMIT'), { code: '08006' });
    await db.query('ROLLBACK');
    await db.query('SELECT 1');
    assert.equal(clients.length, 2);
    assert.equal(statements.filter((row) => row.text === 'COMMIT').length, 1);
    assert.equal(statements.filter((row) => row.text.startsWith('INSERT')).length, 1);
  } finally { await db.end(); }
});

test('Ordinary SQL errors roll back on the same connection', async () => {
  const { db, clients, statements } = fixture();
  try {
    await db.query('BEGIN');
    clients[0].failure = Object.assign(new Error('UNIQUE constraint failed'), { code: '23505' });
    await assert.rejects(db.query('INSERT INTO example VALUES (1)'), { code: '23505' });
    await db.query('ROLLBACK');
    await db.query('SELECT 1');
    assert.equal(clients.length, 1);
    assert.ok(statements.some((row) => row.text === 'ROLLBACK'));
  } finally { await db.end(); }
});

test('Isolated fixtures and explicitly closed connections never reconnect', async () => {
  const { db, clients, disconnect } = fixture({ reconnect: false });
  await db.connect();
  disconnect();
  await assert.rejects(db.query('SELECT 1'), /isolated fixture connection was lost/);
  assert.equal(clients.length, 1);
  await db.end();
  await assert.rejects(db.query('SELECT 1'), /connection is closed/);
});
