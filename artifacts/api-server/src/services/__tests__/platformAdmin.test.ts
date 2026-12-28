import { afterEach, describe, expect, it, vi } from "vitest";
import { isPlatformAdmin, requirePlatformAdmin } from "../../lib/platformAdmin";

const ORIGINAL = process.env.PLATFORM_ADMIN_ACCOUNT_IDS;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.PLATFORM_ADMIN_ACCOUNT_IDS;
  else process.env.PLATFORM_ADMIN_ACCOUNT_IDS = ORIGINAL;
});

describe("platformAdmin", () => {
  it("allows only allowlisted account IDs", () => {
    process.env.PLATFORM_ADMIN_ACCOUNT_IDS = "admin-1, admin-2 ,,admin-3";
    expect(isPlatformAdmin("admin-1")).toBe(true);
    expect(isPlatformAdmin("admin-2")).toBe(true);
    expect(isPlatformAdmin("admin-3")).toBe(true);
    expect(isPlatformAdmin("user-1")).toBe(false);
    expect(isPlatformAdmin("")).toBe(false);
    expect(isPlatformAdmin(null)).toBe(false);
    expect(isPlatformAdmin(undefined)).toBe(false);
  });

  it("denies everyone when the allowlist is empty or unset", () => {
    delete process.env.PLATFORM_ADMIN_ACCOUNT_IDS;
    expect(isPlatformAdmin("admin-1")).toBe(false);
    process.env.PLATFORM_ADMIN_ACCOUNT_IDS = "  ,  ";
    expect(isPlatformAdmin("admin-1")).toBe(false);
  });

  it("requirePlatformAdmin returns 403 for non-admins and calls next for admins", () => {
    process.env.PLATFORM_ADMIN_ACCOUNT_IDS = "admin-1";
    const next = vi.fn();

    const resForbidden = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    requirePlatformAdmin({ userId: "user-1" } as never, resForbidden as never, next);
    expect(resForbidden.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();

    const resOk = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    requirePlatformAdmin({ userId: "admin-1" } as never, resOk as never, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(resOk.status).not.toHaveBeenCalled();
  });
});
