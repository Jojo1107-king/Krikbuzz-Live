import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { AuthDatabase } from "../services/auth.js";
import { findUserById, verifyAuthToken } from "../services/auth.js";

export function sendAuthError(
  response: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  response.status(status).json({
    error: {
      code,
      message,
      ...(details === undefined ? {} : { details }),
    },
  });
}

export function authenticate(database: AuthDatabase) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const header = request.header("authorization");
    if (!header?.startsWith("Bearer ")) {
      sendAuthError(response, 401, "authentication_required", "Bearer authentication required");
      return;
    }

    const token = header.slice("Bearer ".length).trim();
    if (!token) {
      sendAuthError(response, 401, "invalid_token", "Invalid or expired token");
      return;
    }

    try {
      const payload = verifyAuthToken(token);
      const user = await findUserById(database, payload.sub as string);

      if (!user) {
        sendAuthError(response, 401, "invalid_token", "Invalid or expired token");
        return;
      }

      request.authUser = {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      };
      next();
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
        sendAuthError(response, 401, "invalid_token", "Invalid or expired token");
        return;
      }

      sendAuthError(response, 500, "internal_error", "Authentication could not be completed");
    }
  };
}

export function authorize(...roles: Array<"fan" | "admin">) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (!request.authUser) {
      sendAuthError(response, 401, "authentication_required", "Authentication required");
      return;
    }

    if (!roles.includes(request.authUser.role)) {
      sendAuthError(response, 403, "forbidden", "You do not have permission");
      return;
    }

    next();
  };
}
