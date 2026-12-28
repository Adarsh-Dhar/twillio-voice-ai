import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { getVapidPublicKey } from "../services/push";

// Mounted at /notifications (individual accounts only, behind requireAuth).
// NotificationOutbox doubles as the persistent in-app inbox via readAt.
const router: IRouter = Router();

router.get("/", asyncHandler(async (req, res) => {
  const items = await prisma.notificationOutbox.findMany({
    where: { ownerId: req.userId! },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true, kind: true, payload: true, status: true,
      claimId: true, actionId: true, readAt: true, createdAt: true, sentAt: true,
    },
  });
  res.json(items);
}, "Failed to load notifications"));

router.post("/read-all", asyncHandler(async (req, res) => {
  await prisma.notificationOutbox.updateMany({
    where: { ownerId: req.userId!, readAt: null },
    data: { readAt: new Date() },
  });
  res.sendStatus(204);
}, "Failed to mark notifications read"));

router.post("/:id/read", asyncHandler(async (req, res) => {
  const result = await prisma.notificationOutbox.updateMany({
    where: { id: String(req.params.id), ownerId: req.userId! },
    data: { readAt: new Date() },
  });
  if (result.count === 0) { res.status(404).json({ error: "Notification not found" }); return; }
  res.sendStatus(204);
}, "Failed to mark notification read"));

router.get("/vapid-public-key", asyncHandler(async (_req, res) => {
  res.json({ key: getVapidPublicKey() });
}, "Failed to load VAPID key"));

router.post("/push-subscriptions", asyncHandler(async (req, res) => {
  const sub = req.body?.subscription;
  const endpoint = typeof sub?.endpoint === "string" ? sub.endpoint : null;
  const p256dh = typeof sub?.keys?.p256dh === "string" ? sub.keys.p256dh : null;
  const auth = typeof sub?.keys?.auth === "string" ? sub.keys.auth : null;
  if (!endpoint || !p256dh || !auth) {
    res.status(400).json({ error: "subscription.endpoint and subscription.keys are required" });
    return;
  }
  await prisma.pushSubscription.upsert({
    where: { endpoint },
    create: { accountId: req.userId!, endpoint, p256dh, auth },
    update: { accountId: req.userId!, p256dh, auth },
  });
  res.sendStatus(201);
}, "Failed to save push subscription"));

router.delete("/push-subscriptions", asyncHandler(async (req, res) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : null;
  if (!endpoint) { res.status(400).json({ error: "endpoint is required" }); return; }
  await prisma.pushSubscription.deleteMany({
    where: { endpoint, accountId: req.userId! },
  });
  res.sendStatus(204);
}, "Failed to remove push subscription"));

export default router;
