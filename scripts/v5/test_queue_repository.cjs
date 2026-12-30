
const assert = require("node:assert/strict");
const {
  createQueueRepository
} = require("./queue_repository.cjs");

class FakeFirestore {
  constructor() {
    this.data = new Map();
  }

  collection(name) {
    return new FakeCollection(this, name);
  }

  async runTransaction(callback) {
    const transaction = {
      get: async target => {
        if (target instanceof FakeQuery) {
          return target.getSnapshot();
        }

        const value = this.data.get(target.path);

        return {
          exists: value !== undefined,
          data: () => value ? structuredClone(value) : undefined
        };
      },

      create: (ref, value) => {
        if (this.data.has(ref.path)) {
          throw new Error("Documento já existe.");
        }

        this.data.set(ref.path, structuredClone(value));
      },

      update: (ref, value) => {
        const current = this.data.get(ref.path);

        if (!current) {
          throw new Error("Documento não encontrado.");
        }

        this.data.set(ref.path, {
          ...current,
          ...structuredClone(value)
        });
      },

      delete: ref => {
        this.data.delete(ref.path);
      }
    };

    return callback(transaction);
  }
}

class FakeCollection {
  constructor(db, name) {
    this.db = db;
    this.name = name;
  }

  doc(id) {
    return {
      id,
      path: `${this.name}/${id}`
    };
  }

  where(field, operator, value) {
    return new FakeQuery(this, [
      { field, operator, value }
    ]);
  }
}

class FakeQuery {
  constructor(collection, filters = [], ordering = null, max = Infinity) {
    this.collection = collection;
    this.filters = filters;
    this.ordering = ordering;
    this.max = max;
  }

  where(field, operator, value) {
    return new FakeQuery(
      this.collection,
      [...this.filters, { field, operator, value }],
      this.ordering,
      this.max
    );
  }

  orderBy(field, direction = "asc") {
    return new FakeQuery(
      this.collection,
      this.filters,
      { field, direction },
      this.max
    );
  }

  limit(value) {
    return new FakeQuery(
      this.collection,
      this.filters,
      this.ordering,
      value
    );
  }

  async getSnapshot() {
    let results = [];

    for (const [path, data] of this.collection.db.data.entries()) {
      if (!path.startsWith(`${this.collection.name}/`)) continue;

      const matches = this.filters.every(filter => {
        const fieldValue = data[filter.field];

        if (filter.operator === "==") {
          return fieldValue === filter.value;
        }

        if (filter.operator === "<=") {
          return fieldValue instanceof Date &&
            fieldValue.getTime() <= filter.value.getTime();
        }

        return false;
      });

      if (matches) {
        results.push({
          id: path.split("/").pop(),
          ref: { path },
          data: () => structuredClone(data)
        });
      }
    }

    if (this.ordering) {
      const field = this.ordering.field;

      results.sort((a, b) => {
        const difference =
          a.data()[field].getTime() - b.data()[field].getTime();

        return this.ordering.direction === "desc"
          ? -difference
          : difference;
      });
    }

    results = results.slice(0, this.max);

    return {
      empty: results.length === 0,
      docs: results
    };
  }
}

function test(name, callback) {
  return callback()
    .then(() => console.log(`✅ ${name}`))
    .catch(error => {
      console.error(`❌ ${name}`);
      throw error;
    });
}

async function run() {
  console.log("\n=== TESTES DO REPOSITÓRIO DE FILAS ===\n");

  await test("Cria item na fila de ingestão", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    const id = await repository.enqueue("ingestion", {
      newsId: "news-001",
      sourceId: "source-001"
    });

    assert.ok(id);
    assert.equal(
      db.data.get(`ingestion_queue/${id}`).status,
      "pending"
    );
    assert.ok(
      db.data.get(`ingestion_queue/${id}`).availableAt instanceof Date
    );
  });

  await test("Impede tipo de fila inválido", async () => {
    const repository = createQueueRepository(new FakeFirestore());

    await assert.rejects(
      () => repository.enqueue("invalida", {}),
      /Tipo de fila inválido/
    );
  });

  await test("Não duplica item com o mesmo queueId", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    const item = {
      queueId: "item-unico",
      newsId: "news-001"
    };

    const first = await repository.enqueue("ingestion", item);
    const second = await repository.enqueue("ingestion", item);

    assert.equal(first, second);
    assert.equal(db.data.size, 1);
  });

  await test("Worker consegue reivindicar item pendente", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue("ingestion", {
      queueId: "claim-001"
    });

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    assert.ok(claimed);
    assert.equal(claimed.status, "processing");
    assert.equal(claimed.leaseOwner, "worker-01");
    assert.ok(claimed.leaseToken);
    assert.equal(claimed.attempts, 1);
  });

  await test("Não reivindica novamente item em processamento", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue("ingestion", {
      queueId: "claim-002"
    });

    await repository.claimNext("ingestion", "worker-01");

    const second = await repository.claimNext(
      "ingestion",
      "worker-02"
    );

    assert.equal(second, null);
  });

  await test("Conclui item com lease válido", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue("ingestion", {
      queueId: "complete-001"
    });

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    const result = await repository.complete(
      "ingestion",
      claimed.id,
      "worker-01",
      claimed.leaseToken
    );

    assert.equal(result, true);
    assert.equal(
      db.data.get(`ingestion_queue/${claimed.id}`).status,
      "completed"
    );
  });

  await test("Rejeita conclusão com lease inválido", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue("ingestion", {
      queueId: "lease-001"
    });

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    await assert.rejects(
      () => repository.complete(
        "ingestion",
        claimed.id,
        "worker-02",
        claimed.leaseToken
      ),
      /Lease inválido/
    );
  });

  await test("Falha temporária devolve item para pendente", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db, {
      random: () => 0.5
    });

    await repository.enqueue("ingestion", {
      queueId: "retry-001"
    });

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    const result = await repository.fail(
      "ingestion",
      claimed.id,
      "worker-01",
      claimed.leaseToken,
      "erro_temporario"
    );

    assert.equal(result.status, "pending");

    const stored = db.data.get(`ingestion_queue/${claimed.id}`);

    assert.equal(stored.status, "pending");
    assert.equal(stored.lastError, "erro_temporario");
    assert.equal(stored.leaseToken, null);
    assert.ok(stored.availableAt instanceof Date);
  });

  await test("Move item para dead letter após limite de tentativas", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue("ingestion", {
      queueId: "dead-001",
      maxAttempts: 1
    });

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    const result = await repository.fail(
      "ingestion",
      claimed.id,
      "worker-01",
      claimed.leaseToken,
      "erro_definitivo"
    );

    assert.equal(result.status, "dead_letter");
    assert.equal(db.data.has(`ingestion_queue/${claimed.id}`), false);

    const deadLetters = [
      ...db.data.keys()
    ].filter(key => key.startsWith("dead_letter_queue/"));

    assert.equal(deadLetters.length, 1);
  });

  await test("Rejeita lease menor que o mínimo permitido", async () => {
    const repository = createQueueRepository(new FakeFirestore());

    await assert.rejects(
      () => repository.claimNext("ingestion", "worker-01", 500),
      /leaseMs/
    );
  });

  console.log("\n=== FIM DOS TESTES ===\n");
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
