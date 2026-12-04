function connectionFailure(error) {
  return /^(08|57P0[123]|ECONN|EPIPE|ETIMEDOUT|ENOTFOUND)/.test(error.code || '')
    || /not queryable|connection (?:terminated|ended|closed)|socket hang up/i.test(error.message || '');
}

// Reconnect before a later operation, never replay a failed query. In
// particular, a lost COMMIT acknowledgement does not mean it is safe to retry.
export function createPostgresConnection(createClient, { reconnect = true } = {}) {
  let client;
  let connected = false;
  let closed = false;
  let inTransaction = false;
  let transactionLost = false;

  function lostTransaction() {
    const error = new Error('PostgreSQL transaction connection was lost. Roll back before issuing another operation.');
    error.code = '08007';
    return error;
  }

  async function connect() {
    if (closed) throw new Error('PostgreSQL connection is closed.');
    if (transactionLost) throw lostTransaction();
    if (connected) return;
    if (client && !reconnect) throw new Error('PostgreSQL isolated fixture connection was lost; fixtures cannot be reconnected.');
    const previous = client;
    const next = createClient();
    client = next;
    const invalidate = () => {
      if (client !== next) return;
      connected = false;
      if (inTransaction) transactionLost = true;
    };
    next.on('error', invalidate);
    next.on('end', invalidate);
    if (previous) previous.end().catch(() => {});
    try {
      await next.connect();
      await next.query("SET TIME ZONE 'UTC'");
      connected = true;
    } catch (error) {
      invalidate();
      await next.end().catch(() => {});
      throw error;
    }
  }

  async function query(text, values) {
    const command = text.trim().replace(/;$/, '').toUpperCase();
    if (closed) throw new Error('PostgreSQL connection is closed.');
    if (transactionLost) {
      if (command !== 'ROLLBACK') throw lostTransaction();
      // The disconnected backend already abandoned the transaction. A fresh
      // connection must not execute the remaining statements in autocommit.
      inTransaction = false;
      transactionLost = false;
      return { rows: [], rowCount: null };
    }
    await connect();
    try {
      const result = await client.query(text, values);
      if (/^BEGIN\b/.test(command)) inTransaction = true;
      if (['COMMIT', 'END', 'ROLLBACK'].includes(command)) {
        inTransaction = false;
        transactionLost = false;
      }
      return result;
    } catch (error) {
      if (!connected || connectionFailure(error)) {
        connected = false;
        if (inTransaction || /^BEGIN\b/.test(command)) transactionLost = true;
      }
      throw error;
    }
  }

  return {
    connect,
    query,
    async end() {
      closed = true;
      connected = false;
      if (client) await client.end();
    },
  };
}
