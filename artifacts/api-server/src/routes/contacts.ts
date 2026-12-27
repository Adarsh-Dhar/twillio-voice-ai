import { Router, type IRouter } from "express";
import { prisma } from "@workspace/db-prisma";
import { asyncHandler } from "../lib/asyncHandler";
import { parseContactEmail } from "../services/outbound/contactFields";
import { writeRateLimit } from "../lib/rateLimit";
import { contactCreateSchema, contactUpdateSchema } from "@workspace/api-zod";
import "../lib/authMiddleware"; // Import to ensure Request type augmentation is applied

const router: IRouter = Router();

// ---------------------------------------------------------------------------
// ClaimMate contacts are insurer records owned by the policyholder
// (Account.isService = true, ownerId = the user). They are plain contact
// entries — insurers never register or sign in to ClaimMate.
// ---------------------------------------------------------------------------

const contactSelect = {
  id: true,
  name: true,
  business: true,
  category: true,
  phone: true,
  contactEmail: true,
  initials: true,
  color: true,
  note: true,
  description: true,
  timezone: true,
  online: true,
  linkedAccountId: true,
  createdAt: true,
  updatedAt: true,
  conversations: {
    select: { id: true, title: true, updatedAt: true },
    orderBy: { updatedAt: "desc" as const },
  },
};

// GET /contacts — list the user's insurer contacts
router.get("/contacts", asyncHandler(async (req, res) => {
  const { category, page = "1", limit = "20" } = req.query;
  const pageNum = Math.max(1, parseInt(String(page), 10));
  const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10)));
  const skip = (pageNum - 1) * limitNum;

  const where = {
    ownerId:   req.userId!,
    isService: true,
    ...(category ? { category: String(category) } : {}),
  };

  const [totalCount, contacts] = await Promise.all([
    prisma.account.count({ where }),
    prisma.account.findMany({
      where,
      select: contactSelect,
      orderBy: { createdAt: "desc" },
      skip,
      take: limitNum,
    }),
  ]);

  res.json({
    data: contacts,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total: totalCount,
      totalPages: Math.ceil(totalCount / limitNum),
      hasNext: pageNum * limitNum < totalCount,
      hasPrev: pageNum > 1,
    },
  });
  return;
}, "Failed to fetch contacts"));

// POST /contacts — create an insurer contact manually.
// If `withConversation` is truthy, also creates the first chat thread.
router.post("/contacts", writeRateLimit, asyncHandler(async (req, res) => {
  const { contactEmail: rawEmail, ...rest } = req.body ?? {};
  const validationResult = contactCreateSchema.safeParse(rest);
  if (!validationResult.success) {
    res.status(400).json({ error: validationResult.error.errors[0].message });
    return;
  }

  const { name, business, category, phone, initials, color, note, withConversation } = validationResult.data;
  const email = parseContactEmail(rawEmail);
  if (!email.ok) {
    res.status(400).json({ error: email.error });
    return;
  }

  if (!name) {
    res.status(400).json({ error: "Name is required" });
    return;
  }

  if (!business) {
    res.status(400).json({ error: "Business name or email is required" });
    return;
  }

  const contact = await prisma.account.create({
    data: {
      isService: true,
      ownerId:   req.userId!,
      name,
      business,
      category,
      phone,
      ...(email.value !== undefined ? { contactEmail: email.value } : {}),
      initials,
      color,
      note,
      online: false,
      ...(withConversation
        ? { conversations: { create: { title: `Chat with ${name}` } } }
        : {}),
    },
    include: { conversations: true },
  });
  res.status(201).json(contact);
  return;
}, "Failed to create contact"));

// PUT /contacts/:id — update an insurer contact
router.put("/contacts/:id", writeRateLimit, asyncHandler(async (req, res) => {
  const { id } = req.params;
  // contactEmail is parsed separately so "" / null can clear the field
  // (the zod schema only accepts a valid email string).
  const { contactEmail: rawEmail, ...rest } = req.body ?? {};
  const validated = contactUpdateSchema.safeParse(rest);
  if (!validated.success) {
    res.status(400).json({ error: validated.error.errors[0].message });
    return;
  }
  const { name, business, category, phone, initials, color, note } = validated.data;

  const email = parseContactEmail(rawEmail);
  if (!email.ok) {
    res.status(400).json({ error: email.error });
    return;
  }

  const existing = await prisma.account.findFirst({
    where: { id: String(id), ownerId: req.userId!, isService: true },
    select: { id: true },
  });
  if (!existing) {
    res.status(404).json({ error: "Contact not found" });
    return;
  }

  let contact;
  try {
    contact = await prisma.account.update({
      where: { id: String(id) },
      data: {
        name,
        business,
        category,
        phone,
        ...(email.value !== undefined ? { contactEmail: email.value } : {}),
        initials,
        color,
        note,
      },
      select: contactSelect,
    });
  } catch (e: any) {
    // Handle P2025 (record not found) - e.g., when edit races with delete
    if (e.code === 'P2025') {
      res.status(404).json({ error: "Contact not found" });
      return;
    }
    throw e;
  }

  res.json(contact);
  return;
}, "Failed to update contact"));

// DELETE /contacts/:id — delete an insurer contact
router.delete("/contacts/:id", asyncHandler(async (req, res) => {
  const { id } = req.params;
  const existing = await prisma.account.findFirst({
    where: { id: String(id), ownerId: req.userId!, isService: true },
  });
  if (!existing) {
    res.status(404).json({ error: "Contact not found" });
    return;
  }
  // Deleting an insurer would cascade to its claim records.
  if (await prisma.claim.count({ where: { contactId: existing.id } })) {
    res.status(409).json({ error: "This contact has claims. Archive and delete them first." });
    return;
  }
  await prisma.account.delete({ where: { id: String(id) } });
  res.json({ success: true });
  return;
}, "Failed to delete contact"));

export default router;
