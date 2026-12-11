/** Input schema versions share commercial identity, never a guessed revision order. */
export function posSourceFamily(sourceSystem:string){return sourceSystem==="synthetic_csv_v1"||sourceSystem==="synthetic_csv_v2"?"synthetic_csv":sourceSystem;}
