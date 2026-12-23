/**
 * Every grape Terroir can name. Names for the same grape sit on one line, first the one that stands for it.
 * Only an entry made up of these names can show that another grape is absent, so leave a doubtful name out.
 * Written in plain letters, the way a search is compared: no accents, capitals, hyphens or apostrophes.
 */
export const GRAPES: ReadonlyArray<readonly string[]> = [
  // Red
  ["cabernet sauvignon", "cab sauv", "cab sauvignon", "cabernet sauv"], ["cabernet franc", "cab franc"], ["merlot"],
  ["pinot noir", "pinot nero", "spatburgunder", "spaetburgunder", "blauburgunder", "blauer spatburgunder", "pinot negro"],
  ["meunier", "pinot meunier", "schwarzriesling"], ["syrah", "shiraz"], ["durif", "petite sirah", "petite syrah"],
  ["grenache", "grenache noir", "garnacha", "garnacha tinta", "garnacha negra", "garnatxa", "garnatxa negra", "cannonau", "grenache rouge"],
  ["mourvedre", "monastrell", "mataro"], ["carignan", "carignane", "carinena", "carinyena", "mazuelo", "carignano"], ["cinsault", "cinsaut"],
  ["counoise"], ["malbec", "cot"], ["petit verdot"], ["carmenere"], ["tannat"], ["negrette"], ["gamay", "gamay noir"], ["trousseau", "bastardo"], ["poulsard", "ploussard"],
  ["mondeuse", "mondeuse noire"], ["zinfandel", "primitivo", "zin", "tribidrag"], ["pinotage"],
  ["tempranillo", "tinta roriz", "aragonez", "tinta de toro", "tinta del pais", "tinto fino", "cencibel", "ull de llebre"],
  ["graciano"], ["mencia"], ["bobal"], ["listan negro"], ["touriga nacional"], ["touriga franca"], ["tinta barroca"], ["tinto cao"], ["trincadeira"], ["castelao"], ["baga"],
  ["sangiovese", "brunello", "prugnolo gentile", "morellino", "nielluccio"], ["nebbiolo", "spanna", "chiavennasca"], ["barbera"], ["dolcetto"], ["freisa"], ["grignolino"], ["brachetto"], ["ruche"],
  ["montepulciano"], ["aglianico"], ["sagrantino"], ["corvina"], ["corvinone"], ["rondinella"], ["molinara"], ["lagrein"], ["teroldego"], ["schiava", "vernatsch", "trollinger"],
  ["refosco"], ["raboso"], ["canaiolo"], ["colorino"], ["ciliegiolo"], ["nero davola"], ["frappato"], ["nerello mascalese"], ["nerello cappuccio"], ["negroamaro"],
  ["susumaniello"], ["gaglioppo"], ["piedirosso"], ["croatina"], ["blaufrankisch", "lemberger", "kekfrankos"], ["zweigelt"], ["st laurent", "sankt laurent", "saint laurent"], ["dornfelder"],
  ["kadarka"], ["saperavi"], ["plavac mali"], ["xinomavro"], ["agiorgitiko"], ["mavrodaphne"], ["feteasca neagra"],
  // White
  ["chardonnay", "chard"], ["sauvignon blanc", "sauv blanc", "fume blanc"], ["sauvignon gris"],
  ["pinot gris", "pinot grigio", "grauburgunder", "rulander"], ["pinot blanc", "pinot bianco", "weissburgunder"], ["auxerrois"], ["riesling", "rhine riesling"],
  ["welschriesling", "riesling italico", "grasevina", "olaszrizling"], ["chenin blanc", "chenin"], ["semillon"], ["viognier"], ["marsanne"], ["roussanne"],
  ["grenache blanc", "garnacha blanca", "garnatxa blanca"], ["grenache gris", "garnatxa gris"], ["carignan blanc"], ["clairette", "clairette blanche"], ["bourboulenc"], ["picpoul", "piquepoul", "picpoul blanc"],
  ["vermentino", "rolle", "pigato", "favorita"], ["gewurztraminer"], ["savagnin"], ["sylvaner", "silvaner", "gruner silvaner"], ["muller thurgau", "rivaner"], ["scheurebe"], ["kerner"], ["bacchus"], ["huxelrebe"],
  ["aligote"], ["melon de bourgogne"], ["folle blanche"], ["ugni blanc", "trebbiano toscano"], ["colombard"], ["gros manseng"], ["petit manseng"], ["petit courbu"], ["mauzac"], ["jacquere"], ["altesse"], ["chasselas", "fendant", "gutedel"],
  ["muscadelle"], ["muscat blanc", "muscat blanc a petits grains", "moscato bianco", "muscat canelli", "moschato aspro", "gelber muskateller"], ["muscat of alexandria", "zibibbo", "moscatel de alejandria"], ["muscat ottonel"],
  ["gruner veltliner"], ["rotgipfler"], ["zierfandler"], ["furmint"], ["harslevelu"], ["albarino", "alvarinho"], ["loureiro"], ["treixadura", "trajadura"], ["godello", "gouveio"], ["verdejo"], ["verdelho"], ["viura", "macabeo", "macabeu"],
  ["xarel lo", "xarello"], ["parellada"], ["airen"], ["palomino", "palomino fino", "listan blanco"], ["pedro ximenez", "px"], ["hondarrabi zuri"], ["arinto"], ["encruzado"], ["antao vaz"], ["fernao pires"], ["sercial"], ["boal", "bual"],
  ["garganega"], ["cortese"], ["arneis"], ["timorasso"], ["erbaluce"], ["glera"], ["friulano"], ["ribolla gialla", "rebula"], ["picolit"], ["verduzzo"], ["verdicchio"], ["pecorino"], ["passerina"], ["grechetto"],
  ["vernaccia"], ["fiano"], ["falanghina"], ["greco"], ["coda di volpe"], ["carricante"], ["catarratto"], ["grillo"], ["inzolia", "ansonica", "insolia"],
  ["assyrtiko"], ["moschofilero"], ["malagousia"], ["roditis"], ["robola"], ["rkatsiteli"], ["kisi"], ["feteasca alba"], ["torrontes"], ["koshu"],
];

/** Shared first names. Alone they may mean any grape that carries them, and they still rule out every other grape. */
export const FAMILIES: ReadonlyArray<readonly string[]> = [
  ["cabernet", "cab"], ["pinot"], ["muscat", "moscato", "moscatel", "muskateller"], ["malvasia", "malvasia bianca", "malvasia nera", "malvoisie"], ["trebbiano"], ["lambrusco"], ["sauvignon"], ["touriga"],
];

/** Also a place, a food or an everyday word. A search only takes these for a grape when a wine in stock records it. */
export const ALSO_OTHER_WORDS: ReadonlySet<string> = new Set(["montepulciano", "pecorino", "cot", "brunello", "greco", "bacchus", "favorita", "picolit", "zin", "px", "saint laurent"]);
