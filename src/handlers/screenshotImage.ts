import type { Page } from 'playwright';
import { BrowserFailureError } from '../core/errors';
import { requireLimit } from '../core/security/budget';

export const MAX_PIXELS = 1_150_000;
export const MAX_EDGE = 1568;
export const MAX_BASE64 = 1_500_000;

// v1 reports neither the size of a content clip nor the extent of truncation.
// Read Chromium's baseline/progressive JPEG frame before charging image pixels.
export function workerImageSize(data: string) {
  requireLimit(data.length <= MAX_BASE64);
  const image = Buffer.from(data, 'base64');
  if (
    image.length < 4 ||
    image.readUInt16BE(0) !== 0xffd8 ||
    image.readUInt16BE(image.length - 2) !== 0xffd9
  )
    throw new BrowserFailureError();
  let offset = 2;
  while (offset + 4 <= image.length && image[offset] === 0xff) {
    const marker = image[offset + 1];
    const length = image.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > image.length || marker === 0xda) break;
    if (marker === 0xc0 || marker === 0xc2) {
      if (length < 11) break;
      const height = image.readUInt16BE(offset + 5);
      const width = image.readUInt16BE(offset + 7);
      if (!width || !height) break;
      requireLimit(Math.max(width, height) <= MAX_EDGE);
      return { width, height, bytes: image.length };
    }
    offset += 2 + length;
  }
  throw new BrowserFailureError();
}

export function fitDimensions(
  width: number,
  height: number,
  maxPixels = MAX_PIXELS,
  maxEdge = MAX_EDGE
): { width: number; height: number } {
  const scale = Math.min(
    1,
    maxEdge / Math.max(width, height),
    Math.sqrt(maxPixels / (width * height))
  );
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

interface ProcessedImage {
  data: string;
  width: number;
  height: number;
  bytes: number;
  luminanceStddev: number;
  downscaled: boolean;
}

export async function processScreenshot(
  decoderPage: Page,
  original: Buffer,
  width: number,
  height: number,
  quality: number
): Promise<ProcessedImage> {
  const source = original.toString('base64');
  const target = fitDimensions(width, height);
  const encoded = await decoderPage.evaluate(
    async ({ source, target, quality, maxBase64, maxEdge, maxPixels }) => {
      const bytes = Uint8Array.from(atob(source), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      try {
        // CDP rounds scaled clips. Enforce the budget against the decoded dimensions.
        const exceedsRasterBudget =
          Math.max(bitmap.width, bitmap.height) > maxEdge ||
          bitmap.width * bitmap.height > maxPixels;
        let width = exceedsRasterBudget ? Math.min(bitmap.width, target.width) : bitmap.width;
        let height = exceedsRasterBudget ? Math.min(bitmap.height, target.height) : bitmap.height;
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas 2D context unavailable');
        const draw = () => {
          canvas.width = width;
          canvas.height = height;
          context.drawImage(bitmap, 0, 0, width, height);
        };
        const encode = (quality: number) => {
          const data = canvas.toDataURL('image/jpeg', quality / 100).split(',')[1];
          if (!data) throw new Error('Canvas JPEG encoding failed');
          return data;
        };

        draw();
        let data = exceedsRasterBudget ? encode(quality) : undefined;
        if ((data ?? source).length > maxBase64) {
          const reducedQuality = Math.min(quality, 65);
          data = encode(reducedQuality);
          for (let attempts = 0; data.length > maxBase64 && attempts < 15; attempts++) {
            width = Math.max(1, Math.floor(width * 0.85));
            height = Math.max(1, Math.floor(height * 0.85));
            draw();
            data = encode(reducedQuality);
          }
          if (data.length > maxBase64) throw new Error('JPEG payload remains oversized');
        }

        const pixels = context.getImageData(0, 0, width, height).data;
        let sum = 0;
        let squared = 0;
        let count = 0;
        for (let index = 0; index < pixels.length; index += 16) {
          const luminance =
            pixels[index] * 0.2126 + pixels[index + 1] * 0.7152 + pixels[index + 2] * 0.0722;
          sum += luminance;
          squared += luminance * luminance;
          count++;
        }
        const luminanceStddev = Math.sqrt(Math.max(0, squared / count - (sum / count) ** 2));
        return { data, width, height, luminanceStddev };
      } finally {
        bitmap.close();
      }
    },
    { source, target, quality, maxBase64: MAX_BASE64, maxEdge: MAX_EDGE, maxPixels: MAX_PIXELS }
  );
  const data = encoded.data ?? source;
  return {
    ...encoded,
    data,
    bytes: Buffer.byteLength(data, 'base64'),
    downscaled: encoded.width < width || encoded.height < height,
  };
}
