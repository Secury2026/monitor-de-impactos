const QUEUE_SCHEMA_VERSION = 1;

const QUEUE_STATUS = Object.freeze({
  PENDING: "pending",
  PROCESSING: "processing",
  COMPLETED: "completed",
  DEAD_LETTER: "dead_letter"
});

const QUEUE_COLLECTIONS = Object.freeze({
  INGESTION: "ingestion_queue",
  NORMALIZATION: "normalization_queue",
  CLASSIFICATION: "classification_queue",
  DEAD_LETTER: "dead_letter_queue"
});

const VALID_QUEUE_TYPES = ["ingestion", "normalization", "classification"];

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) {
    return false;
  }

  return !Number.isNaN(Date.parse(value));
}

function validateCommon(item) {
  const errors = [];

  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return ["Item precisa ser um objeto."];
  }

  if (item.schemaVersion !== QUEUE_SCHEMA_VERSION) {
    errors.push("schemaVersion inválido.");
  }

  if (!VALID_QUEUE_TYPES.includes(item.queueType)) {
    errors.push("queueType inválido.");
  }

  if (!Object.values(QUEUE_STATUS).includes(item.status)) {
    errors.push("status inválido.");
  }

  if (!Number.isInteger(item.attempts) || item.attempts < 0) {
    errors.push("attempts precisa ser inteiro >= 0.");
  }

  if (!Number.isInteger(item.maxAttempts) || item.maxAttempts < 1) {
    errors.push("maxAttempts precisa ser inteiro >= 1.");
  }

  if (
    Number.isInteger(item.attempts) &&
    Number.isInteger(item.maxAttempts) &&
    item.attempts > item.maxAttempts
  ) {
    errors.push("attempts não pode superar maxAttempts.");
  }

  for (const field of ["availableAt", "createdAt", "updatedAt"]) {
    if (!isValidTimestamp(item[field])) {
      errors.push(`${field} precisa ser uma data ISO válida.`);
    }
  }

  if (item.status === QUEUE_STATUS.PROCESSING) {
    for (const field of ["leaseOwner", "leaseToken"]) {
      if (!isNonEmptyString(item[field])) {
        errors.push(`${field} é obrigatório durante processing.`);
      }
    }

    if (!isValidTimestamp(item.leaseExpiresAt)) {
      errors.push("leaseExpiresAt inválido durante processing.");
    }
  }

  if (item.status === QUEUE_STATUS.COMPLETED) {
    if (!isValidTimestamp(item.completedAt)) {
      errors.push("completedAt é obrigatório para completed.");
    }
  }

  return errors;
}

function validateIngestionItem(item) {
  const errors = validateCommon(item);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  if (item.queueType !== "ingestion") {
    errors.push("queueType precisa ser ingestion.");
  }

  for (const field of ["newsId", "sourceId", "sourceItemKey", "rawHash"]) {
    if (!isNonEmptyString(item[field])) {
      errors.push(`${field} é obrigatório.`);
    }
  }

  if (!item.raw || typeof item.raw !== "object") {
    errors.push("raw precisa ser um objeto.");
  } else {
    if (!isNonEmptyString(item.raw.title)) {
      errors.push("raw.title é obrigatório.");
    }

    if (!isNonEmptyString(item.raw.link)) {
      errors.push("raw.link é obrigatório.");
    }
  }

  return { valid: errors.length === 0, errors };
}

function validateNormalizationItem(item) {
  const errors = validateCommon(item);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  if (item.queueType !== "normalization") {
    errors.push("queueType precisa ser normalization.");
  }

  for (const field of ["newsId", "rawNewsId", "sourceId", "rawHash"]) {
    if (!isNonEmptyString(item[field])) {
      errors.push(`${field} é obrigatório.`);
    }
  }

  return { valid: errors.length === 0, errors };
}

function validateClassificationItem(item) {
  const errors = validateCommon(item);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  if (item.queueType !== "classification") {
    errors.push("queueType precisa ser classification.");
  }

  if (!isNonEmptyString(item.eventId)) {
    errors.push("eventId é obrigatório.");
  }

  if (
    !Array.isArray(item.newsIds) ||
    item.newsIds.length === 0 ||
    !item.newsIds.every(isNonEmptyString)
  ) {
    errors.push("newsIds precisa ser uma lista não vazia de IDs.");
  }

  return { valid: errors.length === 0, errors };
}

function validateDeadLetterItem(item) {
  const errors = [];

  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return { valid: false, errors: ["Item precisa ser um objeto."] };
  }

  for (const field of [
    "originalCollection",
    "originalId",
    "reason"
  ]) {
    if (!isNonEmptyString(item[field])) {
      errors.push(`${field} é obrigatório.`);
    }
  }

  if (!isValidTimestamp(item.failedAt)) {
    errors.push("failedAt precisa ser uma data ISO válida.");
  }

  if (
    !item.originalItem ||
    typeof item.originalItem !== "object" ||
    Array.isArray(item.originalItem)
  ) {
    errors.push("originalItem precisa preservar o item original.");
  }

  return { valid: errors.length === 0, errors };
}

module.exports = {
  QUEUE_SCHEMA_VERSION,
  QUEUE_STATUS,
  QUEUE_COLLECTIONS,
  validateCommon,
  validateIngestionItem,
  validateNormalizationItem,
  validateClassificationItem,
  validateDeadLetterItem
};
