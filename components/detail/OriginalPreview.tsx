'use client';

import { useEffect, useRef } from 'react';
import LoadingIndicator from '@/components/LoadingIndicator';
import type { ParallelOriginal } from '@/lib/download';
import { originalMediaType } from '@/lib/mediaParts';

// Coalesce incoming bytes. Repeatedly decoding the same prefix can stall a partial frame.
const SCAN_INTERVAL_MS = 80;
const STALLED_SCAN_MS = 400;
const MIN_REPLAY_BYTES = 32 * 1024;

function openDecoder(type: string, canvas: HTMLCanvasElement) {
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const data = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
    },
  });
  const size = canvas.width ? { desiredWidth: canvas.width, desiredHeight: canvas.height } : {};
  const decoder = new ImageDecoder({ type, data, ...size });
  void decoder.completed.catch(() => {});
  let sent = 0;
  let pending = false;
  return {
    close: () => decoder.close(),
    async append(bytes: Uint8Array) {
      // Even a pending decode needs more input to finish a row or scan.
      stream.enqueue(bytes.subarray(sent));
      sent = bytes.length;
      if (pending) return;
      pending = true;
      const result = await decoder.decode({ completeFramesOnly: false });
      pending = false;
      return result;
    },
  };
}

function drawScan(canvas: HTMLCanvasElement, image: VideoFrame) {
  const context = canvas.getContext('2d');
  if (!context) return;
  if (!canvas.width) {
    const scale = Math.min(1, 2048 / Math.max(image.displayWidth, image.displayHeight));
    canvas.width = Math.max(1, Math.round(image.displayWidth * scale));
    canvas.height = Math.max(1, Math.round(image.displayHeight * scale));
  }
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
}

/** Recover a stalled decoder in memory. Only a new assembly clears the canvas. */
function watchScans(transfer: ParallelOriginal, canvas: HTMLCanvasElement) {
  const type = originalMediaType(transfer.raw);
  let latest: Uint8Array | undefined;
  let decoder: ReturnType<typeof openDecoder> | undefined;
  let scanTimer: number | undefined;
  let recoveryTimer: number | undefined;
  let replayAt = Infinity;
  let suspended = false;

  function suspend() {
    clearTimeout(scanTimer);
    scanTimer = undefined;
    decoder?.close();
    decoder = undefined;
    suspended = true;
  }

  function cancelRecovery() {
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
    replayAt = Infinity;
  }

  function reset(prefix?: Uint8Array) {
    suspend();
    cancelRecovery();
    suspended = false;
    latest = prefix;
    if (!prefix) canvas.width = 0;
  }

  // Some sequential JPEG decoders stop after one frame. Require both a stall and
  // substantial growth since the last frame to bound replays on slow connections.
  function checkProgress() {
    if (!latest || latest.length < replayAt) return;
    recoveryTimer ??= window.setTimeout(() => {
      reset(latest);
      void update();
    }, STALLED_SCAN_MS);
  }

  async function update() {
    scanTimer = undefined;
    if (!latest) return;
    const length = latest.length;
    let owner = decoder;
    let frame: ImageDecodeResult | undefined;
    try {
      owner ??= openDecoder(type, canvas);
      decoder = owner;
      frame = await owner.append(latest);
      if (!frame || owner !== decoder) return;
      cancelRecovery();
      if (frame.complete || !canvas.isConnected) return suspend();
      drawScan(canvas, frame.image);
      replayAt = length + Math.max(MIN_REPLAY_BYTES, length / 12);
      checkProgress();
    } catch {
      // Keep the last pixels and any scheduled recovery. Never retry a failed first scan.
      if (owner === decoder) suspend();
    } finally {
      frame?.image.close();
    }
  }

  const unsubscribe = transfer.watchPrefix((bytes) => {
    if (!bytes.length) return reset();
    latest = bytes;
    checkProgress();
    if (!suspended) scanTimer ??= window.setTimeout(update, SCAN_INTERVAL_MS);
  });
  return () => {
    unsubscribe();
    reset();
  };
}

export default function OriginalPreview({ transfer }: { transfer: ParallelOriginal | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (transfer && canvas && typeof ImageDecoder === 'function') return watchScans(transfer, canvas);
  }, [transfer]);
  return (
    <>
      <LoadingIndicator variant="contained" size="md" tone="on-media" label="正在加载原图" />
      {transfer && (
        <canvas
          ref={ref}
          aria-hidden="true"
          width={0}
          className="pointer-events-none absolute inset-0 m-auto max-h-full max-w-full object-contain"
        />
      )}
    </>
  );
}
