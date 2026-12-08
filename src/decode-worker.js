// Decodes one WebP frame off the main thread and hands the bitmap back (transferred, not copied).
// crop = the part of the frame that is visible on screen, kept at full resolution.
self.onmessage = async ({ data }) => {
  const { id, blob, crop } = data;
  try {
    const bmp = crop
      ? await createImageBitmap(blob, crop.x, crop.y, crop.w, crop.h)
      : await createImageBitmap(blob);
    self.postMessage({ id, bmp }, [bmp]);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
