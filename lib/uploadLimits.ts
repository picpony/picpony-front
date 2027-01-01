/**
 * Upload form limits. Keep these in sync with the signed-in publisher (`POST /me/derpi/images`),
 * which validates the fields independently.
 */

/** Derpibooru's description limit, in UTF-8 bytes. */
const UPLOAD_MAX_DESCRIPTION_BYTES = 50_000;
/** Maximum length of `tag_input`, including the rating and separators. */
export const UPLOAD_MAX_TAG_INPUT = 10_000;
const UPLOAD_MAX_SOURCE_URL = 2048;

const encoder = new TextEncoder();

/**
 * The description's complaint, or `null` when it fits. Derpibooru counts UTF-8 bytes, so a Chinese
 * character costs three: the limit is said in both units, with where the text stands.
 */
export function uploadDescriptionProblem(value: string): string | null {
  const bytes = encoder.encode(value.trim()).length;
  if (bytes <= UPLOAD_MAX_DESCRIPTION_BYTES) return null;
  return `作品描述超出 Derpibooru 的长度上限（${UPLOAD_MAX_DESCRIPTION_BYTES} 字节，约 ${Math.floor(UPLOAD_MAX_DESCRIPTION_BYTES / 3)} 个汉字），当前 ${bytes} 字节`;
}

/**
 * Normalise an absolute HTTP(S) source URL within the length limit. Reject credentials,
 * missing hosts and malformed addresses.
 */
export function uploadSourceUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > UPLOAD_MAX_SOURCE_URL) return null;
  try {
    const url = new URL(text);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

/** The tag list as submitted: the rating first, then the tags, comma-separated. */
export function uploadTagInput(rating: string | null, tags: readonly string[]): string {
  return [rating, ...tags].filter(Boolean).join(', ');
}
