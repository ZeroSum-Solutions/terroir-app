# Notices

No licence is granted for the Terroir source code. All rights reserved.

Third-party material in this repository:

- **LWIN.** `src/lib/wine-intelligence/fixtures/voice-eval-inventory.json` holds 250 wine names and LWIN identifiers. LWIN is the Liv-ex Wine Identification Number, (c) Liv-ex Ltd, licensed under Creative Commons Attribution 4.0 (https://creativecommons.org/licenses/by/4.0/). Changes: 250 rows were selected and reformatted as JSON. Source: https://www.liv-ex.com/lwin/
- **X-Wines.** The dataset itself is not in this repository. `scripts/seed-xwines.ts` loads a downloaded copy into a database. Grape names in `src/lib/wine-intelligence/fixtures/demo-tenant-vocabulary.json` and single wines in tests come from it. Its licence is CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). Its authors ask that published work cites their paper: de Azambuja et al., "X-Wines: A Wine Dataset for Recommender Systems and Machine Learning", Big Data and Cognitive Computing 2023, 7(1), 20, https://doi.org/10.3390/bdcc7010020. The licence and readme of the source do not mention photos of labels, so this entry does not cover them. Source: https://github.com/rogerioxavier/X-Wines
- **Fonts.** Funnel Display and Host Grotesk in `src/app/fonts/`, under the SIL Open Font License, from Google Fonts. The licence texts are beside the files.
- **Red Field photographs.** The bottle and glass images in `src/app/pilot/red-field/media/` were generated for this project with an image model. They show no real brand and stand for a wine's colour, not for a named wine.
- **Terroir mark.** `src/components/terroir-ui/brand/`, `src/app/icon.png`, `src/app/apple-icon.png` and `public/icons/` were generated for this project with an image model, then evened and re-rounded by a script. No third-party artwork was used.
- **Map outlines.** `src/lib/atlas/world-paths.generated.ts` derives from the `world-atlas` package (ISC licence), which is built from Natural Earth data (public domain).
