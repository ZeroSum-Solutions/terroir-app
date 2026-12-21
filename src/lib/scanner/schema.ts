import { z } from "zod";

/**
 * Schema Claude returns when parsing a wine invoice. The server adds
 * generated IDs + timestamps after validation to produce the full
 * `Scan` shape consumed by the UI.
 */

export const LineItemFieldSchema = z.enum([
  "name",
  "producer",
  "vintage",
  "varietal",
  "region",
  "qty",
  "unitCost",
  "currency",
  "format",
]);

export const ParsedLineItemSchema = z.object({
  name: z.string().describe(
    "Wine name exactly as printed on the invoice. Include cuvée, appellation, or vineyard if listed.",
  ),
  producer: z.string().describe(
    "Producer or domaine name (e.g., 'Domaine Leflaive', 'Giuseppe Quintarelli'). Preserve accents and original spelling.",
  ),
  vintage: z
    .number()
    .int()
    .nullable()
    .describe(
      "Four-digit vintage year if printed. Use null for non-vintage (NV) wines such as most Champagnes.",
    ),
  varietal: z.string().describe(
    "Grape varietal or blend (e.g., 'Chardonnay', 'Cabernet Sauvignon', 'Bordeaux Blend'). Infer from the wine name + region if not explicitly printed.",
  ),
  region: z.string().describe(
    "Wine region, not country (e.g., 'Burgundy', 'Piedmont', 'Santa Cruz Mountains', 'Mosel').",
  ),
  qty: z
    .number()
    .int()
    .describe("Quantity of bottles ordered on this line."),
  unitCost: z
    .number()
    .describe(
      "Unit cost per bottle in US dollars. Numeric only, no currency symbol. If the invoice prints a European comma decimal, convert to a period.",
    ),
  lineTotal: z
    .number()
    .nullable()
    .optional()
    .describe(
      "Extended total for this line exactly as printed on the invoice (qty x unit cost), converted to a plain decimal number using the same convention as unitCost. Null if the invoice does not print a line total column for this line. Never calculate or invent this value — only report a printed total.",
    ),
  currency: z
    .string()
    .nullable()
    .describe(
      "3-letter ISO currency code (e.g., USD, EUR, GBP). Default to USD if not specified. Use null if ambiguous.",
    ),
  format: z
    .string()
    .nullable()
    .describe(
      "Bottle size (e.g., 750ml, 1.5L, 375ml, 3L). Default to 750ml if not specified. Use null if the invoice does not indicate a bottle size.",
    ),
  confidence: z
    .number()
    .describe(
      "Self-assessed confidence from 0.0 to 1.0. Use <0.75 when the invoice is unclear, handwritten, ambiguous, or you had to guess a field.",
    ),
  lowFields: z
    .array(LineItemFieldSchema)
    .describe(
      "Field names you are uncertain about on this line. Omit fields you are confident in. Common examples: 'vintage' when the year is partially obscured, 'unitCost' when a digit is ambiguous.",
    ),
});

export const ParsedInvoiceSchema = z.object({
  distributor: z.string().describe(
    "Distributor or merchant name from the invoice header (e.g., 'Kermit Lynch Merchant', 'Southern Glazer's Wine & Spirits').",
  ),
  invoiceNumber: z
    .string()
    .nullable()
    .describe("Invoice number if printed (e.g., 'KL-48219'), else null."),
  invoiceDate: z
    .string()
    .nullable()
    .describe(
      "Invoice date as printed (e.g., 'Apr 15, 2026' or '2026-04-15'). Null if not visible.",
    ),
  lineItems: z.array(ParsedLineItemSchema).describe(
    "All wine line items on the invoice. Skip non-wine lines (shipping, tax, totals, gift cards).",
  ),
  invoiceTotal: z
    .number()
    .nullable()
    .optional()
    .describe(
      "The final total amount due, exactly as printed on the invoice (the grand total, after any tax or fees). Null if no total is printed anywhere on the invoice.",
    ),
  taxAndFees: z
    .number()
    .nullable()
    .optional()
    .describe(
      "Sum of any tax, delivery, or other non-wine charges printed as separate line items on the invoice. Null if the invoice discloses no such charges — never estimate or invent this value.",
    ),
});

export type ParsedInvoice = z.infer<typeof ParsedInvoiceSchema>;
export type ParsedLineItem = z.infer<typeof ParsedLineItemSchema>;

/**
 * Persisted-scan envelope (BND-024 / ARCH-010).
 *
 * In-flight Scan state is kept in localStorage so users who navigate
 * away mid-review don't lose their work. The raw shape of Scan is
 * subject to change, so we wrap it in a version envelope and validate
 * on load. Anything that fails the version match OR the Zod shape check
 * is dropped (and cleared from localStorage) rather than returned as-is.
 *
 * Bump PERSISTED_SCAN_VERSION whenever the inner `data` shape changes
 * incompatibly. The next load will detect the mismatch and drop the
 * stale state — acceptable because in-flight scans are ephemeral.
 */
export const PERSISTED_SCAN_VERSION = 2;

const PersistedLineItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  producer: z.string(),
  vintage: z.number().int().nullable(),
  varietal: z.string(),
  region: z.string(),
  qty: z.number(),
  unitCost: z.number(),
  lineTotal: z.number().nullable().optional(),
  currency: z.string().nullable(),
  format: z.string().nullable(),
  confidence: z.number(),
  lowFields: z.array(LineItemFieldSchema).optional(),
});

const PersistedScanQualitySchema = z.object({
  avgConfidence: z.number(),
  lowConfidenceItems: z.number(),
  totalItems: z.number(),
  manualFallbackTriggered: z.boolean(),
  reason: z
    .enum(["low_confidence", "too_few_items", "both", "arithmetic_mismatch"])
    .optional(),
});

const PersistedArithmeticIssueSchema = z.object({
  type: z.enum([
    "line_mismatch",
    "case_bottle_confusion",
    "currency_mismatch",
    "invoice_total_mismatch",
  ]),
  lineIndex: z.number().optional(),
  message: z.string(),
  expected: z.number().optional(),
  actual: z.number().optional(),
  multiplier: z.number().optional(),
});

const PersistedArithmeticValidationSchema = z.object({
  ok: z.boolean(),
  issues: z.array(PersistedArithmeticIssueSchema),
});

export const PersistedScanSchema = z.object({
  version: z.literal(PERSISTED_SCAN_VERSION),
  data: z.object({
    scanId: z.string().optional(),
    source: z.object({
      distributor: z.string(),
      invoiceNo: z.string(),
      invoiceDate: z.string(),
      parsedAt: z.string(),
    }),
    items: z.array(PersistedLineItemSchema),
    edits: z.record(z.string(), z.literal(true)),
    quality: PersistedScanQualitySchema.optional(),
    arithmetic: PersistedArithmeticValidationSchema.optional(),
  }),
});
