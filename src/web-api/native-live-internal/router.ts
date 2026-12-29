import { waitTaskControlHandler, taskAdmissionHandler, taskCapabilitiesHandler, taskStateHandler } from "./task-controls.js";
import { prepareBackgroundResultHandler, submitBackgroundResultHandler } from "./background-results.js";
import { Router } from "express";
import type { NativeLiveRelayInternalDependencies } from "./dependencies.js";
import {
  renewLeaseHandler,
  waitForWorkHandler,
  reserveNextHandler,
  renewSessionLeaseHandler,
  executionStartedHandler,
  executionAdmissionHandler,
  bindNativeInputHandler,
  renewExecutionLeaseHandler,
  submitResultHandler,
  deliveryUnknownHandler,
  rejectReservationHandler,
} from "./execution.js";
import {
  reserveSemanticHandler,
  submitSemanticScoresHandler,
  submitSemanticFallbackHandler,
} from "./semantic.js";
import { companionBackgroundOpportunityHandler } from "./background.js";
import {
  reserveManualCompactHandler,
  submitManualCompactResultHandler,
  reserveExternalSessionsHandler,
  submitExternalSessionsResultHandler,
  reserveProviderSessionCleanupHandler,
  submitProviderSessionCleanupResultHandler,
} from "./sessions.js";
import {
  createInternalAttachmentUploadSlotHandler,
  completeInternalAttachmentUploadHandler,
  createInternalAttachmentDownloadSlotHandler,
} from "./attachments.js";
import {
  reserveClaudeUsageHandler,
  submitClaudeUsageResultHandler,
} from "./claude-usage.js";
import { appendRuntimeEventBatchHandler } from "./runtime-events.js";
import {
  createRuntimeInteractionHandler,
  waitRuntimeInteractionHandler,
  cancelRuntimeInteractionHandler,
} from "./interactions.js";
import {
  waitRuntimeControlHandler,
  completeRuntimeControlHandler,
} from "./controls.js";
import {
  readSilenceWakeScheduleHandler,
  fireSilenceWakeHandler,
} from "./silence-wake.js";

export function createNativeLiveRelayInternalRouter(
  dependencies: NativeLiveRelayInternalDependencies,
): Router {
  const router = Router();
  router.use((_request, response, next) => {
    response.setHeader("Cache-Control", "private, no-store");
    next();
  });
  router.post("/lease/renew", renewLeaseHandler(dependencies));
  if (dependencies.workWaitService) {
    router.post("/work/wait", waitForWorkHandler(dependencies));
  }
  if (dependencies.semanticService) {
    router.post(
      "/semantic/reserve",
      reserveSemanticHandler(dependencies),
    );
    router.post(
      "/semantic/reservations/:reservationId/scores",
      submitSemanticScoresHandler(dependencies),
    );
    router.post(
      "/semantic/reservations/:reservationId/fallback",
      submitSemanticFallbackHandler(dependencies),
    );
  }
  if (dependencies.companionBackgroundOpportunity) {
    router.post(
      "/background/opportunity",
      companionBackgroundOpportunityHandler(dependencies),
    );
  }
  if (dependencies.silenceWakeService) {
    router.post(
      "/silence-wake/schedule",
      readSilenceWakeScheduleHandler(dependencies),
    );
    router.post(
      "/silence-wake/fire",
      fireSilenceWakeHandler(dependencies),
    );
  }
  if (dependencies.manualCompactService) {
    router.post(
      "/manual-compact/reserve",
      reserveManualCompactHandler(dependencies),
    );
    router.post(
      "/manual-compact/reservations/:reservationId/result",
      submitManualCompactResultHandler(dependencies),
    );
  }
  if (dependencies.externalSessionBridgeService) {
    router.post(
      "/external-sessions/reserve",
      reserveExternalSessionsHandler(dependencies),
    );
    router.post(
      "/external-sessions/reservations/:reservationId/result",
      submitExternalSessionsResultHandler(dependencies),
    );
  }
  if (dependencies.claudeUsageRefreshService) {
    router.post(
      "/claude-usage/reserve",
      reserveClaudeUsageHandler(dependencies),
    );
    router.post(
      "/claude-usage/reservations/:reservationId/result",
      submitClaudeUsageResultHandler(dependencies),
    );
  }
  if (dependencies.attachmentService) {
    router.post(
      "/attachments/upload-slots",
      createInternalAttachmentUploadSlotHandler(dependencies),
    );
    router.post(
      "/attachments/:attachmentId/complete",
      completeInternalAttachmentUploadHandler(dependencies),
    );
    router.post(
      "/attachments/:attachmentId/download-slot",
      createInternalAttachmentDownloadSlotHandler(dependencies),
    );
  }
  if (dependencies.providerSessionCleanupService) {
    router.post(
      "/provider-session-cleanup/reserve",
      reserveProviderSessionCleanupHandler(dependencies),
    );
    router.post(
      "/provider-session-cleanup/reservations/:reservationId/result",
      submitProviderSessionCleanupResultHandler(dependencies),
    );
  }
  router.post("/reserve", reserveNextHandler(dependencies));
  if (dependencies.relayService.renewSessionLease) router.post("/session-lease/renew", renewSessionLeaseHandler(dependencies));
  if (dependencies.relayService.checkExecutionAdmission) {
    router.post("/reservations/:reservationId/execution-admission", executionAdmissionHandler(dependencies));
  }
  if (dependencies.relayService.bindInput) {
    router.post("/reservations/:reservationId/input-binding", bindNativeInputHandler(dependencies));
  }
  if (dependencies.relayService.renewExecutionLease) {
    router.post("/reservations/:reservationId/execution-lease/renew", renewExecutionLeaseHandler(dependencies));
  }
  router.post(
    "/reservations/:reservationId/execution-started",
    executionStartedHandler(dependencies),
  );
  if (dependencies.runtimeEventService) {
    router.post(
      "/reservations/:reservationId/events/batch",
      appendRuntimeEventBatchHandler(dependencies),
    );
  }
  if (dependencies.runtimeInteractionService) {
    router.post(
      "/reservations/:reservationId/interactions",
      createRuntimeInteractionHandler(dependencies),
    );
    router.post(
      "/reservations/:reservationId/interactions/:interactionId/wait",
      waitRuntimeInteractionHandler(dependencies),
    );
    router.post(
      "/reservations/:reservationId/interactions/:interactionId/cancel",
      cancelRuntimeInteractionHandler(dependencies),
    );
  }
  router.post("/task-controls/capabilities", taskCapabilitiesHandler(dependencies));
  if (dependencies.runtimeControlService) {
    if (dependencies.runtimeControlService.publishTaskState) router.post("/reservations/:reservationId/task-state", taskStateHandler(dependencies));
    if (dependencies.runtimeControlService.checkTaskAdmission) router.post("/reservations/:reservationId/task-admission", taskAdmissionHandler(dependencies));
    if (dependencies.runtimeControlService.waitTaskForListener) router.post("/task-controls/wait", waitTaskControlHandler(dependencies));
    router.post(
      "/reservations/:reservationId/controls/wait",
      waitRuntimeControlHandler(dependencies),
    );
    router.post(
      "/reservations/:reservationId/controls/:controlId/complete",
      completeRuntimeControlHandler(dependencies),
    );
  }
  router.post("/reservations/:reservationId/background-results/prepare", prepareBackgroundResultHandler(dependencies));
  router.post("/reservations/:reservationId/background-results/:receiptId/result", submitBackgroundResultHandler(dependencies));
  router.post(
    "/reservations/:reservationId/result",
    submitResultHandler(dependencies),
  );
  router.post(
    "/reservations/:reservationId/delivery-unknown",
    deliveryUnknownHandler(dependencies),
  );
  router.post(
    "/reservations/:reservationId/reject",
    rejectReservationHandler(dependencies),
  );
  return router;
}
