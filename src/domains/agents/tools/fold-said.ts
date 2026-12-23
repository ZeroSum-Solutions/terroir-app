/** The words without accents or look-alike letters: "VÉGAN" as "VEGAN", "ﬁsh" as "fish". Capitals stay. It must fold as the wine search does, or a word one of them knows is new to the other. */
export const foldSaid = (text: string) => text.replace(/œ/g, "oe").replace(/Œ/g, "Oe").replace(/æ/g, "ae").replace(/Æ/g, "Ae").normalize("NFKD").replace(/\p{M}+/gu, "");
