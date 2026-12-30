
const { randomUUID } = require("node:crypto");

const QUEUE_COLLECTIONS = Object.freeze({
  ingestion: "ingestion_queue",
  classification: "classification_queue",
  deadLetter: "dead_letter_queue"
});

function getQueueCollection(queueType) {
  const collection = QUEUE_COLLECTIONS[queueType];

  if (!collection) {
    throw new Error(`Tipo de fila inválido: ${queueType}`);
  }

  return collection;
}

function assertLease(item, workerId, leaseToken) {
  if (
    item.status !== "processing" ||
    item.leaseOwner !== workerId ||
    item.leaseToken !== leaseToken
  ) {
    throw new Error("Lease inválido ou processamento não pertence ao worker.");
  }
}

function createQueueRepository(db, options = {}) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("Uma instância válida do Firestore é obrigatória.");
  }

  const random = options.random || Math.random;

  async function enqueue(queueType, item) {
    const collectionName = getQueueCollection(queueType);

    if (!item || typeof item !== "object") {
      throw new Error("Item inválido.");
    }

    const documentId = item.queueId || randomUUID();
    const ref = db.collection(collectionName).doc(documentId);

    await db.runTransaction(async transaction => {
      const existing = await transaction.get(ref);

      if (existing.exists) {
        return;
      }

      transaction.create(ref, {
        ...item,
        queueId: documentId,
        queueType,
        status: "pending",
        attempts: 0,
        createdAt: item.createdAt || new Date(),
        availableAt: item.availableAt || new Date(),
        updatedAt: new Date()
      });
    });

    return documentId;
  }

  async function claimNext(queueType, workerId, leaseMs = 120000) {
    const collectionName = getQueueCollection(queueType);

    if (!workerId || typeof workerId !== "string") {
      throw new Error("workerId obrigatório.");
    }

    if (!Number.isInteger(leaseMs) || leaseMs < 1000) {
      throw new Error("leaseMs precisa ser um inteiro de pelo menos 1000.");
    }

    const now = new Date();
    const leaseToken = randomUUID();
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);

    const collection = db.collection(collectionName);

    return db.runTransaction(async transaction => {
      const query = collection
        .where("status", "==", "pending")
        .where("availableAt", "<=", now)
        .orderBy("availableAt", "asc")
        .limit(1);

      const snapshot = await transaction.get(query);

      if (snapshot.empty) {
        return null;
      }

      const document = snapshot.docs[0];
      const item = document.data();

      transaction.update(document.ref, {
        status: "processing",
        leaseOwner: workerId,
        leaseToken,
        leaseExpiresAt,
        attempts: (item.attempts || 0) + 1,
        updatedAt: now
      });

      return {
        id: document.id,
        ...item,
        status: "processing",
        leaseOwner: workerId,
        leaseToken,
        leaseExpiresAt,
        attempts: (item.attempts || 0) + 1
      };
    });
  }

  async function complete(queueType, itemId, workerId, leaseToken) {
    const collectionName = getQueueCollection(queueType);
    const ref = db.collection(collectionName).doc(itemId);

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Item da fila não encontrado.");
      }

      const item = snapshot.data();
      assertLease(item, workerId, leaseToken);

      transaction.update(ref, {
        status: "completed",
        completedAt: new Date(),
        updatedAt: new Date(),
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
    options = {}
  ) {
    const collectionName = getQueueCollection(queueType);
    const ref = db.collection(collectionName).doc(itemId);

    const baseDelayMs = options.baseDelayMs || 30000;
    const maxDelayMs = options.maxDelayMs || 3600000;

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Item da fila não encontrado.");
      }

      const item = snapshot.data();
      assertLease(item, workerId, leaseToken);

      const attempts = item.attempts || 0;
      const maxAttempts = item.maxAttempts || 5;
      const now = new Date();

      if (attempts >= maxAttempts) {
        const deadLetterRef = db
          .collection(QUEUE_COLLECTIONS.deadLetter)
          .doc(randomUUID());

        transaction.create(deadLetterRef, {
          originalCollection: collectionName,
          originalId: itemId,
          originalItem: item,
          reason: reason || "max_attempts_exceeded",
          failedAt: now
        });

        transaction.delete(ref);

        return {
          status: "dead_letter",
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

      const availableAt = new Date(now.getTime() + delayMs);

      transaction.update(ref, {
        status: "pending",
        availableAt,
        updatedAt: now,
        lastError: reason || "unknown_error",
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null
      });

      return {
        status: "pending",
        attempts,
        availableAt
      };
    });
  }

  return Object.freeze({
    enqueue,
    claimNext,
    complete,
    fail
  });
}

module.exports = {
  QUEUE_COLLECTIONS,
  createQueueRepository
};
