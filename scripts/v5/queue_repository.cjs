
const { randomUUID } = require("node:crypto");

const {
  QUEUE_SCHEMA_VERSION,
  QUEUE_STATUS,
  QUEUE_COLLECTIONS,
  validateIngestionItem,
  validateClassificationItem,
  validateDeadLetterItem
} = require("./queue_contract.cjs");

const COLLECTIONS = Object.freeze({
  ingestion: QUEUE_COLLECTIONS.INGESTION,
  classification: QUEUE_COLLECTIONS.CLASSIFICATION,
  deadLetter: QUEUE_COLLECTIONS.DEAD_LETTER
});

function getCollectionName(queueType) {
  const name = COLLECTIONS[queueType];

  if (!name) {
    throw new Error(`Tipo de fila inválido: ${queueType}`);
  }

  return name;
}

function toISO(value) {
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new Error("Data inválida.");
  }

  return date.toISOString();
}

function validateItem(queueType, item) {
  const validator = queueType === "ingestion"
    ? validateIngestionItem
    : validateClassificationItem;

  const result = validator(item);

  if (!result.valid) {
    throw new Error(
      `Item inválido: ${result.errors.join(" | ")}`
    );
  }
}

function assertLease(item, workerId, leaseToken, currentTime = new Date()) {
  if (
    item.status !== QUEUE_STATUS.PROCESSING ||
    item.leaseOwner !== workerId ||
    item.leaseToken !== leaseToken
  ) {
    throw new Error("Lease inválido ou processamento não pertence ao worker.");
  }

if (Date.parse(item.leaseExpiresAt) <= currentTime.getTime()) {
    throw new Error("Lease expirado.");
  }
}

function createQueueRepository(db, options = {}) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("Uma instância válida do Firestore é obrigatória.");
  }

  const random = options.random || Math.random;
  const nowProvider = options.now || (() => new Date());

  function nowISO() {
    return toISO(nowProvider());
  }

  async function enqueue(queueType, item) {
    const collectionName = getCollectionName(queueType);

    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Item inválido.");
    }

    const now = nowISO();
    const documentId = item.queueId || randomUUID();

    const normalized = {
      ...item,
      schemaVersion: QUEUE_SCHEMA_VERSION,
      queueId: documentId,
      queueType,
      status: QUEUE_STATUS.PENDING,
      attempts: Number.isInteger(item.attempts) ? item.attempts : 0,
      maxAttempts: Number.isInteger(item.maxAttempts)
        ? item.maxAttempts
        : 5,
      availableAt: item.availableAt ? toISO(item.availableAt) : now,
      createdAt: item.createdAt ? toISO(item.createdAt) : now,
      updatedAt: now,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null
    };

    validateItem(queueType, normalized);

    const ref = db.collection(collectionName).doc(documentId);

    await db.runTransaction(async transaction => {
      const existing = await transaction.get(ref);

      if (existing.exists) {
        return;
      }

      transaction.create(ref, normalized);
    });

    return documentId;
  }

  async function recoverExpired(queueType) {
    const collectionName = getCollectionName(queueType);
    const now = nowISO();
    const collection = db.collection(collectionName);

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(
        collection.where("status", "==", QUEUE_STATUS.PROCESSING)
      );

      const expired = snapshot.docs
        .filter(document => {
          const item = document.data();

          return (
            item.leaseExpiresAt &&
            Date.parse(item.leaseExpiresAt) <= Date.parse(now)
          );
        })
        .sort((a, b) =>
          Date.parse(a.data().leaseExpiresAt) -
          Date.parse(b.data().leaseExpiresAt)
        );

      if (expired.length === 0) {
        return false;
      }

      const document = expired[0];
      const item = document.data();

      if (item.attempts >= item.maxAttempts) {
        const deadLetter = {
          originalCollection: collectionName,
          originalId: document.id,
          originalItem: item,
          reason: "lease_expired_max_attempts",
          failedAt: now
        };

        const validation = validateDeadLetterItem(deadLetter);

        if (!validation.valid) {
          throw new Error(
            `Dead letter inválida: ${validation.errors.join(" | ")}`
          );
        }

        const deadLetterRef = db
          .collection(COLLECTIONS.deadLetter)
          .doc(randomUUID());

        transaction.create(deadLetterRef, deadLetter);
        transaction.delete(document.ref);

        return true;
      }

      transaction.update(document.ref, {
        status: QUEUE_STATUS.PENDING,
        availableAt: now,
        updatedAt: now,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastError: "lease_expired"
      });

      return true;
    });
  }

  async function claimNext(queueType, workerId, leaseMs = 120000) {
    const collectionName = getCollectionName(queueType);

    if (!workerId || typeof workerId !== "string") {
      throw new Error("workerId obrigatório.");
    }

    if (!Number.isInteger(leaseMs) || leaseMs < 1000) {
      throw new Error("leaseMs precisa ser um inteiro de pelo menos 1000.");
    }

    // Recupera no máximo um lease expirado por chamada.
    await recoverExpired(queueType);

    const now = nowISO();
    const leaseToken = randomUUID();
    const leaseExpiresAt = toISO(
      new Date(Date.parse(now) + leaseMs)
    );

    const collection = db.collection(collectionName);

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(
        collection.where("status", "==", QUEUE_STATUS.PENDING)
      );

      const available = snapshot.docs
        .filter(document => {
          const item = document.data();

          return (
            item.availableAt &&
            Date.parse(item.availableAt) <= Date.parse(now)
          );
        })
        .sort((a, b) =>
          Date.parse(a.data().availableAt) -
          Date.parse(b.data().availableAt)
        );

      if (available.length === 0) {
        return null;
      }

      const document = available[0];
      const item = document.data();
      const attempts = (item.attempts || 0) + 1;

      const updated = {
        ...item,
        status: QUEUE_STATUS.PROCESSING,
        leaseOwner: workerId,
        leaseToken,
        leaseExpiresAt,
        attempts,
        updatedAt: now
      };

      validateItem(queueType, updated);

      transaction.update(document.ref, {
        status: QUEUE_STATUS.PROCESSING,
        leaseOwner: workerId,
        leaseToken,
        leaseExpiresAt,
        attempts,
        updatedAt: now
      });

      return {
        id: document.id,
        ...updated
      };
    });
  }

  
async function completeWithRaw(
  queueType,
  itemId,
  workerId,
  leaseToken
) {
  if (queueType !== "ingestion") {
    throw new Error(
      "completeWithRaw aceita somente ingestion."
    );
  }

  const collectionName = getCollectionName(queueType);
  const queueRef = db.collection(collectionName).doc(itemId);

  return db.runTransaction(async transaction => {
    const snapshot = await transaction.get(queueRef);

    if (!snapshot.exists) {
      throw new Error("Item da fila não encontrado.");
    }

    const item = snapshot.data();

    assertLease(
      item,
      workerId,
      leaseToken,
      nowProvider()
    );

    const validation = validateIngestionItem(item);

    if (!validation.valid) {
      throw new Error(
        `Ingestão inválida: ${validation.errors.join(" | ")}`
      );
    }

    const rawRef = db
      .collection("raw_news")
      .doc(item.newsId);

    const rawSnapshot = await transaction.get(rawRef);

    const rawDocument = {
      newsId: item.newsId,
      sourceId: item.sourceId,
      sourceItemKey: item.sourceItemKey,
      rawHash: item.rawHash,
      raw: item.raw,
      ingestionQueueId: item.queueId,
      schemaVersion: item.schemaVersion,
      ingestedAt: nowISO()
    };

    if (rawSnapshot.exists) {
      const existing = rawSnapshot.data();

      if (
        existing.newsId !== item.newsId ||
        existing.rawHash !== item.rawHash
      ) {
        throw new Error(
          "Conflito: raw_news já possui uma versão diferente desta notícia."
        );
      }
    } else {
      transaction.create(rawRef, rawDocument);
    }

    const completedAt = nowISO();

    const updated = {
      ...item,
      status: QUEUE_STATUS.COMPLETED,
      completedAt,
      updatedAt: completedAt,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null
    };

    validateItem(queueType, updated);

    transaction.update(queueRef, {
      status: QUEUE_STATUS.COMPLETED,
      completedAt,
      updatedAt: completedAt,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null
    });

    return {
      status: QUEUE_STATUS.COMPLETED,
      newsId: item.newsId,
      rawCreated: !rawSnapshot.exists
    };
  });
}


  async function complete(queueType, itemId, workerId, leaseToken) {
    const collectionName = getCollectionName(queueType);
    const ref = db.collection(collectionName).doc(itemId);

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Item da fila não encontrado.");
      }

      const item = snapshot.data();
     assertLease(item, workerId, leaseToken, nowProvider());

      const updated = {
        ...item,
        status: QUEUE_STATUS.COMPLETED,
        completedAt: nowISO(),
        updatedAt: nowISO(),
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null
      };

      validateItem(queueType, updated);

      transaction.update(ref, {
        status: QUEUE_STATUS.COMPLETED,
        completedAt: updated.completedAt,
        updatedAt: updated.updatedAt,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null
      });

      return true;
    });
  }

  async function fail(
    queueType,
    itemId,
    workerId,
    leaseToken,
    reason,
    config = {}
  ) {
    const collectionName = getCollectionName(queueType);
    const ref = db.collection(collectionName).doc(itemId);

    const baseDelayMs = config.baseDelayMs || 30000;
    const maxDelayMs = config.maxDelayMs || 3600000;

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Item da fila não encontrado.");
      }

      const item = snapshot.data();
      assertLease(item, workerId, leaseToken, nowProvider());

      const now = nowISO();
      const attempts = item.attempts || 0;
      const maxAttempts = item.maxAttempts || 5;

      if (attempts >= maxAttempts) {
        const deadLetter = {
          originalCollection: collectionName,
          originalId: itemId,
          originalItem: item,
          reason: reason || "max_attempts_exceeded",
          failedAt: now
        };

        const validation = validateDeadLetterItem(deadLetter);

        if (!validation.valid) {
          throw new Error(
            `Dead letter inválida: ${validation.errors.join(" | ")}`
          );
        }

        const deadLetterRef = db
          .collection(COLLECTIONS.deadLetter)
          .doc(randomUUID());

        transaction.create(deadLetterRef, deadLetter);
        transaction.delete(ref);

        return {
          status: QUEUE_STATUS.DEAD_LETTER,
          attempts
        };
      }

      const exponentialDelay = Math.min(
        baseDelayMs * Math.pow(2, Math.max(0, attempts - 1)),
        maxDelayMs
      );

      const jitter = 0.5 + random();
      const delayMs = Math.min(
        Math.round(exponentialDelay * jitter),
        maxDelayMs
      );

      const availableAt = toISO(
        new Date(Date.parse(now) + delayMs)
      );

      transaction.update(ref, {
        status: QUEUE_STATUS.PENDING,
        availableAt,
        updatedAt: now,
        lastError: reason || "unknown_error",
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null
      });

      return {
        status: QUEUE_STATUS.PENDING,
        attempts,
        availableAt
      };
    });
  }

  return Object.freeze({
  enqueue,
  claimNext,
  complete,
  completeWithRaw,
  fail,
  recoverExpired
});
}

module.exports = {
  createQueueRepository
};
