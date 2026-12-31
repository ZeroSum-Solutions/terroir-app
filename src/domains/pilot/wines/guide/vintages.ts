/**
 * What the weather did in a region in one year, in a line. It is about the region as a whole: a grower can do well in a hard
 * year. A year that isn't here has no note, and the page then says nothing about it. The keys are those of `regions.ts`.
 */
export const VINTAGE_NOTES: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  bordeaux: {
    2003: "The heatwave year: very ripe, soft wines, many of them for early drinking.", 2005: "Dry and sunny. Firm, deep wines with a long life.",
    2009: "Warm and generous, with ripe fruit and soft tannins.", 2010: "Dry with cool nights. Powerful, fresh wines made to last.",
    2013: "Cold and wet, with a small crop. Light wines to drink early.", 2015: "Hot and dry, with rain in time. Rich, balanced wines.",
    2016: "A wet spring, then a long dry summer. Fresh, structured wines with a long life.", 2017: "A hard frost in April cut the crop. Lighter, fresh wines.",
    2018: "Mildew in spring, then a hot, dry summer. Ripe, full wines.", 2019: "Hot and dry, with rain before the harvest. Ripe fruit with freshness.",
    2020: "An early, dry year. Concentrated wines with freshness.", 2021: "Frost, mildew and a cool summer. Lighter wines in a classic style.",
    2022: "Very hot and dry. Small berries and rich, concentrated wines.",
  },
  burgundy: {
    2003: "The heatwave year: unusually ripe wines.", 2005: "Dry and sunny. Structured reds with a long life.", 2010: "A small crop of fresh, precise wines.",
    2015: "Warm and dry. Ripe, generous reds.", 2016: "Severe April frost made the crop very small. Fresh, fine wines.", 2017: "A good-sized crop of supple, open wines.",
    2018: "Hot and dry. Ripe reds and a large crop.", 2019: "Hot and dry with a smaller crop. Concentrated wines.", 2020: "A very early harvest. Deep reds and fresh whites.",
    2021: "April frost took much of the crop. Light, fresh wines in an older style.", 2022: "Hot and sunny, with enough rain for a good crop.",
  },
  champagne: {
    2002: "Dry and balanced, and a year that many houses chose to bottle alone.", 2003: "Frost and a heatwave: a tiny crop of rich wines.",
    2008: "Cool until a fine September. High acidity and a long life.", 2012: "A difficult spring, then a warm summer. A small crop of rich, fresh wines.",
    2018: "A hot year with a large, healthy crop.", 2021: "Frost and mildew. A very small crop.",
  },
  rhone: {
    2003: "The heatwave year: very ripe wines.", 2010: "A small crop with depth and freshness, north and south.", 2015: "Hot and dry. Powerful northern reds.",
    2016: "An outstanding year in the south: ripe, deep and balanced.", 2017: "A dry year with a small crop, above all for Grenache.", 2019: "Hot and dry. Rich, concentrated wines.",
    2021: "Spring frost and a cooler summer. Lighter, fresher wines.",
  },
  piedmont: {
    2010: "A long, cool season. Classic, firm wines for keeping.", 2014: "A cool, rainy summer. Lighter wines.", 2016: "A long, even season. Fragrant, firm wines with a long life.",
    2017: "Hot and very dry, with an early harvest. Ripe wines.", 2018: "A rainy spring and a lighter, more open style.", 2019: "A cooler, classic year with firm tannins.",
  },
  tuscany: {
    2010: "A cool year that ripened slowly. Classic wines for keeping.", 2014: "A cool, wet summer. Lighter wines.", 2015: "Warm and sunny. Ripe, generous wines.",
    2016: "Warm days and cool nights. Balanced, fresh wines with a long life.", 2017: "Hot, with a long drought. A small crop of rich wines.", 2019: "Warm and even. Balanced, fragrant wines.",
  },
  rioja: {
    2001: "A small, concentrated crop with a long life.", 2004: "A fine end to the season. Structured wines.", 2010: "Dry and even, with healthy fruit. Balanced wines for keeping.",
    2013: "Cool and wet. Lighter wines.", 2017: "April frost cut the crop sharply.",
  },
  napa: {
    2011: "Unusually cool and wet. Leaner wines.", 2013: "Dry and even. Powerful wines.", 2016: "A mild, even year. Balanced wines.",
    2017: "Heat in September and wildfires in October, when most grapes were already in.", 2018: "A long, mild season and a large crop.", 2020: "Drought, heat and wildfires. Many wineries made less red wine or none.",
  },
  mosel: {
    2003: "The heatwave year: very ripe, soft wines.", 2010: "High acidity and a small crop.", 2015: "Warm and dry. Ripe wines with good acidity.",
    2018: "Hot, sunny and a large crop. Generous wines.", 2021: "Cool and late. Light wines with bright acidity.",
  },
};
