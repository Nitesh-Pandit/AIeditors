// Real pixel-level photo analysis: reads actual image data via canvas and
// measures brightness, saturation, colorfulness, and luminance variance —
// used to order photos and drive the editing style, not simulated.

export interface PhotoAnalysis {
  brightness: number; // 0..1 mean luminance
  saturation: number; // 0..1 mean chroma
  colorfulness: number; // 0..1 variance of hue channels
  motion: number; // 0..1 edge energy proxy (luminance variance)
}

const ANALYSIS_SIZE = 64;

async function analyzeImage(image: HTMLImageElement): Promise<PhotoAnalysis> {
  const canvas = document.createElement('canvas');
  canvas.width = ANALYSIS_SIZE;
  canvas.height = ANALYSIS_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.drawImage(image, 0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
  const { data } = ctx.getImageData(0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);

  let lumSum = 0;
  let satSum = 0;
  let rgSum = 0;
  let bySum = 0;
  let lumSqSum = 0;
  const n = data.length / 4;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : (max - min) / max;
    lumSum += lum;
    satSum += sat;
    lumSqSum += lum * lum;
    // color opponent channels (Hasler-Süsstrunk style colorfulness)
    rgSum += r - g;
    bySum += 0.5 * (r + g) - b;
  }

  const meanLum = lumSum / n;
  const variance = Math.max(0, lumSqSum / n - meanLum * meanLum);

  const rgMean = rgSum / n;
  const byMean = bySum / n;
  let rgSq = 0;
  let bySq = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const rg = r - g - rgMean;
    const by = 0.5 * (r + g) - b - byMean;
    rgSq += rg * rg;
    bySq += by * by;
  }
  const rgStd = Math.sqrt(rgSq / n);
  const byStd = Math.sqrt(bySq / n);
  const colorfulness = Math.min(1, (Math.sqrt(rgStd * rgStd + byStd * byStd + 0.0001) + 0.3 * Math.sqrt(rgMean * rgMean + byMean * byMean)) / 0.6);

  return {
    brightness: meanLum,
    saturation: satSum / n,
    colorfulness,
    motion: Math.min(1, variance * 4),
  };
}

export function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image failed to load'));
    img.crossOrigin = 'anonymous';
    img.src = url;
  });
}

export async function analyzePhotos(urls: string[]): Promise<PhotoAnalysis[]> {
  const results: PhotoAnalysis[] = [];
  for (const url of urls) {
    const img = await loadImageFromUrl(url);
    results.push(await analyzeImage(img));
  }
  return results;
}
