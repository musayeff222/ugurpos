export function getProductImageSrc(product) {
  if (!product?.hasImage && !product?.imageUrl) return null;
  return product.imageUrl || null;
}
