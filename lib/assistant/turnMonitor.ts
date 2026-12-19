import { getAssistantTurn, streamAssistantTask } from '@/lib/api/assistant';
import { isRetryable } from '@/lib/api/errors';
import type { AssistantStreamEvent, AssistantTaskPoll } from './protocol';

const POLL_MS = 900;
const MAX_STREAM_RECONNECTS = 5;
const MAX_POLL_RETRIES = 2;

/** One reader per turn. Only the GET answers what to do; SSE can wake it but never races it. */
export function createTurnMonitor(
  token: string,
  conversationId: string,
  taskId: string,
  onEvent: (event: AssistantStreamEvent) => void,
  onStreaming: (active: boolean) => void,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let stream: AbortController | null = null;
  let attempts = 0;
  let reconnectAt = 0;
  let wake: (() => void) | null = null;
  let checkRequested = false;

  // A closing event may arrive during a GET. Keep the wakeup until the next read begins.
  function wait(ms = POLL_MS) {
    if (checkRequested || signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      wake = () => {
        clearTimeout(timer);
        wake = null;
        resolve();
      };
      const timer = setTimeout(wake, ms);
    });
  }

  function closeStream() {
    if (!stream) return;
    const previous = stream;
    stream = null;
    previous.abort();
    onStreaming(false);
  }

  function connect() {
    if (signal.aborted || stream || attempts > MAX_STREAM_RECONNECTS || Date.now() < reconnectAt) return;
    const current = new AbortController();
    stream = current;
    attempts += 1;
    onStreaming(true);
    void streamAssistantTask(
      token,
      taskId,
      (event) => {
        if (stream !== current) return;
        onEvent(event);
        if (event.type === 'paused' || event.type === 'done' || event.type === 'failed') {
          // Reopen only after the final client receipt or an explicit continuation.
          reconnectAt = Infinity;
          checkRequested = true;
          closeStream();
          wake?.();
        }
      },
      current.signal,
    )
      .catch(() => {
        // EOF and transport errors both fall back to the next scheduled poll.
      })
      .finally(() => {
        if (stream !== current) return;
        reconnectAt = Date.now() + Math.min(4000, 500 * 2 ** (attempts - 1));
        closeStream();
      });
  }

  async function read(): Promise<AssistantTaskPoll> {
    for (let retry = 0; ; retry += 1) {
      signal.throwIfAborted();
      checkRequested = false;
      try {
        const turn = await getAssistantTurn(token, conversationId, taskId, signal);
        signal.throwIfAborted();
        return turn;
      } catch (error) {
        signal.throwIfAborted();
        if (retry >= MAX_POLL_RETRIES || !isRetryable(error)) throw error;
        await wait(POLL_MS * 2 ** retry);
      }
    }
  }

  return {
    read,
    wait,
    connect,
    closeStream,
    restart() {
      attempts = 0;
      reconnectAt = 0;
      checkRequested = false;
      connect();
    },
    stop() {
      lifetime.abort();
      closeStream();
      wake?.();
    },
  };
}
