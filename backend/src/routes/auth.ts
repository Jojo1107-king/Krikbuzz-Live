import { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { AuthDatabase } from "../services/auth.js";
import { AuthError, loginSchema, loginUser, signupSchema, signupUser } from "../services/auth.js";
import { sendAuthError } from "../middleware/auth.js";

function validationError(request: Request, response: Response, issues: unknown[]): void {
  void request;
  sendAuthError(response, 400, "validation_error", "Invalid request", issues);
}

export function createAuthRouter(database: AuthDatabase): Router {
  const router = Router();
  const authLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  });

  router.use(authLimiter);

  router.post("/signup", async (request, response) => {
    const parsed = signupSchema.safeParse(request.body);
    if (!parsed.success) {
      validationError(
        request,
        response,
        parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      );
      return;
    }

    try {
      const result = await signupUser(database, parsed.data);
      response.status(201).json(result);
    } catch (error) {
      if (error instanceof AuthError) {
        sendAuthError(response, error.status, error.code, error.message);
        return;
      }

      sendAuthError(response, 500, "internal_error", "Account could not be created");
    }
  });

  router.post("/login", async (request, response) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      validationError(
        request,
        response,
        parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      );
      return;
    }

    try {
      const result = await loginUser(database, parsed.data);
      response.status(200).json(result);
    } catch (error) {
      if (error instanceof AuthError) {
        sendAuthError(response, error.status, error.code, error.message);
        return;
      }

      sendAuthError(response, 500, "internal_error", "Login could not be completed");
    }
  });

  return router;
}
