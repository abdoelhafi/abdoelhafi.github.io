// Horizon made by hills and mountains, from open elevation tiles. Nearby slopes are ignored:
// 30 m elevation data in cities is polluted by the buildings themselves.
import { AZ_STEP } from './engine.js';
const Z = 11, R = Math.PI / 180, n = 2 ** Z;

async function tile(x, y) {
  const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`);
  if (!r.ok) throw new Error('elevation ' + r.status);
  const img = await createImageBitmap(await r.blob()), c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  return g.getImageData(0, 0, 256, 256).data;
}

export async function terrainHorizon(lat, lon) {
  const X = (lon + 180) / 360 * n, Y = (1 - Math.asinh(Math.tan(lat * R)) / Math.PI) / 2 * n;
  const x0 = Math.floor(X) - 1, y0 = Math.floor(Y) - 1, t = [];
  await Promise.all([...Array(9).keys()].map(async i => { t[i] = await tile(x0 + i % 3, y0 + Math.floor(i / 3)); }));
  const elev = (x, y) => {
    const i = Math.floor(x) - x0, j = Math.floor(y) - y0;
    if (i < 0 || j < 0 || i > 2 || j > 2) return null;
    const p = 4 * (Math.floor((y % 1) * 256) * 256 + Math.floor((x % 1) * 256)), d = t[j * 3 + i];
    return Math.max(0, d[p] * 256 + d[p + 1] + d[p + 2] / 256 - 32768);
  };
  const m = 40075016 * Math.cos(lat * R) / n, eye = elev(X, Y) + 10, out = new Float32Array(360 / AZ_STEP);
  for (let k = 0; k < out.length; k++) {
    const az = k * AZ_STEP * R; let best = 0;
    for (let d = 1000; d < 30000; d *= 1.02) {
      const e = elev(X + Math.sin(az) * d / m, Y - Math.cos(az) * d / m);
      if (e === null) break;
      best = Math.max(best, (e - eye - d * d * 0.87 / 12742000) / d); // earth curvature less refraction
    }
    out[k] = Math.atan(best) / R;
  }
  return out;
}
