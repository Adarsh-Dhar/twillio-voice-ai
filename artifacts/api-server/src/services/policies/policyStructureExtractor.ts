import { prisma } from "@workspace/db-prisma";
import { classifyPolicyDocument } from "./policyClassifier";

export interface PolicySection {
  title: string;
  pageStart: number;
  pageEnd: number;
  pageCount: number;
  headingLine: string;
}

const HEADING = /^\s*(?:section\s+|clause\s+|article\s+)?\d{1,2}(?:\.\d{1,2}){0,3}\s+[A-Z][A-Z0-9 ,&()'/-]{3,80}$/;
const NUMBERED = /^\s*\d{1,2}(?:\.\d{1,2}){0,3}\s+[A-Z][A-Z0-9 ,&()'/-]{3,80}$/;
const ALLCAPS_TITLE = /^\s*[A-Z][A-Z0-9 ,&()'/-]{5,80}\s*$/;

/**
 * Deterministic outline extraction: find heading-like lines per page and
 * group pages into sections. Used for navigation and for scoping clause
 * extraction — not a substitute for clause verification.
 */
export function extractStructure(pages: { pageNumber: number; textContent: string }[]): PolicySection[] {
  const sections: PolicySection[] = [];
  let current: { title: string; pageStart: number; headingLine: string } | null = null;

  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  for (const page of sorted) {
    const lines = page.textContent.split("\n");
    const heading = lines.find((l) => HEADING.test(l) || NUMBERED.test(l) || ALLCAPS_TITLE.test(l));
    if (heading && heading.trim().length > 3) {
      if (current) {
        sections.push({
          title: current.title,
          pageStart: current.pageStart,
          pageEnd: sections.length ? sections[sections.length - 1].pageEnd : current.pageStart,
          pageCount: 0,
          headingLine: current.headingLine,
        });
      }
      current = { title: heading.trim().slice(0, 120), pageStart: page.pageNumber, headingLine: heading.trim() };
    }
  }
  if (current) {
    sections.push({
      title: current.title,
      pageStart: current.pageStart,
      pageEnd: sorted.length ? sorted[sorted.length - 1].pageNumber : current.pageStart,
      pageCount: 0,
      headingLine: current.headingLine,
    });
  }
  // Fix page ranges: each section ends where the next begins.
  for (let i = 0; i < sections.length; i++) {
    const next = sections[i + 1];
    if (next) sections[i].pageEnd = next.pageStart - 1;
    else sections[i].pageEnd = sorted.length ? sorted[sorted.length - 1].pageNumber : sections[i].pageStart;
    sections[i].pageCount = Math.max(1, sections[i].pageEnd - sections[i].pageStart + 1);
  }
  return sections.filter((s) => s.title);
}

export async function buildPolicyStructure(versionId: string) {
  const version = await prisma.policyVersion.findUnique({
    where: { id: versionId },
    include: { policy: { select: { id: true } }, document: { select: { id: true } } },
  });
  if (!version) return null;

  // Prefer the version's document; fall back to all policy documents.
  let pages = version.documentId
    ? await prisma.documentPage.findMany({ where: { fileId: version.documentId }, orderBy: { pageNumber: "asc" } })
    : [];
  if (pages.length === 0) {
    const files = await prisma.contactFile.findMany({ where: { policyId: version.policyId }, select: { id: true } });
    pages = files.length
      ? await prisma.documentPage.findMany({ where: { fileId: { in: files.map((f) => f.id) } }, orderBy: [{ fileId: "asc" }, { pageNumber: "asc" }] })
      : [];
  }

  const sections = extractStructure(pages.map((p) => ({ pageNumber: p.pageNumber, textContent: p.textContent })));
  const classification = classifyPolicyDocument(pages.map((p) => ({ textContent: p.textContent })));

  const snapshot = {
    ...(version.analysisSnapshot as Record<string, unknown> ?? {}),
    structure: { sections, totalPages: pages.length },
    classification,
    analyzedAt: new Date().toISOString(),
  };
  await prisma.policyVersion.update({
    where: { id: versionId },
    data: { analysisSnapshot: snapshot as object },
  });
  return snapshot;
}
