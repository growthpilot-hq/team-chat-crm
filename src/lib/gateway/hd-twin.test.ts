import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { sameShot, sharperOf } from './hd-twin';

// A picture drawn from a formula, so any size shows the same scene.
async function picture(width: number, height: number, scene: 'sky' | 'road') {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const v = y / height;
      const [r, g, b] =
        scene === 'sky' ? [255 * u, 255 * (1 - v), 120] : [255 * (1 - u), 40, 255 * v];
      const i = (y * width + x) * 3;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
  return new Uint8Array(await sharp(data, { raw: { width, height, channels: 3 } }).jpeg().toBuffer());
}

describe('HD photo twins', () => {
  it('sees the same picture at two sizes', async () => {
    expect(await sameShot(await picture(375, 640, 'sky'), await picture(750, 1280, 'sky'))).toBe(true);
  });

  it('keeps two different pictures of the same shape apart', async () => {
    expect(await sameShot(await picture(375, 640, 'sky'), await picture(375, 640, 'road'))).toBe(false);
  });

  it('keeps pictures of a different shape apart', async () => {
    expect(await sameShot(await picture(375, 640, 'sky'), await picture(640, 375, 'sky'))).toBe(false);
  });

  it('treats a file that is not a picture as different', async () => {
    expect(await sameShot(new Uint8Array([1, 2, 3]), await picture(100, 100, 'sky'))).toBe(false);
  });

  it('picks the one with more pixels, whichever order they come in', async () => {
    const small = await picture(375, 640, 'sky');
    const big = await picture(750, 1280, 'sky');
    expect(await sharperOf(small, big)).toBe('b');
    expect(await sharperOf(big, small)).toBe('a');
  });
});
