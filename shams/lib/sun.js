// Solar position (NOAA / Meeus low-precision series, about 0.01 degree).
const R = Math.PI / 180;
const sin = d => Math.sin(d * R), cos = d => Math.cos(d * R), tan = d => Math.tan(d * R);

/** Azimuth (degrees clockwise from north) and apparent altitude of the sun. `ms` is a UTC epoch. */
export function sunPosition(ms, lat, lon) {
  const jd = ms / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * sin(omega);
  const eps = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * cos(omega);
  const dec = Math.asin(sin(eps) * sin(lambda)) / R;
  const y = tan(eps / 2) ** 2;
  const eqTime = 4 / R * (y * sin(2 * L0) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L0)
    - 0.5 * y * y * sin(4 * L0) - 1.25 * e * e * sin(2 * M));
  const utcMinutes = (ms / 60000) % 1440;
  const ha = ((utcMinutes + eqTime + 4 * lon) / 4 - 180 + 540) % 360 - 180;
  const sinAlt = sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(ha);
  let alt = Math.asin(Math.max(-1, Math.min(1, sinAlt))) / R;
  const az = (Math.atan2(sin(ha), cos(ha) * sin(lat) - tan(dec) * cos(lat)) / R + 180 + 360) % 360;
  if (alt > -1) alt += 1.02 / tan(alt + 10.3 / (alt + 5.11)) / 60; // atmospheric refraction
  return { az, alt };
}

export const angleDiff = (a, b) => ((a - b + 540) % 360) - 180;
