import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import {
  parsePartyInput,
  listParties,
  createParty,
  updateParty,
  deleteParty,
} from "../services/parties/partyService";

// Mounted at /claims/:claimId/parties — res.locals.claim is set by the parent router.
const router: IRouter = Router({ mergeParams: true });

const ownedParty = (claimId: string, partyId: unknown) =>
  prisma.claimParty.findFirst({ where: { id: String(partyId), claimId } });

router.get("/", asyncHandler(async (_req, res) => {
  res.json(await listParties(res.locals.claim.id));
}, "Failed to load parties"));

router.post("/", asyncHandler(async (req, res) => {
  const { data, error } = parsePartyInput(req.body);
  if (error) { res.status(400).json({ error }); return; }
  const result = await createParty(res.locals.claim.id, req.userId!, data);
  if ("error" in result) { res.status(404).json({ error: result.error }); return; }
  await prisma.claimEvent.create({
    data: { claimId: res.locals.claim.id, type: "edit", summary: `Added ${result.role} party: ${result.name}`, data: { source: "user", partyId: result.id } },
  });
  res.status(201).json(result);
}, "Failed to add party"));

router.patch("/:partyId", asyncHandler(async (req, res) => {
  const party = await ownedParty(res.locals.claim.id, req.params.partyId);
  if (!party) { res.status(404).json({ error: "Party not found" }); return; }
  if (req.body?.role !== undefined || req.body?.name !== undefined) {
    const { data, error } = parsePartyInput({ ...party, ...req.body });
    if (error) { res.status(400).json({ error }); return; }
    const result = await updateParty(party.id, res.locals.claim.id, req.userId!, data);
    if (result && "error" in result) { res.status(404).json({ error: result.error }); return; }
    res.json(result);
    return;
  }
  const result = await updateParty(party.id, res.locals.claim.id, req.userId!, req.body ?? {});
  if (result && "error" in result) { res.status(404).json({ error: result.error }); return; }
  res.json(result);
}, "Failed to update party"));

router.delete("/:partyId", asyncHandler(async (req, res) => {
  const ok = await deleteParty(String(req.params.partyId), res.locals.claim.id);
  if (!ok) { res.status(404).json({ error: "Party not found" }); return; }
  await prisma.claimEvent.create({
    data: { claimId: res.locals.claim.id, type: "edit", summary: "Removed a claim party", data: { source: "user", partyId: String(req.params.partyId) } },
  });
  res.sendStatus(204);
}, "Failed to remove party"));

export default router;
