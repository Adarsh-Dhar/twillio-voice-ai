import type { Request, Response, NextFunction } from "express";

/**
 * Platform administration is an environment-controlled allowlist of account
 * IDs (PLATFORM_ADMIN_ACCOUNT_IDS, comma-separated). There is intentionally
 * no endpoint or role flag that lets a user grant themselves access.
 *
 * The allowlist is read per request so deployment config changes and tests
 * take effect without a module reload.
 */
function platformAdminIds(): Set<string> {
  return new Set(
    (process.env.PLATFORM_ADMIN_ACCOUNT_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

export function isPlatformAdmin(userId: string | null | undefined): boolean {
  return !!userId && platformAdminIds().has(userId);
}

export function requirePlatformAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!isPlatformAdmin(req.userId)) {
    res.status(403).json({ error: "Platform administrator access required" });
    return;
  }
  next();
}
