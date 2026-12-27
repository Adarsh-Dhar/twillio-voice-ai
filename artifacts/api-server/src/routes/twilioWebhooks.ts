import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { logger } from "../lib/logger";
import { recordCallStatus } from "../services/callStatus";
import { consentReply, validTwilioSignature, verifyCallbackToken } from "../services/twilioCall";

// Public: Twilio has no login, so each URL carries a signed, expiring token.
const router: IRouter = Router();

router.use("/twilio", (req, res, next) => {
  if (validTwilioSignature(req.originalUrl, req.body ?? {}, req.get("X-Twilio-Signature"))) return next();
  res.sendStatus(403);
});

async function record(token: string, sid: string, status: string) {
  const call = verifyCallbackToken(token);
  if (!call?.clm || !sid || !status) return;
  const claim = await prisma.claim.findFirst({ where: { id: call.clm, ownerId: call.uid }, select: { id: true } });
  if (claim) await recordCallStatus(claim.id, sid, status);
}

router.post("/twilio/consent", async (req, res) => {
  const token = String(req.query.token);
  const digits = req.body?.Digits;
  const consent = digits === "1" ? "consent_granted" : digits ? "consent_refused" : "consent_timeout";
  // A logging failure must not change what the person on the line hears.
  await record(token, String(req.body?.CallSid ?? ""), consent).catch((err) => logger.error({ err }, "consent not recorded"));
  res.type("text/xml").send(consentReply(token, digits, req.body?.CallSid));
});

router.post("/twilio/status", asyncHandler(async (req, res) => {
  await record(String(req.query.token), String(req.body?.CallSid ?? ""), String(req.body?.CallStatus ?? ""));
  res.sendStatus(204);
}, "Failed to record call status"));

export default router;
