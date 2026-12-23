const SYNTHETIC_CSV=["synthetic_csv_v1","synthetic_csv_v2"];
/** Input schema versions share commercial identity, never a guessed revision order. */
export function posSourceFamily(sourceSystem:string){return SYNTHETIC_CSV.includes(sourceSystem)?"synthetic_csv":sourceSystem;}
/** Every source system in the same family, for a read that has to ask for them by name. */
export function posFamilySystems(sourceSystem:string){return SYNTHETIC_CSV.includes(sourceSystem)?[...SYNTHETIC_CSV]:[sourceSystem];}
