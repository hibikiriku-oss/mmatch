const MAX_EDGE = 1600;
const TARGET_BYTES = 500 * 1024;
const MAX_BYTES = 1024 * 1024;

function canvasToWebp(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("画像の圧縮に失敗しました"));
    }, "image/webp", quality);
  });
}

/** Convert a selected photo to a bounded WebP file before upload. */
export async function compressMediaImage(source: File): Promise<File> {
  if (!source.type.startsWith("image/")) throw new Error("画像ファイルを選択してください");
  if (source.size > 20 * 1024 * 1024) throw new Error("元画像は20MB以下にしてください");

  const bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("画像を処理できません");
    context.drawImage(bitmap, 0, 0, width, height);

    let blob = await canvasToWebp(canvas, 0.86);
    for (const quality of [0.78, 0.7, 0.62, 0.54]) {
      if (blob.size <= TARGET_BYTES) break;
      blob = await canvasToWebp(canvas, quality);
    }
    if (blob.size > MAX_BYTES) throw new Error("画像容量を1MB以下にできませんでした");
    return new File([blob], `${source.name.replace(/\.[^.]+$/, "") || "image"}.webp`, {
      type: "image/webp",
      lastModified: Date.now(),
    });
  } finally {
    bitmap.close();
  }
}
