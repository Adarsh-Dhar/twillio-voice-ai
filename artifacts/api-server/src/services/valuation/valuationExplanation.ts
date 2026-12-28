import { callGeminiChat } from "../geminiText";
import type { ValuationResult } from "./settlementValuator";
import { logger } from "../../lib/logger";

/**
 * AI explains valuation results — it never decides amounts. The numbers come
 * from settlementValuator; Gemini only narrates them with appropriate
 * caution and never declares a settlement unfair or unlawful.
 */
export async function explainValuation(result: ValuationResult): Promise<string | null> {
  const summary = {
    totals: result.totals,
    unexplainedCount: result.unexplainedCount,
    items: result.items.slice(0, 30).map((i) => ({
      description: i.description.slice(0, 120),
      status: i.status,
      deductionCategory: i.deductionCategory,
      insurerReason: i.insurerReason?.slice(0, 200) ?? null,
      hasBenchmarks: i.benchmarks.length > 0,
      benchmarkReliability: i.benchmarks[0]?.sourceReliability ?? null,
    })),
  };
  try {
    const res = await callGeminiChat({
      purpose: "valuation_explanation",
      maxTokens: 1024,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content:
            "You explain insurance settlement valuations to a policyholder. " +
            "Rules: never call a settlement unfair, unlawful or wrong; never guarantee outcomes; " +
            "always note that benchmarks are external reference data, not proof of the correct amount; " +
            "recommend reviewing deductions with the insurer or a professional. Be concise.",
        },
        {
          role: "user",
          content: `Explain this settlement valuation in plain language:\n${JSON.stringify(summary)}`,
        },
      ],
    });
    return res.text;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "valuation explanation failed");
    return null;
  }
}
