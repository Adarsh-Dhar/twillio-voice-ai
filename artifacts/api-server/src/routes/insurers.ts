import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import {
  listInsurers,
  getInsurer,
  createInsurer,
  updateInsurer,
} from "../services/insurers/insurerDirectory";

const router: IRouter = Router();

router.get("/", asyncHandler(async (req, res) => {
  const jurisdiction = typeof req.query.jurisdiction === "string" ? req.query.jurisdiction : undefined;
  res.json(await listInsurers(jurisdiction));
}, "Failed to load insurers"));

router.post("/", asyncHandler(async (req, res) => {
  const legalName = typeof req.body?.legalName === "string" ? req.body.legalName.trim() : "";
  if (!legalName) { res.status(400).json({ error: "legalName is required" }); return; }
  const insurer = await createInsurer({
    legalName,
    displayName: typeof req.body?.displayName === "string" ? req.body.displayName : null,
    jurisdiction: typeof req.body?.jurisdiction === "string" ? req.body.jurisdiction : null,
    organizationCode: typeof req.body?.organizationCode === "string" ? req.body.organizationCode : null,
    website: typeof req.body?.website === "string" ? req.body.website : null,
  }).catch((err: any) => {
    if (err?.code === "P2002") return "duplicate" as const;
    throw err;
  });
  if (insurer === "duplicate") { res.status(409).json({ error: "An insurer with this organization code already exists" }); return; }
  res.status(201).json(insurer);
}, "Failed to create insurer"));

router.patch("/:id", asyncHandler(async (req, res) => {
  const existing = await getInsurer(String(req.params.id));
  if (!existing) { res.status(404).json({ error: "Insurer not found" }); return; }
  try {
    const updated = await updateInsurer(existing.id, {
      legalName: typeof req.body?.legalName === "string" ? req.body.legalName : undefined,
      displayName: req.body?.displayName === null ? null : typeof req.body?.displayName === "string" ? req.body.displayName : undefined,
      jurisdiction: typeof req.body?.jurisdiction === "string" ? req.body.jurisdiction : undefined,
      organizationCode: typeof req.body?.organizationCode === "string" ? req.body.organizationCode : undefined,
      website: typeof req.body?.website === "string" ? req.body.website : undefined,
      status: typeof req.body?.status === "string" ? req.body.status : undefined,
    });
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
}, "Failed to update insurer"));

/** Link an insurer directory entry to one of the owner's policies. */
router.post("/:id/link-policy", asyncHandler(async (req, res) => {
  const insurer = await getInsurer(String(req.params.id));
  if (!insurer) { res.status(404).json({ error: "Insurer not found" }); return; }
  const policyId = typeof req.body?.policyId === "string" ? req.body.policyId : "";
  const policy = await prisma.insurancePolicy.findFirst({ where: { id: policyId, ownerId: req.userId! } });
  if (!policy) { res.status(404).json({ error: "Policy not found" }); return; }
  const updated = await prisma.insurancePolicy.update({
    where: { id: policy.id },
    data: { insurerDirectoryId: insurer.id },
  });
  res.json({ id: updated.id, insurerDirectoryId: updated.insurerDirectoryId });
}, "Failed to link insurer to policy"));

export default router;
