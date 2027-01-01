import { SNAP_JPEG_QUALITY, SNAP_MAX_EDGE } from '../shared/types';

/**
 * D6 — preparing one photo in the browser before it is sent to /api/snap.
 *
 * The photo never leaves the device until it has been redrawn on a canvas at
 * most 1024 px on its longest edge and encoded as JPEG (quality 0.78). The
 * original file is not kept, uploaded or saved anywhere.
 */

export const SNAP_MAX_BYTES = 1_500_000;
/** Refuse absurdly large originals before decoding them into memory. */
export const SNAP_MAX_SOURCE_BYTES = 20_000_000;
export const SNAP_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export type SnapPrepErrorCode = 'unsupported_type' | 'too_large' | 'too_small' | 'decode_failed';

export class SnapPrepError extends Error {
  readonly code: SnapPrepErrorCode;

  constructor(code: SnapPrepErrorCode, message: string) {
    super(message);
    this.name = 'SnapPrepError';
    this.code = code;
  }
}

/** Scale a photo down so its longest edge is at most maxEdge (never up). */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number = SNAP_MAX_EDGE,
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 };
  }
  const longest = Math.max(width, height);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export interface PreparedSnap {
  mimeType: 'image/jpeg';
  dataBase64: string;
  bytes: number;
  /** Object URL of the resized JPEG for the on-screen preview; revoke when done. */
  previewUrl: string;
}

function loadImage(file: File): Promise<{ img: HTMLImageElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new SnapPrepError('decode_failed', 'The photo could not be opened.'));
    };
    img.src = url;
  });
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new SnapPrepError('decode_failed', 'The photo could not be prepared.'));
      },
      'image/jpeg',
      SNAP_JPEG_QUALITY,
    );
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new SnapPrepError('decode_failed', 'The photo could not be prepared.'));
    reader.readAsDataURL(blob);
  });
}

/** Validate, resize to ≤1024 px, encode JPEG 0.78 and base64-encode one photo. */
export async function prepareSnapImage(file: File): Promise<PreparedSnap> {
  const type = (file.type || '').toLowerCase();
  if (!(SNAP_ALLOWED_TYPES as readonly string[]).includes(type)) {
    throw new SnapPrepError('unsupported_type', 'Use a JPG, PNG or WebP photo.');
  }
  if (file.size === 0) {
    throw new SnapPrepError('too_small', 'That photo is empty.');
  }
  if (file.size > SNAP_MAX_SOURCE_BYTES) {
    throw new SnapPrepError('too_large', 'That photo is too big.');
  }

  const { img, url } = await loadImage(file);
  let blob: Blob;
  try {
    const sourceWidth = img.naturalWidth || img.width;
    const sourceHeight = img.naturalHeight || img.height;
    const size = fitWithin(sourceWidth, sourceHeight, SNAP_MAX_EDGE);
    if (size.width === 0 || size.height === 0) {
      throw new SnapPrepError('too_small', 'That photo is empty.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new SnapPrepError('decode_failed', 'The photo could not be prepared.');
    // White behind transparent PNGs so they do not turn black as JPEG.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(img, 0, 0, size.width, size.height);
    blob = await canvasToJpeg(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }

  if (blob.size > SNAP_MAX_BYTES) {
    throw new SnapPrepError('too_large', 'That photo is too big.');
  }
  const dataBase64 = await blobToBase64(blob);
  const previewUrl = URL.createObjectURL(blob);
  return { mimeType: 'image/jpeg', dataBase64, bytes: blob.size, previewUrl };
}
