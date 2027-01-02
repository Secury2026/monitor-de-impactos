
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
  constructor(collection, filters = []) {
    this.collection = collection;
    this.filters = filters;
  }

  where(field, operator, value) {
    return new FakeQuery(
      this.collection,
      [...this.filters, { field, operator, value }]
    );
  }

  async getSnapshot() {
    const results = [];

    for (const [path, data] of this.collection.db.data.entries()) {
      if (!path.startsWith(`${this.collection.name}/`)) {
        continue;
      }

      const matches = this.filters.every(filter => {
        const fieldValue = data[filter.field];

        if (filter.operator === "==") {
          return fieldValue === filter.value;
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

    return {
      empty: results.length === 0,
      docs: results
    };
  }
}

function ingestionItem(extra = {}) {
  return {
    newsId: "news-001",
    sourceId: "source-001",
    sourceItemKey: "source-item-001",
    rawHash: "hash-001",
    raw: {
      title: "Interdição de rodovia",
      link: "https://example.com/noticia"
    },
    ...extra
  };
}

function classificationItem(extra = {}) {
  return {
    eventId: "event-001",
    newsIds: ["news-001", "news-002"],
    ...extra
  };
}

async function test(name, callback) {
  await callback();
  console.log(`✅ ${name}`);
}

async function run() {
  let passed = 0;
  let failed = 0;

  async function check(name, callback) {
    try {
      await test(name, callback);
      passed++;
    } catch (error) {
      failed++;
      console.error(`❌ ${name}`);
      console.error(error.message);
    }
  }

  console.log("\n=== TESTES DO REPOSITÓRIO DE FILAS ===\n");

  await check("Cria item de ingestão válido", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    const id = await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "ing-001" })
    );

    const stored = db.data.get(`ingestion_queue/${id}`);

    assert.equal(stored.status, "pending");
    assert.equal(stored.schemaVersion, 1);
    assert.ok(typeof stored.availableAt === "string");
    assert.ok(!Number.isNaN(Date.parse(stored.availableAt)));
  });

  await check("Cria item de classificação válido", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    const id = await repository.enqueue(
      "classification",
      classificationItem({ queueId: "class-001" })
    );

    const stored = db.data.get(`classification_queue/${id}`);

    assert.equal(stored.queueType, "classification");
    assert.equal(stored.eventId, "event-001");
  });

  await check("Rejeita item de ingestão inválido", async () => {
    const repository = createQueueRepository(new FakeFirestore());

    await assert.rejects(
      () => repository.enqueue("ingestion", {
        newsId: "news-001"
      }),
      /Item inválido/
    );
  });

  await check("Rejeita tipo de fila inválido", async () => {
    const repository = createQueueRepository(new FakeFirestore());

    await assert.rejects(
      () => repository.enqueue("invalida", {}),
      /Tipo de fila inválido/
    );
  });

  await check("Não duplica item com mesmo queueId", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    const item = ingestionItem({ queueId: "unique-001" });

    const first = await repository.enqueue("ingestion", item);
    const second = await repository.enqueue("ingestion", item);

    assert.equal(first, second);
    assert.equal(db.data.size, 1);
  });

  await check("Worker reivindica item pendente", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "claim-001" })
    );

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    assert.ok(claimed);
    assert.equal(claimed.status, "processing");
    assert.equal(claimed.leaseOwner, "worker-01");
    assert.ok(claimed.leaseToken);
    assert.ok(claimed.leaseExpiresAt);
    assert.equal(claimed.attempts, 1);
  });

  await check("Não reivindica novamente item em processamento", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "claim-002" })
    );

    await repository.claimNext("ingestion", "worker-01");

    const second = await repository.claimNext(
      "ingestion",
      "worker-02"
    );

    assert.equal(second, null);
  });

  await check("Conclui item com lease válido", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "complete-001" })
    );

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

    const stored = db.data.get(`ingestion_queue/${claimed.id}`);

    assert.equal(stored.status, "completed");
    assert.ok(stored.completedAt);
  });
  
  await check("Conclui ingestão e grava notícia em raw_news", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "raw-001" })
    );

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    const result = await repository.completeWithRaw(
      "ingestion",
      claimed.id,
      "worker-01",
      claimed.leaseToken
    );

    assert.equal(result.status, "completed");
    assert.equal(result.newsId, "news-001");
    assert.equal(result.rawCreated, true);

    const queue = db.data.get(`ingestion_queue/${claimed.id}`);
    const raw = db.data.get("raw_news/news-001");

    assert.equal(queue.status, "completed");
    assert.equal(raw.newsId, "news-001");
    assert.equal(raw.rawHash, "hash-001");
    assert.equal(raw.sourceId, "source-001");
    assert.equal(raw.raw.title, "Interdição de rodovia");
    assert.ok(raw.ingestedAt);
  });

  await check("Não duplica notícia existente com mesmo rawHash", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    db.data.set("raw_news/news-001", {
      newsId: "news-001",
      rawHash: "hash-001",
      raw: {
        title: "Notícia já existente"
      }
    });

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "raw-002" })
    );

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    const result = await repository.completeWithRaw(
      "ingestion",
      claimed.id,
      "worker-01",
      claimed.leaseToken
    );

    assert.equal(result.status, "completed");
    assert.equal(result.rawCreated, false);

    const raw = db.data.get("raw_news/news-001");

    assert.equal(raw.raw.title, "Notícia já existente");

    const queue = db.data.get(`ingestion_queue/${claimed.id}`);

    assert.equal(queue.status, "completed");
  });

  await check("Rejeita conflito de rawHash e mantém fila sem conclusão", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    db.data.set("raw_news/news-001", {
      newsId: "news-001",
      rawHash: "hash-diferente",
      raw: {
        title: "Outra versão da notícia"
      }
    });

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "raw-003" })
    );

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01"
    );

    await assert.rejects(
      () => repository.completeWithRaw(
        "ingestion",
        claimed.id,
        "worker-01",
        claimed.leaseToken
      ),
      /Conflito: raw_news já possui uma versão diferente/
    );

    const queue = db.data.get(`ingestion_queue/${claimed.id}`);

    assert.equal(queue.status, "processing");
    assert.equal(queue.leaseOwner, "worker-01");

    const raw = db.data.get("raw_news/news-001");

    assert.equal(raw.rawHash, "hash-diferente");
  });

  await check("Rejeita conclusão com worker incorreto", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "lease-001" })
    );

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

  await check("Falha temporária devolve item para pendente", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db, {
      random: () => 0.5
    });

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "retry-001" })
    );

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
  });

  await check("Move item para dead letter após limite", async () => {
    const db = new FakeFirestore();
    const repository = createQueueRepository(db);

    await repository.enqueue(
      "ingestion",
      ingestionItem({
        queueId: "dead-001",
        maxAttempts: 1
      })
    );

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

    const deadLetters = [...db.data.keys()].filter(
      key => key.startsWith("dead_letter_queue/")
    );

    assert.equal(deadLetters.length, 1);
  });

  await check("Recupera lease expirado", async () => {
    const db = new FakeFirestore();

    let clock = new Date("2026-12-30T20:00:00.000Z");

    const repository = createQueueRepository(db, {
      now: () => clock
    });

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "expired-001" })
    );

    const first = await repository.claimNext(
      "ingestion",
      "worker-01",
      1000
    );

    clock = new Date("2026-12-30T20:00:02.000Z");

    const recovered = await repository.recoverExpired("ingestion");

    assert.equal(recovered, true);

    const stored = db.data.get(`ingestion_queue/${first.id}`);

    assert.equal(stored.status, "pending");
    assert.equal(stored.leaseToken, null);
    assert.equal(stored.lastError, "lease_expired");
  });

  await check("Outro worker consegue assumir lease recuperado", async () => {
    const db = new FakeFirestore();

    let clock = new Date("2026-12-30T20:00:00.000Z");

    const repository = createQueueRepository(db, {
      now: () => clock
    });

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "reclaim-001" })
    );

    const first = await repository.claimNext(
      "ingestion",
      "worker-01",
      1000
    );

    clock = new Date("2026-12-30T20:00:02.000Z");

    const second = await repository.claimNext(
      "ingestion",
      "worker-02",
      1000
    );

    assert.ok(second);
    assert.equal(second.leaseOwner, "worker-02");
    assert.notEqual(second.leaseToken, first.leaseToken);
    assert.equal(second.attempts, 2);
  });

  await check("Worker antigo não conclui lease recuperado", async () => {
    const db = new FakeFirestore();

    let clock = new Date("2026-12-30T20:00:00.000Z");

    const repository = createQueueRepository(db, {
      now: () => clock
    });

    await repository.enqueue(
      "ingestion",
      ingestionItem({ queueId: "stale-001" })
    );

    const first = await repository.claimNext(
      "ingestion",
      "worker-01",
      1000
    );

    clock = new Date("2026-12-30T20:00:02.000Z");

    const second = await repository.claimNext(
      "ingestion",
      "worker-02",
      1000
    );

    await assert.rejects(
      () => repository.complete(
        "ingestion",
        first.id,
        "worker-01",
        first.leaseToken
      ),
      /Lease inválido/
    );

    assert.equal(second.leaseOwner, "worker-02");
  });

  await check("Lease expirado no limite vai para dead letter", async () => {
    const db = new FakeFirestore();

    let clock = new Date("2026-12-30T20:00:00.000Z");

    const repository = createQueueRepository(db, {
      now: () => clock
    });

    await repository.enqueue(
      "ingestion",
      ingestionItem({
        queueId: "expired-dead-001",
        maxAttempts: 1
      })
    );

    const claimed = await repository.claimNext(
      "ingestion",
      "worker-01",
      1000
    );

    clock = new Date("2026-12-30T20:00:02.000Z");

    const recovered = await repository.recoverExpired("ingestion");

    assert.equal(recovered, true);
    assert.equal(
      db.data.has(`ingestion_queue/${claimed.id}`),
      false
    );

    const deadLetters = [...db.data.entries()].filter(
      ([key]) => key.startsWith("dead_letter_queue/")
    );

    assert.equal(deadLetters.length, 1);
    assert.equal(
      deadLetters[0][1].reason,
      "lease_expired_max_attempts"
    );
  });

  await check("Rejeita lease menor que o mínimo", async () => {
    const repository = createQueueRepository(new FakeFirestore());

    await assert.rejects(
      () => repository.claimNext("ingestion", "worker-01", 500),
      /leaseMs/
    );
      await test("completeWithRaw enfileira em normalization_queue", async () => {
    // Este teste verifica que completeWithRaw cria item em normalization_queue
    // Adaptar ao fakeFirestore existente do seu test file
    const { createQueueRepository } = require("./queue_repository.cjs");
    const { QUEUE_COLLECTIONS } = require("./queue_contract.cjs");

    const fake = createFakeFirestore();
    const repository = createQueueRepository(fake.db, {
      now: () => new Date("2027-01-01T12:00:00.000Z")
    });

    const ingestionQueueId = await repository.enqueue("ingestion", {
      newsId: "news-1",
      sourceId: "source-1",
      sourceItemKey: "src-key-1",
      rawHash: "hash-1",
      raw: { title: "T", link: "https://x.com/1" }
    });

    const claimed = await repository.claimNext("ingestion", "w1", 60000);
    assert.ok(claimed);
    assert.strictEqual(claimed.id, ingestionQueueId);

    const completion = await repository.completeWithRaw(
      "ingestion",
      claimed.id,
      "w1",
      claimed.leaseToken
    );

    assert.strictEqual(completion.status, "completed");
    assert.ok(completion.normalizationQueueId);

    const normItem = fake.getDoc(
      QUEUE_COLLECTIONS.NORMALIZATION,
      completion.normalizationQueueId
    );
    assert.ok(normItem, "Item de normalization_queue foi criado");
    assert.strictEqual(normItem.queueType, "normalization");
    assert.strictEqual(normItem.newsId, "news-1");
    assert.strictEqual(normItem.rawHash, "hash-1");
    assert.strictEqual(normItem.status, "pending");
  });

  await test("completeWithNormalized grava em normalized_news e completa fila", async () => {
    const { createQueueRepository } = require("./queue_repository.cjs");
    const fake = createFakeFirestore();
    const repository = createQueueRepository(fake.db, {
      now: () => new Date("2027-01-01T12:00:00.000Z")
    });

    // Prepara fila de normalização diretamente
    const normQueueId = await repository.enqueue("normalization", {
      newsId: "news-2",
      rawNewsId: "news-2",
      sourceId: "source-2",
      rawHash: "hash-2"
    });

    const claimed = await repository.claimNext("normalization", "w2", 60000);
    assert.ok(claimed);
    assert.strictEqual(claimed.id, normQueueId);

    const normalizedResult = {
      newsId: "news-2",
      status: "normalized",
      document: {
        newsId: "news-2",
        sourceId: "source-2",
        rawHash: "hash-2",
        normalizerVersion: 1,
        normalizedAt: "2027-01-01T12:00:00.000Z",
        normalized: {
          title: "Título normalizado",
          summary: null,
          locationText: null,
          eventType: "clima",
          keywords: ["clima"],
          link: "https://x.com/2",
          sourceName: "Fonte",
          publishedAt: null
        }
      }
    };

    const completion = await repository.completeWithNormalized(
      "normalization",
      claimed.id,
      "w2",
      claimed.leaseToken,
      normalizedResult
    );

    assert.strictEqual(completion.status, "completed");
    assert.strictEqual(completion.normalizedCreated, true);
    assert.strictEqual(completion.normalizationStatus, "normalized");

    const savedDoc = fake.getDoc("normalized_news", "news-2");
    assert.ok(savedDoc, "Documento em normalized_news foi criado");
    assert.strictEqual(savedDoc.newsId, "news-2");
    assert.strictEqual(savedDoc.normalized.title, "Título normalizado");
  });

  await test("completeWithNormalized rejeita queueType errado", async () => {
    const { createQueueRepository } = require("./queue_repository.cjs");
    const fake = createFakeFirestore();
    const repository = createQueueRepository(fake.db);

    const fakeResult = {
      newsId: "news-x",
      status: "normalized",
      document: { newsId: "news-x" }
    };

    await assert.rejects(
      () => repository.completeWithNormalized(
        "ingestion",
        "fake-id",
        "w",
        "lease",
        fakeResult
      ),
      /aceita somente normalization/
    );
  });

  await test("claimNext funciona para normalization", async () => {
    const { createQueueRepository } = require("./queue_repository.cjs");
    const fake = createFakeFirestore();
    const repository = createQueueRepository(fake.db);

    await repository.enqueue("normalization", {
      newsId: "news-3",
      rawNewsId: "news-3",
      sourceId: "source-3",
      rawHash: "hash-3"
    });

    const claimed = await repository.claimNext("normalization", "w3", 60000);
    assert.ok(claimed);
    assert.strictEqual(claimed.queueType, "normalization");
    assert.strictEqual(claimed.newsId, "news-3");
  });

  await test("completeWithNormalized com status rejected não grava em normalized_news", async () => {
    const { createQueueRepository } = require("./queue_repository.cjs");
    const fake = createFakeFirestore();
    const repository = createQueueRepository(fake.db);

    const normQueueId = await repository.enqueue("normalization", {
      newsId: "news-4",
      rawNewsId: "news-4",
      sourceId: "source-4",
      rawHash: "hash-4"
    });

    const claimed = await repository.claimNext("normalization", "w4", 60000);

    const rejectedResult = {
      newsId: "news-4",
      status: "rejected",
      reason: "raw_news inválido"
    };

    const completion = await repository.completeWithNormalized(
      "normalization",
      claimed.id,
      "w4",
      claimed.leaseToken,
      rejectedResult
    );

    assert.strictEqual(completion.status, "completed");
    assert.strictEqual(completion.normalizedCreated, false);
    assert.strictEqual(completion.normalizationStatus, "rejected");

    // normalized_news NÃO deve ter o documento
    const savedDoc = fake.getDoc("normalized_news", "news-4");
    assert.strictEqual(savedDoc, null, "Documento rejected não deve ser gravado");
  });

  console.log("\n====================================");
  console.log(`RESULTADO W1-1B: ${passed}/${passed + failed}`);
  console.log(`Aprovados: ${passed}`);
  console.log(`Falhas: ${failed}`);
  console.log("====================================\n");

  if (failed > 0) {
    process.exitCode = 1;
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
