"use strict";

const assert = require("node:assert");

const {
  processNormalizationBatch,
  createWorkerId
} = require("./worker_normalizer.cjs");

function makeFakeRepository(options = {}) {
  const claims = options.claims || [];
  const completions = [];
  const failures = [];
  let claimIndex = 0;

  return {
    async claimNext(queueType, workerId, leaseMs) {
      if (claimIndex >= claims.length) {
        return null;
      }
      const item = claims[claimIndex++];
      return { ...item, queueType };
    },
    async completeWithNormalized(queueType, itemId, workerId, leaseToken, result) {
      completions.push({ queueType, itemId, workerId, leaseToken, result });
      return {
        status: "completed",
        newsId: result.newsId,
        normalizedCreated: true,
        normalizationStatus: result.status
      };
    },
    async fail(queueType, itemId, workerId, leaseToken, reason) {
      failures.push({ queueType, itemId, workerId, leaseToken, reason });
      return { status: "pending", attempts: 1 };
    },
    _completions: completions,
    _failures: failures
  };
}

function makeFakeDb(rawDocs = {}) {
  return {
    collection(name) {
      if (name !== "raw_news") {
        throw new Error(`Coleção inesperada no fake: ${name}`);
      }
      return {
        doc(id) {
          return {
            async get() {
              if (rawDocs[id]) {
                return {
                  exists: true,
                  data: () => rawDocs[id]
                };
              }
              return { exists: false };
            }
          };
        }
      };
    }
  };
}

function makeRawDoc(overrides = {}) {
  return {
    newsId: overrides.newsId || "news-1",
    sourceId: overrides.sourceId || "source-1",
    rawHash: overrides.rawHash || "hash-1",
    raw: {
      title: overrides.title || "Título de teste",
      summary: overrides.summary || "Resumo de teste com informação",
      link: "https://example.com/news-1",
      sourceName: "Fonte Teste",
      publishedAt: "2027-01-01T00:00:00.000Z"
    }
  };
}

async function run() {
  console.log("Testes do worker_normalizer");

  let passed = 0;
  const failures = [];

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`✅ ${name}`);
    } catch (error) {
      failures.push({ name, error });
      console.error(`❌ ${name}: ${error.message}`);
    }
  }

  await test("createWorkerId retorna prefixo normalizer-worker", async () => {
    process.env.GITHUB_RUN_ID = "12345";
    process.env.GITHUB_RUN_ATTEMPT = "2";
    const id = createWorkerId();
    assert.strictEqual(id, "normalizer-worker-12345-2");
  });

  await test("processa lote vazio sem erro", async () => {
    const repository = makeFakeRepository();
    const db = makeFakeDb();
    const result = await processNormalizationBatch({
      repository,
      db,
      workerId: "w1",
      batchSize: 2
    });
    assert.strictEqual(result.claimed, 0);
    assert.strictEqual(result.completed, 0);
    assert.strictEqual(result.empty, true);
  });

  await test("normaliza 1 item com sucesso", async () => {
    const rawDoc = makeRawDoc({ newsId: "news-1" });
    const repository = makeFakeRepository({
      claims: [{
        id: "item-1",
        newsId: "news-1",
        rawNewsId: "news-1",
        sourceId: "source-1",
        rawHash: "hash-1",
        attempts: 1,
        maxAttempts: 5,
        leaseToken: "lease-1",
        status: "processing",
        queueType: "normalization",
        leaseOwner: "w1",
        leaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
        availableAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        schemaVersion: 1
      }]
    });
    const db = makeFakeDb({ "news-1": rawDoc });

    const result = await processNormalizationBatch({
      repository,
      db,
      workerId: "w1",
      batchSize: 2
    });

    assert.strictEqual(result.claimed, 1);
    assert.strictEqual(result.completed, 1);
    assert.strictEqual(repository._completions.length, 1);
    assert.strictEqual(repository._completions[0].result.status, "normalized");
  });

  await test("rejeita item com raw_news inválido", async () => {
    const rawDoc = { newsId: "news-1" }; // faltam campos obrigatórios
    const repository = makeFakeRepository({
      claims: [{
        id: "item-1",
        newsId: "news-1",
        rawNewsId: "news-1",
        sourceId: "source-1",
        rawHash: "hash-1",
        attempts: 1,
        maxAttempts: 5,
        leaseToken: "lease-1",
        status: "processing",
        queueType: "normalization",
        leaseOwner: "w1",
        leaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
        availableAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        schemaVersion: 1
      }]
    });
    const db = makeFakeDb({ "news-1": rawDoc });

    const result = await processNormalizationBatch({
      repository,
      db,
      workerId: "w1",
      batchSize: 1
    });

    assert.strictEqual(result.claimed, 1);
    assert.strictEqual(result.rejected, 1);
    assert.strictEqual(repository._completions.length, 1);
    assert.strictEqual(repository._completions[0].result.status, "rejected");
  });

  await test("falha quando raw_news não existe e registra fail", async () => {
    const repository = makeFakeRepository({
      claims: [{
        id: "item-1",
        newsId: "news-1",
        rawNewsId: "news-1",
        sourceId: "source-1",
        rawHash: "hash-1",
        attempts: 1,
        maxAttempts: 5,
        leaseToken: "lease-1",
        status: "processing",
        queueType: "normalization",
        leaseOwner: "w1",
        leaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
        availableAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        schemaVersion: 1
      }]
    });
    const db = makeFakeDb({}); // raw_news vazio

    const result = await processNormalizationBatch({
      repository,
      db,
      workerId: "w1",
      batchSize: 1
    });

    assert.strictEqual(result.claimed, 1);
    assert.strictEqual(result.failed, 1);
    assert.strictEqual(repository._failures.length, 1);
  });

  await test("rejeita lote > 50", async () => {
    const repository = makeFakeRepository();
    const db = makeFakeDb();
    await assert.rejects(
      () => processNormalizationBatch({
        repository, db, workerId: "w1", batchSize: 51
      }),
      /batchSize precisa estar entre 1 e 50/
    );
  });

  await test("rejeita sem repository", async () => {
    const db = makeFakeDb();
    await assert.rejects(
      () => processNormalizationBatch({ db, workerId: "w1" }),
      /Queue repository obrigatório/
    );
  });

  await test("rejeita sem db", async () => {
    const repository = makeFakeRepository();
    await assert.rejects(
      () => processNormalizationBatch({ repository, workerId: "w1" }),
      /Firestore db obrigatório/
    );
  });

  await test("rejeita sem workerId", async () => {
    const repository = makeFakeRepository();
    const db = makeFakeDb();
    await assert.rejects(
      () => processNormalizationBatch({ repository, db }),
      /Worker ID obrigatório/
    );
  });

  await test("rejeita item com validação inválida e chama fail", async () => {
    const repository = makeFakeRepository({
      claims: [{
        id: "item-1",
        // faltam newsId, rawNewsId, sourceId, rawHash
        attempts: 1,
        maxAttempts: 5,
        leaseToken: "lease-1",
        status: "processing",
        queueType: "normalization",
        leaseOwner: "w1",
        leaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
        availableAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        schemaVersion: 1
      }]
    });
    const db = makeFakeDb();

    const result = await processNormalizationBatch({
      repository,
      db,
      workerId: "w1",
      batchSize: 1
    });

    assert.strictEqual(result.claimed, 1);
    assert.strictEqual(result.failed, 1);
    assert.strictEqual(repository._failures.length, 1);
    assert.ok(repository._failures[0].reason.includes("Validação"));
  });

  console.log(`\nResultado: ${passed}/${passed + failures.length}`);
  if (failures.length > 0) {
    failures.forEach(f => {
      console.error(`\n--- ${f.name} ---`);
      console.error(f.error.stack || f.error.message);
    });
    process.exit(1);
  }
}

run().catch(err => {
  console.error("Erro fatal:", err);
  process.exit(1);
});
