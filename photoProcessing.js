import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Platform } from 'react-native';
import { photoBudget, selectEncoding } from './spendPhotos';

function release(url) {
  if (Platform.OS === 'web' && url?.startsWith('blob:')) URL.revokeObjectURL(url);
}

// Decode at a bounded resolution. Re-encoding the pixels strips source EXIF.
async function encode(source, size, budget) {
  const context = ImageManipulator.manipulate(source, { maxWidth: size, maxHeight: size });
  let image;
  try {
    image = await context.renderAsync();
    const longest = Math.max(image.width, image.height);
    if (longest > size) {
      context.resize(image.width > image.height ? { width: size } : { height: size });
      image.release();
      image = await context.renderAsync();
    }
    return await selectEncoding(budget, async compress => {
      const result = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
      release(result.uri);
      return result.base64;
    });
  } finally {
    image?.release();
    context.release();
  }
}

async function thumbnail(full) {
  const source = 'data:image/jpeg;base64,' + full;
  return await encode(source, 360, photoBudget.thumb) ?? await encode(source, 240, photoBudget.thumb);
}

export async function preparePhoto(asset) {
  try {
    // Keep small print legible. Only downscale further when quality alone
    // cannot meet the hard limit.
    const full = await encode(asset.uri, 1600, photoBudget.full)
      ?? await encode(asset.uri, 1200, photoBudget.full)
      ?? await encode(asset.uri, 960, photoBudget.full);
    const thumb = full && await thumbnail(full);
    if (!thumb) throw new Error('Photo too large');
    return { full, thumb };
  } finally { release(asset.uri); }
}

// Pre-Storage guest photos and offline jobs contain just the original JPEG.
export async function photoPair(photo) {
  if (typeof photo !== 'string') return photo;
  const thumb = await thumbnail(photo);
  if (!thumb) throw new Error('Thumbnail too large');
  return { full: photo, thumb };
}
