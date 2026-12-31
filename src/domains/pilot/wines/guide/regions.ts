/**
 * Where wines come from, in a few lines each. Written for Terroir from general wine knowledge. `names` are what a label or a
 * catalog may say, in plain small letters: the region and the best-known places inside it. `countries` keep apart places that
 * share a name, such as Rioja in Spain and La Rioja in Argentina.
 */
export type RegionNotes = {
  readonly name: string; readonly names: readonly string[]; readonly countries: readonly string[];
  readonly climate: string; readonly about: string; readonly knownFor: string;
};
const FRANCE = ["france", "francia", "frankreich"], ITALY = ["italy", "italia", "italie", "italien"], SPAIN = ["spain", "espana", "espagne", "spanien"];
const GERMANY = ["germany", "deutschland", "allemagne"], PORTUGAL = ["portugal"], USA = ["united states", "usa", "us", "united states of america"], AUSTRALIA = ["australia"];

export const REGION_NOTES: Readonly<Record<string, RegionNotes>> = {
  bordeaux: {
    name: "Bordeaux", countries: FRANCE,
    names: ["bordeaux", "medoc", "haut medoc", "margaux", "pauillac", "saint julien", "st julien", "saint estephe", "st estephe", "saint emilion", "st emilion", "pomerol", "graves", "pessac leognan", "sauternes", "barsac", "fronsac", "entre deux mers", "moulis", "listrac"],
    climate: "Mild and damp, near the Atlantic", knownFor: "Red blends of Cabernet Sauvignon and Merlot, dry whites, and sweet Sauternes",
    about: "Two rivers divide it. Gravel on the left bank holds the warmth that Cabernet Sauvignon needs, and the clay and limestone of the right bank suit Merlot. Almost every wine is a blend, which lets a grower answer a difficult year. The Médoc was ranked in 1855, and that list is still printed on labels.",
  },
  burgundy: {
    name: "Burgundy", countries: FRANCE,
    names: ["burgundy", "bourgogne", "chablis", "cote de nuits", "cote de beaune", "cote d or", "cote chalonnaise", "maconnais", "macon", "gevrey chambertin", "vosne romanee", "chambolle musigny", "nuits saint georges", "pommard", "volnay", "meursault", "puligny montrachet", "chassagne montrachet", "beaune", "pouilly fuisse", "mercurey"],
    climate: "Cool, with cold winters and warm summers", knownFor: "Red Pinot Noir and white Chardonnay, each named for its plot of land",
    about: "Monks mapped these slopes in the Middle Ages, plot by plot, and the plots still carry their names. The ranks go by the land: regional, village, premier cru and grand cru. Many growers share one vineyard, so the maker's name matters as much as the place.",
  },
  beaujolais: {
    name: "Beaujolais", countries: FRANCE, names: ["beaujolais", "morgon", "fleurie", "moulin a vent", "brouilly", "cote de brouilly", "julienas", "chenas", "chiroubles", "regnie", "saint amour"],
    climate: "Mild, with warm summers", knownFor: "Juicy red Gamay",
    about: "Granite hills just south of Burgundy. Whole bunches often start to ferment uncrushed, which gives bright fruit and little tannin. Ten villages, among them Morgon and Fleurie, put their own name on the label and make the deepest wines.",
  },
  champagne: {
    name: "Champagne", countries: FRANCE, names: ["champagne", "montagne de reims", "cote des blancs", "vallee de la marne", "cote des bar"],
    climate: "Cold for vines, at their northern edge", knownFor: "Sparkling wine that ferments a second time in its bottle",
    about: "Chalk soil and a cool climate give sharp, light base wines. A second fermentation in the bottle makes the bubbles, and months or years on the yeast add the taste of bread. Most bottles blend several years. A year on the label means that the house thought it good enough to stand alone.",
  },
  loire: {
    name: "Loire Valley", countries: FRANCE, names: ["loire", "loire valley", "vallee de la loire", "val de loire", "sancerre", "pouilly fume", "vouvray", "chinon", "bourgueil", "saumur", "saumur champigny", "anjou", "muscadet", "savennieres", "touraine", "menetou salon"],
    climate: "Cool, milder toward the sea", knownFor: "Crisp Sauvignon Blanc, Chenin Blanc in every style, and leafy Cabernet Franc",
    about: "The vineyards follow France's longest river to the Atlantic, so the wines change on the way: Sauvignon Blanc upstream in Sancerre, Chenin Blanc and Cabernet Franc in the middle, and Muscadet by the sea.",
  },
  alsace: {
    name: "Alsace", countries: FRANCE, names: ["alsace"], climate: "Cool but sunny and dry, behind the Vosges mountains", knownFor: "Scented whites such as Riesling, Gewurztraminer and Pinot Gris",
    about: "The mountains keep the rain away, which makes it one of the driest wine regions of France. Unlike most of the country, it names the grape on the label. Some wines are dry and some are not, so look for a sweetness scale on the back.",
  },
  rhone: {
    name: "Rhône Valley", countries: FRANCE, names: ["rhone", "rhone valley", "vallee du rhone", "cotes du rhone", "northern rhone", "southern rhone", "hermitage", "crozes hermitage", "cote rotie", "condrieu", "cornas", "saint joseph", "chateauneuf du pape", "gigondas", "vacqueyras", "tavel", "ventoux", "luberon"],
    climate: "Mild in the north, hot and windy in the south", knownFor: "Peppery Syrah in the north and warm Grenache blends in the south",
    about: "Two regions in one. In the north Syrah grows alone on steep terraces above the river. In the south, on hot stony plains, Grenache leads blends of many grapes, as in Châteauneuf-du-Pape. The mistral wind dries the vines and keeps them healthy.",
  },
  provence: {
    name: "Provence", countries: FRANCE, names: ["provence", "cotes de provence", "bandol", "cassis", "coteaux d aix en provence"], climate: "Hot, dry and windy, by the Mediterranean", knownFor: "Pale, dry rosé, and firm red Bandol",
    about: "The oldest wine region of France: Greek settlers planted vines near Marseille about 2,600 years ago. Most of what it makes today is pale, dry rosé. Bandol, on the coast, makes serious reds from Mourvèdre.",
  },
  languedoc: {
    name: "Languedoc and Roussillon", countries: FRANCE, names: ["languedoc", "languedoc roussillon", "roussillon", "corbieres", "minervois", "faugeres", "saint chinian", "pic saint loup", "fitou", "picpoul de pinet", "limoux", "pays d oc", "banyuls"],
    climate: "Hot and dry, by the Mediterranean", knownFor: "Generous red blends, good value, and sweet wines from Roussillon",
    about: "A wide arc of vineyards from the Rhône to Spain. It once made France's everyday wine in bulk. Growers have since moved up into the hills, where old Carignan, Grenache and Syrah give wines with much more character.",
  },
  piedmont: {
    name: "Piedmont", countries: ITALY, names: ["piedmont", "piemonte", "barolo", "barbaresco", "langhe", "asti", "alba", "roero", "gavi", "monferrato"], climate: "Cold winters, warm summers and autumn fog", knownFor: "Barolo and Barbaresco from Nebbiolo, juicy Barbera, and sweet Moscato d'Asti",
    about: "Steep hills at the foot of the Alps. Nebbiolo ripens so late that the autumn fog is said to have named it. Barolo and Barbaresco come from it alone and are kept for years before sale. Barbera and Dolcetto are what people here drink meanwhile.",
  },
  tuscany: {
    name: "Tuscany", countries: ITALY, names: ["tuscany", "toscana", "chianti", "chianti classico", "brunello di montalcino", "montalcino", "vino nobile di montepulciano", "bolgheri", "maremma", "san gimignano", "carmignano", "morellino di scansano"],
    climate: "Warm and dry, cooler in the hills", knownFor: "Sangiovese in Chianti and Brunello, and coastal blends from Bolgheri",
    about: "Sangiovese grows on almost every hill, and each place gives it another name and another strength. On the coast at Bolgheri, growers planted Bordeaux grapes in the last century. Those wines broke the local rules, sold as simple table wine, and became known as Super Tuscans.",
  },
  veneto: {
    name: "Veneto", countries: ITALY, names: ["veneto", "valpolicella", "amarone", "amarone della valpolicella", "soave", "prosecco", "valdobbiadene", "conegliano", "bardolino"], climate: "Mild, between the Alps and the Adriatic", knownFor: "Prosecco, Soave, Valpolicella and the powerful Amarone",
    about: "One of Italy's largest makers of wine. For Amarone, grapes are dried for months before they are pressed, which gives a rich, strong and dry red. Prosecco makes its bubbles in a tank, so it stays light and fruity.",
  },
  sicily: {
    name: "Sicily", countries: ITALY, names: ["sicily", "sicilia", "etna", "vittoria", "marsala", "pantelleria", "terre siciliane"], climate: "Hot and dry, cool high up on Etna", knownFor: "Nero d'Avola, fresh reds and whites from Mount Etna, and Marsala",
    about: "The island has sun to spare, so the height of a vineyard matters most. On the black volcanic slopes of Etna, old vines grow up to about 1,000 metres and give pale, fine reds that surprise anyone who expects the hot south.",
  },
  rioja: {
    name: "Rioja", countries: SPAIN, names: ["rioja", "la rioja", "rioja alta", "rioja alavesa", "rioja oriental", "rioja baja"], climate: "Mild, sheltered by mountains", knownFor: "Tempranillo aged in oak",
    about: "Here the label tells how long a wine was kept before sale: Crianza at least two years, Reserva three and Gran Reserva five, partly in oak barrels. So the winery does much of the waiting for you.",
  },
  ribera: {
    name: "Ribera del Duero", countries: SPAIN, names: ["ribera del duero", "ribera"], climate: "Hot days and cold nights, on a high plateau", knownFor: "Dark, powerful Tempranillo",
    about: "Vineyards lie at about 700 to 1,000 metres. The summer sun gives ripe fruit and thick skins, and the cold nights keep it fresh. Tempranillo is called Tinto Fino here and is darker and firmer than in Rioja.",
  },
  priorat: {
    name: "Priorat", countries: SPAIN, names: ["priorat", "priorato"], climate: "Hot and dry, in steep hills", knownFor: "Intense reds from old Grenache and Carignan",
    about: "Vines on steep slopes of dark slate must send their roots deep to find water, and each gives very little fruit. The area was half forgotten until a small group of growers revived it at the end of the 1980s.",
  },
  galicia: {
    name: "Galicia", countries: SPAIN, names: ["galicia", "rias baixas", "ribeira sacra", "valdeorras", "ribeiro"], climate: "Cool, green and wet, by the Atlantic", knownFor: "Salty, bright Albariño",
    about: "Spain's rainy corner. In Rías Baixas vines are often trained high on granite posts, so that the sea air can dry the grapes. Inland, in Ribeira Sacra, terraces drop steeply to the river.",
  },
  douro: {
    name: "Douro", countries: PORTUGAL, names: ["douro", "porto", "port", "vale do douro", "douro valley"], climate: "Very hot and dry in summer, cold in winter", knownFor: "Port, and dry reds from the same terraces",
    about: "Stone terraces climb the river valley, which was marked out by law in 1756 and is among the oldest protected wine regions. For port, spirit is added while the wine still ferments. That stops it, and leaves it sweet and strong.",
  },
  alentejo: {
    name: "Alentejo", countries: PORTUGAL, names: ["alentejo", "alentejano"], climate: "Hot and dry", knownFor: "Ripe, soft red blends",
    about: "Wide plains of cork oaks, wheat and vines in the south of Portugal. Some cellars still ferment wine in large clay jars, a method that goes back to Roman times.",
  },
  mosel: {
    name: "Mosel", countries: GERMANY, names: ["mosel", "mosel saar ruwer", "saar", "ruwer"], climate: "Cool, with sun caught by steep slopes", knownFor: "Light, long-lived Riesling, dry or sweet",
    about: "Some of the steepest vineyards in the world lean over the river. The slate stores the day's warmth for the night. A low alcohol, such as 8 percent, usually means that sweetness was left in, and the word trocken means dry.",
  },
  rheingau: {
    name: "Rheingau", countries: GERMANY, names: ["rheingau"], climate: "Cool, on slopes that face south", knownFor: "Dry, firm Riesling",
    about: "For a short stretch the Rhine flows west, and the whole right bank faces the sun. Riesling has been at home here for centuries.",
  },
  napa: {
    name: "Napa Valley", countries: USA, names: ["napa", "napa valley", "oakville", "rutherford", "stags leap district", "howell mountain", "st helena", "calistoga"], climate: "Warm and dry, cooled by morning fog", knownFor: "Rich Cabernet Sauvignon",
    about: "A narrow valley about 50 kilometres long. Fog from the bay cools its southern end, and the north is hotter. In 1976 a Napa Cabernet and a Napa Chardonnay came first in a blind tasting in Paris, ahead of famous French wines.",
  },
  sonoma: {
    name: "Sonoma", countries: USA, names: ["sonoma", "sonoma county", "sonoma coast", "russian river valley", "dry creek valley", "alexander valley"], climate: "Cool by the ocean, warm inland", knownFor: "Pinot Noir and Chardonnay near the coast, and Zinfandel inland",
    about: "Larger and more varied than its neighbour Napa. Pacific fog cools the coast and the Russian River Valley. Dry Creek Valley is warmer and keeps old Zinfandel vines.",
  },
  oregon: {
    name: "Willamette Valley", countries: USA, names: ["willamette valley", "oregon", "dundee hills"], climate: "Cool, with dry summers", knownFor: "Pinot Noir",
    about: "Growers came in the 1960s because the weather reminded them of Burgundy, and planted Pinot Noir. Most wineries are still small.",
  },
  mendoza: {
    name: "Mendoza", countries: ["argentina"], names: ["mendoza", "uco valley", "valle de uco", "lujan de cuyo"], climate: "Dry and sunny, at high altitude", knownFor: "Malbec",
    about: "A desert at the foot of the Andes, watered by melted snow. Many vineyards lie above 900 metres. The strong sun ripens the grapes and the cold nights keep them fresh.",
  },
  maipo: {
    name: "Central Valley of Chile", countries: ["chile"], names: ["maipo", "maipo valley", "colchagua", "colchagua valley", "rapel", "maule", "curico", "central valley", "valle central"], climate: "Warm and dry, with cool nights", knownFor: "Cabernet Sauvignon and Carmenère",
    about: "Vineyards lie between the Andes and the coastal hills, and cool air comes from both. Chile is one of the few wine countries that the phylloxera louse never reached, so many vines grow on their own roots.",
  },
  barossa: {
    name: "Barossa", countries: AUSTRALIA, names: ["barossa", "barossa valley", "eden valley"], climate: "Warm and dry", knownFor: "Rich Shiraz from very old vines",
    about: "Settlers planted vines here in the 1840s, and some of them still bear fruit. The valley floor gives full, dark Shiraz. Eden Valley, higher and cooler, is known for lime-scented Riesling.",
  },
  marlborough: {
    name: "Marlborough", countries: ["new zealand"], names: ["marlborough", "wairau valley", "awatere valley"], climate: "Cool, sunny and dry", knownFor: "Vivid Sauvignon Blanc",
    about: "Modern planting began in 1973. Long sunny days and cold nights give Sauvignon Blanc its loud scent of passion fruit and grass, and it now makes most of New Zealand's wine.",
  },
  stellenbosch: {
    name: "Stellenbosch", countries: ["south africa"], names: ["stellenbosch", "coastal region", "paarl", "swartland", "franschhoek"], climate: "Warm, with sea breezes", knownFor: "Cabernet blends, Chenin Blanc and Pinotage",
    about: "Mountains and sea winds shape the vineyards east of Cape Town, where vines have grown since the 1600s.",
  },
  wachau: {
    name: "Wachau", countries: ["austria", "osterreich"], names: ["wachau", "kamptal", "kremstal"], climate: "Warm days and cold nights, by the Danube", knownFor: "Dry Grüner Veltliner and Riesling",
    about: "Stone terraces above the Danube. In the Wachau, three words tell the strength of a wine: Steinfeder is the lightest, Federspiel is in the middle, and Smaragd is the ripest.",
  },
  tokaj: {
    name: "Tokaj", countries: ["hungary", "magyarorszag"], names: ["tokaj", "tokaji", "tokaj hegyalja"], climate: "Warm, with misty autumns", knownFor: "Golden sweet Aszú wines",
    about: "Autumn mist from two rivers brings a mould that shrivels the grapes and concentrates their sugar. The result has been famous for centuries, and its vineyards were ranked in the 1700s.",
  },
  santorini: {
    name: "Santorini", countries: ["greece", "hellas"], names: ["santorini"], climate: "Hot, dry and very windy", knownFor: "Salty, sharp Assyrtiko",
    about: "Growers weave the vines into low baskets on the volcanic ground, to protect the grapes from the wind. Some roots are very old, because phylloxera can't live in that soil.",
  },
};
