/**
 * Translation: a passage of text (a description, a comment) and a whole picture (the one-click
 * image translation), plus the site switch that turns the second one on and off.
 *
 * - `POST /api/v1/translations {text}` → `{translation, detected_language, target_language,
 *   provider}`; the backend's Azure Translator. A 503 `TRANSLATION_NOT_CONFIGURED` means an
 *   administrator has not set it up; other failures carry the backend's own sentence.
 * - POST /translation/requests starts a Lens translation or returns a cached JPEG.
 *   GET /translation/requests reads the same job; there is no extension queue.
 * - `GET /api/v1/translations/settings` carries `translate_enabled`; `false` hides the image
 *   translation (text translation was never behind the switch).
 */

import { ApiError, isApiError } from './errors';
import { API_V1, api } from './http';

/** A long passage is cut before it is sent: the backend accepts at most this many characters. */
const MAX_TEXT_LENGTH = 4000;

/**
 * The passage in Chinese. Throws `ApiError` — with the backend's own sentence — so a caller shows
 * `apiErrorMessage` and never an empty translation.
 */
export async function translateText(text: string, signal?: AbortSignal): Promise<string> {
  const source = text.trim().slice(0, MAX_TEXT_LENGTH);
  if (!source) throw new ApiError('invalid', { message: '没有可翻译的内容' });
  try {
    const data = await api<{ translation: string }>('POST', '/translations', {
      json: { text: source },
      /* Let the 35 s service deadline and 40 s proxy deadline report their own failures. */
      timeoutMs: 45_000,
      signal,
    });
    return data.translation;
  } catch (error) {
    /* A 503 normally reads as "the service is down, try later"; this one is a setting nobody has
       made yet, so the backend's own sentence says it and 重试 is not offered. */
    if (isApiError(error) && error.code === 'TRANSLATION_NOT_CONFIGURED') {
      throw new ApiError('http', {
        status: error.status,
        code: error.code,
        serverMessage: error.serverMessage,
        message: error.serverMessage ?? '文本翻译尚未开启',
        retryable: false,
      });
    }
    throw error;
  }
}

export type ImageTranslationState = 'translating' | 'completed' | 'failed';
export interface ImageTranslationStatus {
  state: ImageTranslationState;
  translatedUrl: string | null;
  message?: string;
}
interface LensAnswer {
  status: string;
  translated_url?: string | null;
  error_message?: string | null;
}
const UNAVAILABLE_CODES = new Set(['IMAGE_TRANSLATION_DISABLED', 'IMAGE_TRANSLATION_PROVIDER_UNAVAILABLE']);
function readStatus(data: LensAnswer): ImageTranslationStatus {
  if (data.status === 'translating') return { state: 'translating', translatedUrl: null };
  if (
    data.status === 'completed' &&
    typeof data.translated_url === 'string' &&
    data.translated_url.startsWith(API_V1 + '/translation/files/') &&
    /^[a-f0-9]{64}\.jpg$/.test(data.translated_url.slice((API_V1 + '/translation/files/').length))
  )
    return { state: 'completed', translatedUrl: data.translated_url };
  return {
    state: 'failed',
    translatedUrl: null,
    message:
      data.status === 'not_found' ? '翻译任务已失效，请重新翻译' : data.error_message || '未收到有效译图，请稍后重试',
  };
}

export async function requestImageTranslation(imageUrl: string, signal?: AbortSignal) {
  try {
    return readStatus(
      await api<LensAnswer>('POST', '/translation/requests', {
        json: { image: imageUrl },
        cache: 'no-store',
        timeoutMs: 20_000,
        signal,
      }),
    );
  } catch (error) {
    /* A 503 normally reads as "try again later"; these two are a setting, so the backend's own
       sentence is shown and 重试 is not offered. */
    if (isApiError(error) && error.code && UNAVAILABLE_CODES.has(error.code)) {
      throw new ApiError('http', {
        status: error.status,
        code: error.code,
        serverMessage: error.serverMessage,
        message: error.serverMessage ?? '图片翻译暂不可用',
        retryable: false,
      });
    }
    throw error;
  }
}

/** Read the Lens job for the picture. */
export async function pollImageTranslation(imageUrl: string, signal?: AbortSignal) {
  return readStatus(
    await api<LensAnswer>('GET', '/translation/requests', {
      query: { image: imageUrl },
      cache: 'no-store',
      signal,
    }),
  );
}

/**
 * Whether the image translation is on. The settings document is public; a read that fails leaves
 * the feature off rather than offering a control that cannot work (the caller decides).
 */
export async function readTranslateEnabled(signal?: AbortSignal): Promise<boolean> {
  const data = await api<{ translate_enabled: boolean }>('GET', '/translations/settings', {
    cache: 'no-store',
    signal,
  });
  return data.translate_enabled;
}
