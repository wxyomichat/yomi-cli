import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

import { tr } from '../core/i18n.js';

/**
 * A picture from disk, checked as the app checks it before upload: JPEG / PNG / WebP up to 20 MB
 * and 8192 px a side, and the shape the app crops to: the appearance and World cover 1:2
 * (1024 × 2048 in the app), the avatar 1:1 (512 × 512). The CLI does not crop or re-encode; it
 * uploads the file as it is, so crop it first.
 */

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_SIDE = 8192;
/** `worldCover`: a World's cover, 1:2 (1024 × 2048 in the app), uploaded with purpose cover. */
export const ASPECT = { cover: 0.5, avatar: 1, worldCover: 0.5 } as const;
export const RECOMMENDED = {
  cover: '1024×2048',
  avatar: '512×512',
  worldCover: '1024×2048',
} as const;
const RATIO = { cover: '1:2', avatar: '1:1', worldCover: '1:2' } as const;

export type ImageKind = keyof typeof ASPECT;
export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export type LocalImage = {
  path: string;
  bytes: Buffer;
  mime: ImageMime;
  width: number;
  height: number;
  sha256: string;
};

export class ImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageError';
  }
}

/** Width and height from the file header; null when the format is not one of the three. */
export function sniffImage(
  bytes: Buffer,
): { mime: ImageMime; width: number; height: number } | null {
  if (
    bytes.length >= 24 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return { mime: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1];
      if (
        marker === 0xd8 ||
        (marker >= 0xd0 && marker <= 0xd7) ||
        marker === 0x01 ||
        marker === 0xff
      ) {
        offset += marker === 0xff ? 1 : 2;
        continue;
      }
      const length = bytes.readUInt16BE(offset + 2);
      const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (frame)
        return {
          mime: 'image/jpeg',
          height: bytes.readUInt16BE(offset + 5),
          width: bytes.readUInt16BE(offset + 7),
        };
      offset += 2 + length;
    }
    return null;
  }
  if (
    bytes.length >= 30 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8X')
      return {
        mime: 'image/webp',
        width: 1 + bytes.readUIntLE(24, 3),
        height: 1 + bytes.readUIntLE(27, 3),
      };
    if (chunk === 'VP8 ')
      return {
        mime: 'image/webp',
        width: bytes.readUInt16LE(26) & 0x3fff,
        height: bytes.readUInt16LE(28) & 0x3fff,
      };
    if (chunk === 'VP8L') {
      const bits = bytes.readUInt32LE(21);
      return {
        mime: 'image/webp',
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
  }
  return null;
}

export function loadImage(path: string, kind: ImageKind): LocalImage {
  const label =
    kind === 'cover'
      ? tr(
          '形象图 cover',
          'Cover image (cover)',
          'Imagen de portada (cover)',
          'Imagem de capa (cover)',
        )
      : kind === 'worldCover'
        ? tr(
            '世界观封面 cover',
            'World cover (cover)',
            'Portada del mundo (cover)',
            'Capa do mundo (cover)',
          )
        : tr('头像 avatar', 'Avatar', 'Avatar', 'Avatar');
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new ImageError(
      tr(
        `${label}：找不到文件 ${path}`,
        `${label}: file not found: ${path}`,
        `${label}: no se encontró el archivo: ${path}`,
        `${label}: arquivo não encontrado: ${path}`,
      ),
    );
  }
  if (size > MAX_IMAGE_BYTES)
    throw new ImageError(
      tr(
        `${label}：文件超过 20 MB`,
        `${label}: the file is over 20 MB`,
        `${label}: el archivo supera los 20 MB`,
        `${label}: o arquivo tem mais de 20 MB`,
      ),
    );
  const bytes = readFileSync(path);
  const info = sniffImage(bytes);
  if (!info)
    throw new ImageError(
      tr(
        `${label}：只支持 JPEG、PNG、WebP（${path}）`,
        `${label}: only JPEG, PNG and WebP are supported (${path})`,
        `${label}: solo se admiten JPEG, PNG y WebP (${path})`,
        `${label}: só são aceitos JPEG, PNG e WebP (${path})`,
      ),
    );
  if (!info.width || !info.height || info.width > MAX_SIDE || info.height > MAX_SIDE)
    throw new ImageError(
      tr(
        `${label}：尺寸不合法（${info.width}×${info.height}）`,
        `${label}: invalid size (${info.width}×${info.height})`,
        `${label}: tamaño no válido (${info.width}×${info.height})`,
        `${label}: tamanho inválido (${info.width}×${info.height})`,
      ),
    );
  const aspect = info.width / info.height;
  if (Math.abs(aspect - ASPECT[kind]) > 0.02)
    throw new ImageError(
      tr(
        `${label}：比例要 ${RATIO[kind]}${kind === 'avatar' ? '' : '（宽:高）'}，现在是 ${info.width}×${info.height}；` +
          `App 用 ${RECOMMENDED[kind]}，先裁好再用`,
        `${label}: the aspect ratio must be ${RATIO[kind]}${kind === 'avatar' ? '' : ' (width:height)'}, but it is ${info.width}×${info.height}; ` +
          `the app uses ${RECOMMENDED[kind]}, so crop it first`,
        `${label}: la relación de aspecto debe ser ${RATIO[kind]}${kind === 'avatar' ? '' : ' (ancho:alto)'}, pero es ${info.width}×${info.height}; ` +
          `la app usa ${RECOMMENDED[kind]}, así que recorta la imagen primero`,
        `${label}: a proporção deve ser ${RATIO[kind]}${kind === 'avatar' ? '' : ' (largura:altura)'}, mas é ${info.width}×${info.height}; ` +
          `o app usa ${RECOMMENDED[kind]}, então recorte a imagem primeiro`,
      ),
    );
  return {
    path,
    bytes,
    mime: info.mime,
    width: info.width,
    height: info.height,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
