"use strict";

const NORMALIZER_SCHEMA_VERSION = 1;

const NORMALIZATION_STATUS = Object.freeze({
  PENDING: "pending",
  NORMALIZED: "normalized",
  REJECTED: "rejected"
});

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isOptionalString(value) {
  return value === undefined ||
    value === null ||
    typeof value === "string";
}

function isValidDateString(value) {
  if (value === undefined || value === null || value === "") {
    return true;
  }

  return typeof value === "string" &&
    !Number.isNaN(Date.parse(value));
}

function validateRawNewsDocument(document) {
  const errors = [];

  if (!document || typeof document !== "object" || Array.isArray(document)) {
    return {
      valid: false,
      errors: ["Documento raw_news inválido."]
    };
  }

const requiredFields = [
  "newsId",
  "sourceId",
  "rawHash",
  "normalizedAt"
];

for (const field of requiredFields) {
  if (!isNonEmptyString(document[field])) {
    errors.push(`Campo obrigatório inválido: ${field}`);
  }
}

if (
  !Number.isInteger(document.normalizerVersion) ||
  document.normalizerVersion !== NORMALIZER_SCHEMA_VERSION
) {
  errors.push("Versão do normalizador incompatível.");
}

  if (!document.raw || typeof document.raw !== "object" ||
      Array.isArray(document.raw)) {
    errors.push("Campo raw ausente ou inválido.");
  } else {
    if (!isNonEmptyString(document.raw.title)) {
      errors.push("Campo obrigatório inválido: raw.title");
    }

    if (!isOptionalString(document.raw.link)) {
      errors.push("Campo raw.link deve ser texto.");
    }

    if (!isOptionalString(document.raw.summary)) {
      errors.push("Campo raw.summary deve ser texto.");
    }

    if (!isOptionalString(document.raw.sourceName)) {
      errors.push("Campo raw.sourceName deve ser texto.");
    }

    if (!isValidDateString(document.raw.publishedAt)) {
      errors.push("Campo raw.publishedAt contém uma data inválida.");
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

function validateNormalizedNewsDocument(document) {
  const errors = [];

  if (!document || typeof document !== "object" || Array.isArray(document)) {
    return {
      valid: false,
      errors: ["Documento normalizado inválido."]
    };
  }

  const requiredFields = [
    "newsId",
    "sourceId",
    "rawHash",
    "normalizerVersion",
    "normalizedAt"
  ];

  for (const field of requiredFields) {
    if (!isNonEmptyString(document[field])) {
      errors.push(`Campo obrigatório inválido: ${field}`);
    }
  }

  if (document.normalizerVersion !== NORMALIZER_SCHEMA_VERSION) {
    errors.push("Versão do normalizador incompatível.");
  }

  if (!isValidDateString(document.normalizedAt) ||
      !isNonEmptyString(document.normalizedAt)) {
    errors.push("normalizedAt deve conter uma data válida.");
  }

  if (!document.normalized ||
      typeof document.normalized !== "object" ||
      Array.isArray(document.normalized)) {
    errors.push("Campo normalized ausente ou inválido.");
  } else {
    if (!isNonEmptyString(document.normalized.title)) {
      errors.push("Campo normalized.title é obrigatório.");
    }

    if (!isOptionalString(document.normalized.summary)) {
      errors.push("Campo normalized.summary deve ser texto.");
    }

    if (!isOptionalString(document.normalized.locationText)) {
      errors.push("Campo normalized.locationText deve ser texto.");
    }

    if (!isOptionalString(document.normalized.eventType)) {
      errors.push("Campo normalized.eventType deve ser texto.");
    }

    if (!Array.isArray(document.normalized.keywords)) {
      errors.push("Campo normalized.keywords deve ser uma lista.");
    } else if (
      !document.normalized.keywords.every(isNonEmptyString)
    ) {
      errors.push("Todos os keywords devem ser textos não vazios.");
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

function validateNormalizationResult(result) {
  const errors = [];

  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return {
      valid: false,
      errors: ["Resultado de normalização inválido."]
    };
  }

  if (!isNonEmptyString(result.newsId)) {
    errors.push("newsId é obrigatório.");
  }

  if (!isNonEmptyString(result.status)) {
    errors.push("status é obrigatório.");
  } else if (
    !Object.values(NORMALIZATION_STATUS).includes(result.status)
  ) {
    errors.push("status de normalização desconhecido.");
  }

  if (result.status === NORMALIZATION_STATUS.NORMALIZED) {
    const validation = validateNormalizedNewsDocument(result.document);

    if (!validation.valid) {
      errors.push(...validation.errors);
    }

    if (
      result.document &&
      result.document.newsId !== result.newsId
    ) {
      errors.push("newsId do resultado não corresponde ao documento.");
    }
  }

  if (
    result.status === NORMALIZATION_STATUS.REJECTED &&
    !isNonEmptyString(result.reason)
  ) {
    errors.push("Resultados rejeitados precisam informar reason.");
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

module.exports = {
  NORMALIZER_SCHEMA_VERSION,
  NORMALIZATION_STATUS,
  validateRawNewsDocument,
  validateNormalizedNewsDocument,
  validateNormalizationResult
};
