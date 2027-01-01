
"use strict";

const assert = require("node:assert/strict");

const {
  NORMALIZATION_STATUS
} = require("./normalizer_contract.cjs");

const {
  createNormalizationRepository
} = require("./normalization_repository.cjs");

class FakeFirestore {
  constructor() {
    this.data = new Map();
  }

  collection(name) {
    return new FakeCollection(this, name);
  }

  async runTransaction(callback) {
    const transaction = {
      get: async ref => {
        const collection = this.data.get(ref.collectionName);
        const value = collection ? collection.get(ref.id) : undefined;

        return {
          exists: value !== undefined,
          data: () => value ? structuredClone(value) : undefined
        };
      },

      create: (ref, value) => {
        if (!this.data.has(ref.collectionName)) {
          this.data.set(ref.collectionName, new Map());
        }

        const collection = this.data.get(ref.collectionName);

        if (collection.has(ref.id)) {
          throw new Error("Documento já existe.");
        }

        collection.set(ref.id, structuredClone(value));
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
      collectionName: this.name
    };
  }
}

function createResult(overrides = {}) {
  const document = {
    newsId: "news_test_001",
    sourceId: "source_test_001",
    rawHash: "hash_test_001",
    normalizerVersion: 1,
    normalizedAt: "2027-01-01T12:00:00.000Z",
    normalized: {
      title: "Acidente em rodovia",
      summary: "Informação operacional.",
      locationText: null,
      eventType: "acidente",
      keywords: ["acidente", "rodovia"],
      link: "https://example.com/noticia",
      sourceName: "Fonte de teste",
      publishedAt: "2027-01-01T10:00:00.000Z"
    }
  };

  return {
    newsId: document.newsId,
    status: NORMALIZATION_STATUS.NORMALIZED,
    document: {
      ...document,
      ...overrides.document
    },
    ...overrides.result
  };
}

let passed = 0;
let failed = 0;

async function test(name, callback) {
  try {
    await callback();
    passed++;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL ${name}`);
    console.error(error.message);
  }
}

async function runTests() {
  await test("Cria documento normalizado válido", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    const result = await repository.saveNormalized(createResult());

    assert.equal(result.created, true);
    assert.equal(result.newsId, "news_test_001");
    assert.equal(result.collection, "normalized_news");
  });

  await test("Grava documento usando newsId como identificador", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    await repository.saveNormalized(createResult());

    const stored = db.data
      .get("normalized_news")
      .get("news_test_001");

    assert.equal(stored.newsId, "news_test_001");
  });

  await test("Persiste o documento na coleção correta", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    await repository.saveNormalized(createResult());

    assert.ok(db.data.has("normalized_news"));
    assert.equal(db.data.size, 1);
  });

  await test("Não duplica documento com mesmo rawHash", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    await repository.saveNormalized(createResult());

    const second = await repository.saveNormalized(createResult());

    assert.equal(second.created, false);
    assert.equal(
      db.data.get("normalized_news").size,
      1
    );
  });

  await test("Rejeita conflito de rawHash", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    await repository.saveNormalized(createResult());

    const conflicting = createResult({
      document: {
        rawHash: "different_hash"
      }
    });

    await assert.rejects(
      () => repository.saveNormalized(conflicting),
      /rawHash/
    );
  });

  await test("Rejeita conflito de versão do normalizador", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    await repository.saveNormalized(createResult());

    const stored = db.data
      .get("normalized_news")
      .get("news_test_001");

    stored.normalizerVersion = 2;

    await assert.rejects(
      () => repository.saveNormalized(createResult()),
      /versão do normalizador/
    );
  });

  await test("Rejeita resultado inválido", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    const invalid = createResult({
      document: {
        normalized: {
          title: ""
        }
      }
    });

    await assert.rejects(
      () => repository.saveNormalized(invalid),
      /Resultado de normalização inválido/
    );
  });

  await test("Não persiste resultado rejeitado", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    const rejected = {
      newsId: "news_test_001",
      status: NORMALIZATION_STATUS.REJECTED,
      reason: "Documento inválido."
    };

    await assert.rejects(
      () => repository.saveNormalized(rejected),
      /Somente resultados normalizados/
    );

    assert.equal(db.data.size, 0);
  });

  await test("Não altera documento existente em reprocessamento", async () => {
    const db = new FakeFirestore();
    const repository = createNormalizationRepository(db);

    await repository.saveNormalized(createResult());

    const before = structuredClone(
      db.data.get("normalized_news").get("news_test_001")
    );

    await repository.saveNormalized(createResult());

    const after = db.data
      .get("normalized_news")
      .get("news_test_001");

    assert.deepEqual(after, before);
  });

  console.log("");
  console.log(`RESULTADO W2-3: ${passed} aprovados; ${failed} falharam.`);

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runTests().catch(error => {
  console.error("Erro inesperado nos testes:", error);
  process.exitCode = 1;
});
