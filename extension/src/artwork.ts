export function isArtworkUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443')
      && (url.hostname === 'i.ytimg.com' || url.hostname.endsWith('.googleusercontent.com') || url.hostname.endsWith('.ggpht.com'));
  } catch { return false; }
}

export async function fetchArtwork(url: string): Promise<string> {
  if (!isArtworkUrl(url)) throw Error('Unsupported artwork host');
  const response = await fetch(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw Error(`Artwork HTTP ${response.status}`);
  const blob = await response.blob();
  if (!blob.type.startsWith('image/') || blob.size > 5_000_000) throw Error('Invalid artwork');
  const bitmap = await createImageBitmap(blob);
  try {
    for (const size of [320,160,96]) {
      const canvas = new OffscreenCanvas(size,size);
      const context = canvas.getContext('2d');
      if (!context) throw Error('Canvas unavailable');
      const side = Math.min(bitmap.width,bitmap.height);
      context.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,size,size);
      const image = await canvas.convertToBlob({type:'image/jpeg',quality:0.82});
      if (image.size > 45000) continue;
      const bytes = new Uint8Array(await image.arrayBuffer());
      let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    }
    throw Error('Artwork exceeds message limit');
  } finally { bitmap.close(); }
}
