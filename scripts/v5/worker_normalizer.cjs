const { initializeApp, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const {
  createQueueRepository
} = require("./queue_repository.cjs");

const {
  validateNormalizationItem
} = require("./queue_contract.cjs");

const {
  normalizeRawNewsDocument
} = require("./normalizer.cjs");

const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_LEASE_MS = 120000;

function createWorkerId() {
  const runId = process.env.GITHUB_RUN_ID || "manual";
  const attempt = process.env.GITHUB_RUN_ATTEMPT || "1";

  return `normalizer-worker-${runId}-${attempt}`;
}

async function processNormalizationBatch(options = {}) {
  const {
    repository,
    db,
    workerId,
    batchSize = DEFAULT_BATCH_SIZE,
    leaseMs = DEFAULT_LEASE_MS
  } = options;

  if (!repository) {
    throw new Error("Queue repository obrigatório.");
  }

  if (!db) {
    throw new Error("Firestore db obrigatório.");
  }

  if (!workerId) {
    throw new Error("Worker ID obrigatório.");
  }

  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    throw new Error("batchSize precisa estar entre 1 e 50.");
  }

  const result = {
    claimed: 0,
    completed: 0,
    rejected: 0,
    failed: 0,
    empty: false
  };

  console.log("======================================");
  console.log("V5.0 — WORKER DE NORMALIZAÇÃO");
  console.log(`Worker: ${workerId}`);
  console.log(`Lote máximo: ${batchSize}`);
  console.log("======================================");

  for (let index = 0; index < batchSize; index++) {
    let item = null;

    try {
      item = await repository.claimNext(
        "normalization",
        workerId,
        leaseMs
      );

      if (!item) {
        result.empty = result.claimed === 0;
        console.log("📭 Nenhum item pendente disponível.");
        break;
      }

      result.claimed++;

      console.log(`📥 Item reservado: ${item.id}`);
      console.log(`   Tentativa: ${item.attempts}/${item.maxAttempts}`);

      const validation = validateNormalizationItem(item);

      if (!validation.valid) {
        throw new Error(
          `Validação inválida: ${validation.errors.join(" | ")}`
        );
      }

      const rawRef = db.collection("raw_news").doc(item.rawNewsId);
      const rawSnapshot = await rawRef.get();

      if (!rawSnapshot.exists) {
        throw new Error(
          `raw_news não encontrado: ${item.rawNewsId}`
        );
      }

      const rawDoc = rawSnapshot.data();

      console.log(`📄 raw_news carregado: ${item.rawNewsId}`);

      const normalizedResult = normalizeRawNewsDocument(rawDoc);

      console.log(
        `📝 Resultado normalização: status=${normalizedResult.status}`
      );

      if (normalizedResult.status === "rejected") {
        console.log(
          `⚠️ Rejeitado: ${normalizedResult.reason}`
        );
        if (normalizedResult.errors && normalizedResult.errors.length > 0) {
          console.log(
            `   Erros: ${normalizedResult.errors.join(" | ")}`
          );
        }
      }

      const completion = await repository.completeWithNormalized(
        "normalization",
        item.id,
        workerId,
        item.leaseToken,
        normalizedResult
      );

      console.log(
        `✅ Normalização concluída: ${completion.newsId} (status=${completion.normalizationStatus})`
      );

      if (completion.normalizationStatus === "normalized") {
        result.completed++;
      } else {
        result.rejected++;
      }

    } catch (error) {
      result.failed++;

      console.error(
        `❌ Falha no processamento: ${error.message}`
      );

      if (item && item.id && item.leaseToken) {
        try {
          const failure = await repository.fail(
            "normalization",
            item.id,
            workerId,
            item.leaseToken,
            error.message
          );

          console.log(
            `↪️ Resultado da tentativa: ${failure.status}`
          );

        } catch (failureError) {
          console.error(
            `❌ Não foi possível registrar a falha: ${failureError.message}`
          );
        }
      } else {
        throw error;
      }
    }
  }

  console.log("======================================");
  console.log("RESUMO DA EXECUÇÃO");
  console.log(`Reservados: ${result.claimed}`);
  console.log(`Normalizados: ${result.completed}`);
  console.log(`Rejeitados: ${result.rejected}`);
  console.log(`Falhas: ${result.failed}`);
  console.log("======================================");

  return result;
}

async function main() {
  if (getApps().length === 0) {
    initializeApp();
  }

  const db = getFirestore();
  const repository = createQueueRepository(db);

  const workerId = createWorkerId();

  const batchSize = Number(
    process.env.NORMALIZATION_BATCH_SIZE || DEFAULT_BATCH_SIZE
  );

  const result = await processNormalizationBatch({
    repository,
    db,
    workerId,
    batchSize
  });

  if (result.failed > 0) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error("❌ Erro fatal no worker:", error);
    process.exitCode = 1;
  });
}

module.exports = {
  processNormalizationBatch,
  createWorkerId
};
