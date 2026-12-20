import { ipcApi } from '-/services/ipc-api';
import { basename } from '-/services/path-util';

/** Map a filename's extension to the standard IANA MIME type for the image
 *  formats we embed as full-resolution originals (vs. thumbnails). Only
 *  called for known-image extensions — `isImageFile(name)` should be true. */
function mimeFromName(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = (dot >= 0 ? name.slice(dot + 1) : '').toLowerCase();
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'avif':
      return 'image/avif';
    case 'tiff':
    case 'tif':
      return 'image/tiff';
    case 'ico':
      return 'image/x-icon';
    case 'svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

/** Read an original image for embedding without shipping a byte array to the
 *  renderer or rebuilding its base64 representation one character at a time. */
export async function readImageFileAsDataUrl(filePath: string): Promise<string> {
  const base64 = await ipcApi.readFileBase64(filePath);
  return `data:${mimeFromName(basename(filePath))};base64,${base64}`;
}
