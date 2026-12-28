/**
 * General wine vocabulary for telling a producer from its wine when a list writes both in one column. Everything is
 * folded: lower case, no accents, hyphens as spaces. None of it comes from anybody's list.
 */
const list = (text: string) => text.split("|").map((item) => item.trim()).filter(Boolean);

/** Places, appellations and grapes. A producer's name ends where one of these starts. */
export const PLACES = list(`
aligote|aloxe corton|alsace|altenberg|amarone|anjou|apremont|arbois|asti|auxey duresses|bandol|barbaresco|barbera|bardolino|barolo|barossa|
batard montrachet|beaujolais|beaune|bianco di|bienvenues batard montrachet|blagny|bolgheri|bonnes mares|bonnezeaux|bordeaux|bourgogne|bourgueil|bouzeron|
bouzy|bramaterra|brouilly|brunello di montalcino|cabardes|cabernet franc|cabernet sauvignon|cahors|cairanne|campania|canavese|carema|carignan|cassis|
cerasuolo|chablis|chambertin|chambolle musigny|champagne|chapelle chambertin|chardonnay|charmes chambertin|chassagne montrachet|chateauneuf du pape|chenas|chenin|
chevalier montrachet|cheverny|chianti|chinon|chiroubles|chorey les beaune|cinsault|clos de la roche|clos de tart|clos de vougeot|clos des lambrays|clos saint denis|
clos st denis|clos vougeot|collioure|condrieu|corbieres|corbina|cornas|corse|corton|corton charlemagne|corvina|costieres de nimes|cote chalonnaise|cote de beaune|cote de brouilly|
cote de nuits|cote de nuits villages|cote d or|cote roannaise|cote rotie|coteaux bourguignons|coteaux champenois|coteaux d aix en provence|coteaux du layon|coteaux du loir|
coteaux du vendomois|cotes catalanes|cotes de bordeaux|cotes de provence|cotes du jura|cotes du rhone|cotes du roussillon|cour cheverny|cremant|criots batard montrachet|
crozes hermitage|dolcetto|douro|echezeaux|entre deux mers|erbaluce|etna|falanghina|faugeres|fiano|fixin|fleurie|franciacorta|freisa|friulano|friuli|fronton|gamay|gattinara|
gevrey chambertin|gewurztraminer|ghemme|gigondas|givry|grands echezeaux|graves|greco|grenache|grignolino|griotte chambertin|gruner veltliner|haut medoc|hautes cotes de beaune|
hautes cotes de nuits|hermitage|irouleguy|jasnieres|julienas|jura|la grande rue|la romanee|la tache|ladoix|lalande de pomerol|lambrusco|langhe|languedoc|latricieres chambertin|
les baux de provence|limoux|lirac|listrac|loire|macon|macvin|madeira|madiran|malbec|malvasia|maranges|marcillac|margaux|marsala|marsannay|maury|mavrodaphne|mazis chambertin|mazoyeres chambertin|
medoc|menetou salon|mercurey|merlot|meursault|minervois|monbazillac|montagny|montecucco|montefalco|montepulciano|monthelie|montlouis|montrachet|morellino|morey saint denis|morey st denis|
morgon|mosel|moulin a vent|moulis|mourvedre|muscadet|muscat|musigny|napa valley|nebbiolo|nerello|nero d avola|nizza|nuits saint georges|nuits st georges|palette|patrimonio|pauillac|
pernand vergelesses|pessac leognan|petit chablis|picpoul|pinot blanc|pinot bianco|pinot grigio|pinot gris|pinot meunier|pinot nero|pinot noir|pomerol|pommard|porto|pouilly fuisse|pouilly fume|
pouilly loche|pouilly vinzelles|priorat|primitivo|prosecco|provence|puligny montrachet|quarts de chaume|quincy|rasteau|recioto|regnie|reuilly|ribeira sacra|ribera del duero|ribolla|richebourg|riesling|rioja|
roero|romanee conti|romanee saint vivant|romanee st vivant|rosso di|rosso toscana|roussanne|roussette|ruchottes chambertin|rueda|rully|russian river|sagrantino|saint amour|saint aubin|saint bris|saint chinian|
saint emilion|saint estephe|saint joseph|saint julien|saint nicolas de bourgueil|saint peray|saint pourcain|saint romain|saint veran|sancerre|sangiovese|santenay|saumur|saumur champigny|
sauternes|sauvignon|savagnin|savennieres|savigny les beaune|savoie|sherry|sicilia|soave|sonoma|st amour|st aubin|st emilion|st estephe|st joseph|st julien|st romain|st veran|syrah|taurasi|tavel|tempranillo|
terre siciliane|timorasso|tokaji|toscana|touraine|trebbiano|trousseau|umbria|vacqueyras|valais|valdeorras|valle d aosta|valpolicella|valtellina|vermentino|vernaccia|vin de france|vin de pays|vin jaune|vino nobile|viognier|vire clesse|
volnay|vosne romanee|vougeot|vouvray|willamette valley|xinomavro|zinfandel|abruzzo|alto adige|irancy|vaucluse|alpilles|ardeche|herault|gard|bouches du rhone|pays d oc|pays d herault|vin des allobroges|allobroges|conegliano|valdobbiadene|colli|conca de barbera|penedes|mendoza|marlborough|central otago|santa barbara|santa cruz|dogliani|lazio|marche|piemonte|puglia|sardegna|veneto|igt|igp|aoc|doc|docg`);

/** Words for a style, a cuvée or a parcel. They start the wine's name too, but some also sit inside producer names. */
export const STYLES = list(`
rose|rosato|rouge|rosso|blanc|blancs|bianco|blanc de blancs|blanc de noirs|blanc de noir|brut|extra brut|brut nature|demi sec|sec|cuvee|grand cru|premier cru|1er cru|1er|grand vin|millesime|
reserve|riserva|gran reserva|reserva|vieilles vignes|vv|vigna|special club|collection|tradition|solera|perpetuelle|lieu dit|magnum|nv|n a|vintage|tasting|selection|cristal|plenitude|comtes de champagne|base|
extra dry|expression|saignee|passito|spumante|metodo classico|petillant|pet nat|orange|ratafia|marc|grappa|eau de vie|fine`);

/** A producer never ends on one of these, and is never only these. */
export const JOINERS = new Set(list("&|et|and|e|y|und|de|du|des|d|di|da|del|della|dei|degli|la|le|les|l|the|von|van|zu|a|au|aux|of"));
export const HOUSE_WORDS = new Set(list(`domaine|domaines|dom|chateau|ch|clos|maison|famille|cave|caves|cellier|mas|bastide|cheval|ferme|champagne|vignoble|vignobles|vigneron|vignerons|weingut|bodega|bodegas|cantina|cantine|
azienda|agricola|az|agr|tenuta|tenute|fattoria|podere|poderi|castello|cascina|casa|ca|villa|fratelli|flli|marchesi|marchese|marquis|comte|comtes|conte|conti|baron|barone|quinta|estate|winery|vineyard|vineyards|wine|wines|cellars|saint|sainte|san|santa|st`));

/** After a name these still belong to it: "Exemple & Fils", "Exemple Fils", "Example Wine Co.". */
export const FAMILY_ENDINGS = new Set(list("fils|fille|filles|cie|freres|frere|soeurs|pere|co|company|cellars|vineyards|vineyard|winery|estate|estates|wines|figli|figlio|sons|hijos|bros|brothers|inc|ltd"));

/** After a name these start the wine: "Guy Exemple La Tradition". */
export const ARTICLES = new Set(list("le|la|les|l|il|lo|i|gli"));

/** First names: alone they never name a producer, and followed by a surname they usually do. */
export const FIRST_NAMES = new Set(list(`
adrien|agnes|alain|albert|aldo|alessandro|alex|alexandre|alexis|alfred|alice|amaury|andre|andrea|anne|antoine|anthony|antonio|armand|arnaud|arnaldo|auguste|aurelien|aurelie|bartolo|bastien|beatrice|benedicte|benjamin|benoit|
bernard|bertrand|brigitte|bruno|camille|carlo|caroline|catherine|cecile|cedric|celine|charles|charlotte|chantal|christian|christine|christophe|claire|claude|clement|colette|cristian|cyril|daniel|david|delphine|denis|didier|dominique|
edmond|edouard|elena|elio|elisa|elisabeth|elise|emidio|emile|emilien|emmanuel|enrico|enzo|eric|ernest|etienne|eugene|fabien|fabrice|fabio|felix|ferdinand|florent|florian|franck|francesco|francis|franco|francois|francoise|frank|frederic|
gabriel|gaspard|geoffroy|george|georges|gerard|germain|giacomo|gianfranco|gianni|gilbert|gilles|giorgio|giovanni|giulia|giuseppe|gregory|guido|guillaume|guy|helene|henri|herve|hubert|hugues|igor|isabelle|jacques|jacky|james|jane|jean|jeremy|jerome|jo|joel|johannes|john|
jonathan|jose|joseph|juan|jules|julia|julie|julien|justin|karl|kevin|laurent|leon|leonard|lorenzo|louis|luca|lucia|luciano|lucie|lucien|ludovic|luigi|marc|marcel|marco|margaux|maria|marie|mario|marion|mark|martin|massimo|mathieu|matthieu|matteo|maurice|maxime|michael|michel|michele|muriel|
nadine|nathalie|nicolas|noel|olga|olivier|paolo|pascal|patrice|patrick|patrizia|paul|peter|philippe|philip|pierre|pietro|raphael|raymond|regis|remi|remy|rene|richard|robert|roberto|roger|roland|romain|romano|sebastien|serge|simon|sophie|teresa|susana|stefano|stephane|stephen|sylvain|sylvie|theo|theophile|
thibaud|thibault|thierry|thomas|tom|tony|ulysse|valentin|valentina|valerie|veronique|victor|vincent|virginie|vittorio|walter|william|xavier|yann|yves|yvon|yvonne`));
