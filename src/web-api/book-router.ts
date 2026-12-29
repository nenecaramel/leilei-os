import express, { Router, type Response } from "express";
import { ZodError } from "zod";
import {
  bookHighlightSyncRequestSchema,
  type BookHighlightService,
} from "../domains/book/book-highlight-service.js";
import { ActiveUserAuthorizationError } from "../domains/require-active-user.js";

export type BookApiDependencies = { bookHighlightService: Pick<BookHighlightService, "sync"> };

export function createBookApiRouter({ bookHighlightService }: BookApiDependencies): Router {
  const router = Router();
  router.put("/highlights", express.json({ limit: "8mb" }), async (request, response) => {
    if (!request.webUserId) {
      fail(response, 401, "UNAUTHORIZED", "Web API authentication is required.");
      return;
    }
    try {
      const shelf = bookHighlightSyncRequestSchema.parse(request.body);
      response.json({ success: true, data: await bookHighlightService.sync(request.webUserId, shelf) });
    } catch (error) {
      if (error instanceof ZodError) {
        fail(response, 400, "INVALID_HIGHLIGHTS", "The highlights are invalid.");
      } else if (error instanceof ActiveUserAuthorizationError) {
        fail(response, 403, "BOOKS_UNAVAILABLE", "Books are unavailable for the authenticated user.");
      } else {
        console.error("Book highlight sync failed", error instanceof Error ? error.name : "UnknownError");
        fail(response, 503, "BOOKS_UNAVAILABLE", "Books are temporarily unavailable.");
      }
    }
  });
  return router;
}

function fail(response: Response, status: number, code: string, message: string): void {
  response.status(status).json({ success: false, error: { code, message } });
}
