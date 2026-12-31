'use client';

import { useEffect, useRef } from 'react';
import LoadingIndicator from '@/components/LoadingIndicator';
import type { ParallelOriginal } from '@/lib/download';
import { originalImageType } from '@/lib/mediaParts';

// This is a disposable preview, not the zoom or download source. Decode off the request path.
async function paintScans(decoder: ImageDecoder, canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) return;
  for (;;) {
    const { image, complete } = await decoder.decode({ completeFramesOnly: false });
    try {
      if (complete || !canvas.isConnected) return;
      if (!canvas.width) {
        const scale = Math.min(1, 2048 / Math.max(image.displayWidth, image.displayHeight));
        canvas.width = Math.max(1, Math.round(image.displayWidth * scale));
        canvas.height = Math.max(1, Math.round(image.displayHeight * scale));
      }
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    } finally {
      image.close();
    }
  }
}

/** Append only new contiguous bytes. A failed assembly starts a new decoder, never an extra request. */
export default function OriginalPreview({ transfer }: { transfer: ParallelOriginal }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || typeof ImageDecoder === 'undefined') return;
    const type = originalImageType(transfer.raw);
    let decoder: ImageDecoder | undefined;
    let stream: ReadableStreamDefaultController<Uint8Array>;
    let sent = 0;
    let frame = 0;
    const reset = () => {
      cancelAnimationFrame(frame);
      decoder?.close();
      decoder = undefined;
      canvas.width = 0;
      sent = 0;
    };
    const stop = transfer.watchPrefix((bytes) => {
      if (!bytes.length) return reset();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        try {
          if (!decoder) {
            const data = new ReadableStream<Uint8Array>({
              start: (controller) => {
                stream = controller;
              },
            });
            decoder = new ImageDecoder({ type, data });
            void decoder.completed.catch(() => {});
            void paintScans(decoder, canvas).catch(() => {});
          }
          stream.enqueue(bytes.subarray(sent));
          sent = bytes.length;
        } catch {
          // A device may expose WebCodecs but not this format. Keep the verified transfer.
          stop();
          reset();
        }
      });
    });
    return () => {
      stop();
      reset();
    };
  }, [transfer]);
  return (
    <>
      <LoadingIndicator variant="contained" size="md" tone="on-media" label="正在加载原图" />
      <canvas
        ref={ref}
        aria-hidden="true"
        width={0}
        className="pointer-events-none absolute inset-0 m-auto max-h-full max-w-full object-contain"
      />
    </>
  );
}
