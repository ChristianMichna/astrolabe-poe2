import { z } from "zod";
import raw from "../../../../config/web/entity-cards.json";

const Tone = z.enum(["passive", "notable", "keystone"]);
/**
 * Node kinds with their own colour, what an ascendancy card lists and the credit under game art
 * (config/web/entity-cards.json).
 */
export const ENTITY_CARDS = z
  .object({
    version: z.string().min(1),
    nodeTones: z.record(z.string().min(1), Tone),
    ascendancyListedKinds: z.array(z.string().min(1)),
    artCredit: z.string().min(1),
  })
  .parse(raw);
