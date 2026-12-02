/** Metres to feet. */
export const M_TO_FT = 3.28084;

export const toFeet = (m: number): number => m * M_TO_FT;

/** "686.93 m (2253.7 ft)" */
export const mAndFt = (m: number, mDecimals = 2, ftDecimals = 1): string =>
  `${m.toFixed(mDecimals)} m (${toFeet(m).toFixed(ftDecimals)} ft)`;
