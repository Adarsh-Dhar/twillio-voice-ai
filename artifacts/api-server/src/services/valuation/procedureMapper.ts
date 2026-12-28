/**
 * Deterministic procedure-code mapping from free-text descriptions.
 * Codes are generic category codes — real coding systems (CPT/HCPCS/ICD)
 * require licensed terminology and are out of scope for auto-mapping.
 */

const PROCEDURE_KEYWORDS: [string, RegExp][] = [
  ["PROC-GENERAL-SURGERY", /surgery|operation|appendectomy|hernia|cataract/i],
  ["PROC-ORTHOPEDIC", /fracture|joint|knee|hip|spine|bone|orthop/i],
  ["PROC-CARDIAC", /cardiac|heart|angioplasty|bypass|stent/i],
  ["PROC-ONCOLOGY", /cancer|tumou?r|chemotherapy|radiotherapy/i],
  ["PROC-MATERNITY", /delivery|cesarean|c-section|childbirth|newborn/i],
  ["PROC-DIALYSIS", /dialysis|kidney/i],
  ["LAB-BLOOD", /blood test|cbc|hemoglobin|hba1c/i],
  ["IMG-XRAY", /x-?ray/i],
  ["IMG-MRI", /mri/i],
  ["IMG-CT", /ct scan|computed tomography/i],
  ["IMG-USG", /ultrasound|sonography|usg/i],
];

export function mapProcedureCode(description: string): string | null {
  for (const [code, re] of PROCEDURE_KEYWORDS) {
    if (re.test(description)) return code;
  }
  return null;
}
