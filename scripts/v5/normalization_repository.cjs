
"use strict";

const {
  NORMALIZATION_STATUS,
  validateNormalizationResult
} = require("./normalizer_contract.cjs");

const NORMALIZED_COLLECTION = "normalized_news";

function createNormalizationRepository(db) {
  if (!db || typeof db.collection !== "function") {
    throw new Error("Uma instância válida do Firestore é obrigatória.");
  }

  async function saveNormalized(result) {
    const validation = validateNormalizationResult(result);

    if (!validation.valid) {
      throw new Error(
        `Resultado de normalização inválido: ${validation.errors.join(" | ")}`
      );
    }

    if (result.status !== NORMALIZATION_STATUS.NORMALIZED) {
      throw new Error(
        "Somente resultados normalizados podem ser persistidos."
      );
    }

    const document = result.document;
    const ref = db
      .collection(NORMALIZED_COLLECTION)
      .doc(result.newsId);

    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (snapshot.exists) {
        const existing = snapshot.data();

        if (
          existing.newsId !== document.newsId ||
          existing.rawHash !== document.rawHash
        ) {
          throw new Error(
            "Conflito: já existe um documento normalizado com outro rawHash."
          );
        }

        if (
          existing.normalizerVersion !== document.normalizerVersion
        ) {
          throw new Error(
            "Conflito: versão do normalizador diferente da versão persistida."
          );
        }

        return {
          created: false,
          newsId: result.newsId,
          collection: NORMALIZED_COLLECTION
        };
      }

      transaction.create(ref, document);

      return {
        created: true,
        newsId: result.newsId,
        collection: NORMALIZED_COLLECTION
      };
    });
  }

  return Object.freeze({
    saveNormalized
  });
}

module.exports = {
  createNormalizationRepository
};
