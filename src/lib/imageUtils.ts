export const DEFAULT_PRODUCT_IMAGE =
  'https://images.unsplash.com/photo-1578587018452-892bacefd3f2?auto=format&fit=crop&w=400&q=70';

/**
 * Optimise légèrement les URLs d'images produits (notamment les URLs Unsplash)
 * sans jamais modifier le visuel ni casser les URLs Supabase Storage ou Data URIs.
 */
export function getOptimizedProductImageUrl(url?: string | null, width = 400): string {
  const clean = typeof url === 'string' ? url.trim() : '';
  if (!clean) return DEFAULT_PRODUCT_IMAGE;

  if (clean.includes('images.unsplash.com')) {
    try {
      const parsed = new URL(clean);
      parsed.searchParams.set('auto', 'format');
      parsed.searchParams.set('fit', 'crop');
      parsed.searchParams.set('w', String(width));
      parsed.searchParams.set('q', '70');
      return parsed.toString();
    } catch {
      return clean;
    }
  }

  return clean;
}
