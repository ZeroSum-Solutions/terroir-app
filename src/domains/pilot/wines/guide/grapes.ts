/**
 * What a wine from one grape is usually like. Written for Terroir from general wine knowledge, and never about one bottle.
 * The keys are the names that stand for each grape in `wine-knowledge/grape-names.ts`, so every other name finds them too.
 * Body, acidity and tannin go from 1 to 5. A white grape has no tannin to speak of, so it is null.
 */
export type GrapeNotes = {
  readonly body: number; readonly acidity: number; readonly tannin: number | null;
  /** What people often taste. */ readonly flavours: readonly string[];
  /** Dishes that this grape is known for, if any. */ readonly classics: readonly string[];
  readonly about: string;
  /** True where dry and sweet wines are both common, so that nothing is said about it. */ readonly variesInSweetness?: true;
};

const red = (body: number, acidity: number, tannin: number, flavours: string[], classics: string[], about: string): GrapeNotes => ({ body, acidity, tannin, flavours, classics, about });
const white = (body: number, acidity: number, flavours: string[], classics: string[], about: string, more: Pick<GrapeNotes, "variesInSweetness"> = {}): GrapeNotes =>
  ({ body, acidity, tannin: null, flavours, classics, about, ...more });

export const GRAPE_NOTES: Readonly<Record<string, GrapeNotes>> = {
  "cabernet sauvignon": red(5, 4, 5, ["blackcurrant", "cedar", "mint"], ["grilled steak", "roast lamb"], "Small berries with thick skins give it deep colour and firm tannins, so it often keeps well. Bordeaux made its name, and it now grows in most warm wine countries."),
  "cabernet franc": red(3, 4, 3, ["raspberry", "bell pepper", "violet"], ["roast chicken with herbs", "goat cheese"], "Lighter and leafier than Cabernet Sauvignon, which is its offspring. It stands alone in the Loire and joins the blend in Bordeaux."),
  "merlot": red(4, 3, 3, ["plum", "black cherry", "chocolate"], ["roast beef", "mushroom dishes"], "Ripens early and gives round, soft wines. It leads the blends on the right bank of Bordeaux, around Saint-Émilion and Pomerol."),
  "pinot noir": red(2, 4, 2, ["red cherry", "raspberry", "forest floor"], ["roast duck", "mushroom risotto"], "Thin skins make it pale, fragrant and hard to grow. It likes cool places, and Burgundy is where most growers look for a model."),
  "syrah": red(5, 3, 4, ["blackberry", "black pepper", "olive"], ["lamb", "barbecue"], "Called Shiraz in Australia. Cooler places give pepper and olive, as in the northern Rhône, and warmer ones give ripe dark fruit."),
  "durif": red(5, 3, 5, ["blueberry", "black pepper", "dark chocolate"], ["barbecued ribs"], "A French cross that found its home in California, where it is called Petite Sirah. The wines are inky and firm."),
  "grenache": red(4, 2, 2, ["strawberry", "white pepper", "dried herbs"], ["slow-cooked lamb", "grilled vegetables"], "Loves heat and dry wind. It gives generous, warm wines with soft tannins and is the heart of many southern Rhône and Spanish blends."),
  "mourvedre": red(5, 3, 5, ["blackberry", "game", "thyme"], ["game stew"], "Needs a long, hot summer to ripen. It brings depth and grip to blends and stands alone in Bandol and, as Monastrell, in south-east Spain."),
  "carignan": red(3, 4, 4, ["cranberry", "dried herbs", "liquorice"], ["sausages"], "Once planted across the Mediterranean for its yield. Old vines in Languedoc, Catalonia and Sardinia show how good it can be."),
  "cinsault": red(2, 3, 2, ["strawberry", "rose", "redcurrant"], ["cold cuts"], "Light, scented and good in the heat. Much of it goes into rosé in the south of France."),
  "malbec": red(5, 3, 3, ["plum", "blackberry", "violet"], ["grilled steak"], "Born in south-west France, where Cahors still grows it. It became Argentina's great red in the high vineyards of Mendoza."),
  "petit verdot": red(5, 4, 5, ["blackberry", "violet", "sage"], ["aged beef"], "A late ripener that Bordeaux uses by the spoonful for colour and grip."),
  "carmenere": red(4, 3, 3, ["blackberry", "green pepper", "cocoa"], ["grilled pork"], "An old Bordeaux grape that was long mistaken for Merlot in Chile, which is now its home."),
  "tannat": red(5, 4, 5, ["blackberry", "liquorice", "smoke"], ["duck confit", "barbecued beef"], "Named for its tannin. It comes from Madiran in France and is the leading red of Uruguay."),
  "gamay": red(2, 4, 1, ["red cherry", "raspberry", "violet"], ["charcuterie", "roast chicken"], "The grape of Beaujolais: juicy, light and easy to drink young, with more depth from its named villages."),
  "zinfandel": red(4, 3, 3, ["raspberry jam", "blackberry", "sweet spice"], ["barbecued ribs", "pizza"], "Ripens to high sugar, so the wines are often warm and full. California calls it Zinfandel and Puglia calls it Primitivo."),
  "pinotage": red(4, 3, 4, ["black plum", "smoke", "earth"], ["barbecue"], "South Africa's own cross of Pinot Noir and Cinsault."),
  "tempranillo": red(4, 3, 4, ["cherry", "leather", "vanilla"], ["roast lamb", "cured ham"], "Spain's best-known red, and the heart of Rioja and Ribera del Duero. Time in oak brings vanilla and leather."),
  "mencia": red(3, 4, 3, ["red cherry", "wild herbs", "wet stone"], ["roast pork"], "Fresh and fragrant, from the hills of Bierzo and Ribeira Sacra in north-west Spain."),
  "touriga nacional": red(5, 3, 5, ["blackberry", "violet", "bergamot"], ["braised beef"], "Portugal's most prized red, with low yields and a strong scent. It is used for port and for dry wines."),
  "sangiovese": red(3, 5, 4, ["sour cherry", "tomato leaf", "dried herbs"], ["pasta with tomato sauce", "grilled steak"], "The soul of Tuscany: Chianti, Brunello di Montalcino and Vino Nobile all depend on it. Its high acidity suits food."),
  "nebbiolo": red(4, 5, 5, ["rose", "tar", "red cherry"], ["braised beef", "truffle dishes"], "Pale in the glass but very firm. Barolo and Barbaresco in Piedmont are made only from it, and they often need years."),
  "barbera": red(3, 5, 1, ["sour cherry", "plum", "liquorice"], ["pizza", "pasta with meat sauce"], "Bright acidity and little tannin make it Piedmont's everyday wine for the table."),
  "dolcetto": red(3, 2, 3, ["black cherry", "almond", "plum"], ["antipasti"], "Soft, dark and made to drink young, in Piedmont."),
  "montepulciano": red(4, 3, 4, ["black cherry", "oregano", "pepper"], ["lasagne"], "A dark grape from central Italy, best known from Abruzzo. It is not the Tuscan town of the same name."),
  "aglianico": red(5, 5, 5, ["black cherry", "smoke", "white pepper"], ["roast lamb"], "Late to ripen and slow to soften, from the volcanic south of Italy: Taurasi and Vulture."),
  "corvina": red(3, 4, 2, ["sour cherry", "almond", "herbs"], ["risotto", "aged cheese"], "The main grape of Valpolicella. Dried before pressing, it becomes the much richer Amarone."),
  "nero davola": red(4, 3, 3, ["black cherry", "plum", "liquorice"], ["aubergine dishes"], "Sicily's leading red, ripe and generous from the island's sun."),
  "blaufrankisch": red(3, 5, 3, ["blackberry", "black pepper", "sour cherry"], ["schnitzel", "goulash"], "Spicy and fresh, from Austria and Hungary."),
  "zweigelt": red(2, 3, 2, ["red cherry", "cinnamon", "raspberry"], ["cold cuts"], "Austria's most planted red: juicy, light and best young."),
  "xinomavro": red(3, 5, 5, ["dried tomato", "olive", "red cherry"], ["lamb with tomato"], "The great red of northern Greece, often compared to Nebbiolo for its pale colour and firm grip."),

  "chardonnay": white(4, 3, ["apple", "lemon", "butter"], ["roast chicken", "lobster"], "It takes on the character of its place and its cellar: lean and stony in Chablis, rich and buttery where oak is used."),
  "sauvignon blanc": white(2, 5, ["gooseberry", "grapefruit", "cut grass"], ["goat cheese", "oysters"], "Sharp and scented. Sancerre in the Loire and Marlborough in New Zealand are its two best-known homes."),
  "riesling": white(2, 5, ["lime", "green apple", "petrol"], ["spicy Thai food", "roast pork"], "Made in every style from bone dry to very sweet, and able to age for decades. The label, or the alcohol, often hints at which.", { variesInSweetness: true }),
  "pinot gris": white(3, 3, ["pear", "lemon", "honey"], ["seafood pasta"], "Called Pinot Grigio in Italy, where it is light and crisp. In Alsace it is richer and can be off-dry."),
  "pinot blanc": white(3, 3, ["apple", "pear", "almond"], ["quiche"], "Gentle and round, from Alsace, Germany and north Italy."),
  "chenin blanc": white(3, 5, ["quince", "apple", "honey"], ["pork with apples"], "Dry, sweet or sparkling: the Loire makes all three, and South Africa grows the most.", { variesInSweetness: true }),
  "semillon": white(4, 3, ["lemon", "wax", "honey"], ["rich fish dishes"], "Full and waxy. It joins Sauvignon Blanc in white Bordeaux and is the main grape of Sauternes. Hunter Valley makes a light, long-lived one."),
  "viognier": white(5, 2, ["apricot", "peach", "honeysuckle"], ["mild curry"], "Lush and perfumed, with low acidity. Condrieu in the northern Rhône is its classic home."),
  "marsanne": white(4, 2, ["pear", "honeysuckle", "almond"], ["crab"], "Broad and nutty, a pillar of white wines from the Rhône."),
  "roussanne": white(4, 4, ["pear", "herbal tea", "honey"], ["veal"], "Fresher and more scented than Marsanne, its partner in the Rhône."),
  "vermentino": white(3, 4, ["lime", "green apple", "sea salt"], ["grilled fish", "pesto"], "A coastal white with a pleasant bitter edge, from Sardinia, Liguria and Provence."),
  "gewurztraminer": white(4, 2, ["lychee", "rose", "ginger"], ["Munster cheese", "spicy dishes"], "One of the most scented grapes of all, best known from Alsace. Some are dry and some are sweet.", { variesInSweetness: true }),
  "sylvaner": white(2, 4, ["green apple", "herbs", "citrus"], ["asparagus"], "Quiet and earthy, at its best in Franken in Germany."),
  "gruner veltliner": white(3, 4, ["white pepper", "lime", "green apple"], ["schnitzel", "asparagus"], "Austria's signature white, with a peppery note. Light ones are for now and the best from the Wachau can age."),
  "albarino": white(3, 5, ["peach", "lime", "sea salt"], ["shellfish", "grilled fish"], "A bright Atlantic white from Rías Baixas in Spain and, as Alvarinho, from northern Portugal."),
  "verdejo": white(3, 4, ["lime", "fennel", "grass"], ["tapas"], "The white of Rueda in Spain, fresh with a bitter almond finish."),
  "godello": white(4, 4, ["apple", "lemon", "wet stone"], ["scallops"], "A textured white from north-west Spain that was nearly lost and then replanted."),
  "viura": white(3, 3, ["lemon", "almond", "honeydew"], ["salt cod"], "The main white of Rioja and, as Macabeo, a part of cava."),
  "assyrtiko": white(3, 5, ["lemon", "salt", "wet stone"], ["grilled octopus"], "Keeps its acidity in fierce heat, most famously on the volcanic soil of Santorini."),
  "garganega": white(3, 4, ["lemon", "almond", "white peach"], ["risotto"], "The grape of Soave, near Verona."),
  "cortese": white(2, 4, ["lemon", "green apple", "almond"], ["grilled fish"], "The crisp white of Gavi in Piedmont."),
  "fiano": white(4, 3, ["hazelnut", "pear", "honey"], ["seafood pasta"], "A characterful white from Campania in southern Italy."),
  "melon de bourgogne": white(1, 5, ["lemon", "sea salt", "green apple"], ["oysters", "mussels"], "The grape of Muscadet, on the Atlantic end of the Loire."),
  "furmint": white(3, 5, ["quince", "apple", "honey"], ["foie gras", "blue cheese"], "The main grape of Tokaj in Hungary, for its famous sweet wines and for newer dry ones.", { variesInSweetness: true }),
  "torrontes": white(3, 3, ["peach", "rose", "lemon peel"], ["empanadas"], "Argentina's own white: it smells sweet and usually tastes dry."),
  "muscat blanc": white(2, 3, ["orange blossom", "grape", "peach"], ["fruit tart"], "One of the oldest known grapes, and one of the few whose wine smells of grapes. Often sweet, sometimes dry.", { variesInSweetness: true }),
};
