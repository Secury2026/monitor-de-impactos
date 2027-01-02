
const assert = require("node:assert/strict");

const {
  QUEUE_SCHEMA_VERSION,
  QUEUE_STATUS,
  validateIngestionItem,
   validateNormalizationItem,
  validateClassificationItem,
  validateDeadLetterItem
} = require("./queue_contract.cjs");

const now = "2026-12-30T20:00:00.000Z";

function baseItem(queueType, status = QUEUE_STATUS.PENDING) {
  return {
    schemaVersion: QUEUE_SCHEMA_VERSION,
    queueType,
    status,
    attempts: 0,
    maxAttempts: 5,
    availableAt: now,
    createdAt: now,
    updatedAt: now
  };
}

function ingestionItem() {
  return {
    ...baseItem("ingestion"),
    newsId: "news_001",
    sourceId: "source_001",
    sourceItemKey: "source_item_001",
    rawHash: "hash_001",
    raw: {
      title: "Interdição de rodovia",
      link: "https://example.com/noticia"
    }
  };
}

function classificationItem() {
  return {
    ...baseItem("classification"),
    eventId: "event_001",
    newsIds: ["news_001", "news_002"]
  };
}

const tests = [
  {
    name: "Ingestion válido",
    run: () => assert.equal(validateIngestionItem(ingestionItem()).valid, true)
  },
  {
    name: "Ingestion sem newsId",
    run: () => {
      const item = ingestionItem();
      delete item.newsId;
      assert.equal(validateIngestionItem(item).valid, false);
    }
  },
  {
    name: "Ingestion sem raw.title",
    run: () => {
      const item = ingestionItem();
      delete item.raw.title;
      assert.equal(validateIngestionItem(item).valid, false);
    }
  },
  {
    name: "Ingestion com queueType incorreto",
    run: () => {
      const item = ingestionItem();
      item.queueType = "classification";
      assert.equal(validateIngestionItem(item).valid, false);
    }
  },
  {
    name: "Classification válido",
    run: () => assert.equal(validateClassificationItem(classificationItem()).valid, true)
  },
  {
    name: "Classification sem eventId",
    run: () => {
      const item = classificationItem();
      delete item.eventId;
      assert.equal(validateClassificationItem(item).valid, false);
    }
  },
  {
    name: "Classification sem newsIds",
    run: () => {
      const item = classificationItem();
      item.newsIds = [];
      assert.equal(validateClassificationItem(item).valid, false);
    }
  },
  {
    name: "Processing exige lease",
    run: () => {
      const item = {
        ...ingestionItem(),
        status: QUEUE_STATUS.PROCESSING
      };
      assert.equal(validateIngestionItem(item).valid, false);
    }
  },
  {
    name: "Processing com lease válido",
    run: () => {
      const item = {
        ...ingestionItem(),
        status: QUEUE_STATUS.PROCESSING,
        leaseOwner: "worker_01",
        leaseToken: "token_001",
        leaseExpiresAt: "2026-12-30T20:05:00.000Z"
      };
      assert.equal(validateIngestionItem(item).valid, true);
    }
  },
  {
    name: "Completed exige completedAt",
    run: () => {
      const item = {
        ...ingestionItem(),
        status: QUEUE_STATUS.COMPLETED
      };
      assert.equal(validateIngestionItem(item).valid, false);
    }
  },
  {
    name: "Completed com completedAt válido",
    run: () => {
      const item = {
        ...ingestionItem(),
        status: QUEUE_STATUS.COMPLETED,
        completedAt: now
      };
      assert.equal(validateIngestionItem(item).valid, true);
    }
  },
  {
    name: "Dead letter válido e preserva item original",
    run: () => {
      const item = {
        originalCollection: "ingestion_queue",
        originalId: "news_001",
        reason: "max_attempts_exceeded",
        failedAt: now,
        originalItem: ingestionItem()
      };
      assert.equal(validateDeadLetterItem(item).valid, true);
    }
  },
  {
  name: "validateNormalizationItem válido",
  run: () => {
    const item = {
      schemaVersion: 1,
      queueType: "normalization",
      status: "pending",
      attempts: 0,
      maxAttempts: 5,
      availableAt: now,
      createdAt: now,
      updatedAt: now,
      newsId: "news_001",
      rawNewsId: "news_001",
      sourceId: "source_001",
      rawHash: "hash_001"
    };
    assert.equal(validateNormalizationItem(item).valid, true);
  }
},
{
  name: "validateNormalizationItem rejeita queueType errado",
  run: () => {
    const item = {
      schemaVersion: 1,
      queueType: "ingestion",
      status: "pending",
      attempts: 0,
      maxAttempts: 5,
      availableAt: now,
      createdAt: now,
      updatedAt: now,
      newsId: "news_001",
      rawNewsId: "news_001",
      sourceId: "source_001",
      rawHash: "hash_001"
    };
    assert.equal(validateNormalizationItem(item).valid, false);
  }
},
{
  name: "validateNormalizationItem rejeita campos faltando",
  run: () => {
    const item = {
      schemaVersion: 1,
      queueType: "normalization",
      status: "pending",
      attempts: 0,
      maxAttempts: 5,
      availableAt: now,
      createdAt: now,
      updatedAt: now
    };
    assert.equal(validateNormalizationItem(item).valid, false);
  }
}
];

let passed = 0;

for (const test of tests) {
  try {
    test.run();
    passed++;
    console.log(`✅ ${test.name}`);
  } catch (error) {
    console.error(`❌ ${test.name}`);
    console.error(error.message);
    process.exitCode = 1;
  }
}

console.log(`\nResultado W1-1A: ${passed}/${tests.length} testes aprovados.`);
