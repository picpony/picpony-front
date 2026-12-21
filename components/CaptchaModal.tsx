'use client';

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { guardChallenge, guardVerify } from '@/lib/api/picpony';
import { isApiError, apiErrorMessage } from '@/lib/api/errors';
import type { CaptchaChallenge } from '@/lib/types/captcha';
import Spinner from './Spinner';
import Modal from './Modal';
import SliderCaptcha from './SliderCaptcha';
import Button from './Button';

interface CaptchaModalProps {
  loginAccount?: string;
  isOpen: boolean;
  onClose: () => void;
  /** The solved challenge's single-use proof (`captcha_proof`). */
  onVerify: (proof: string) => void;
}

/** Mounted only while the dialog is open. Never forward a proof from a cancelled attempt. */
function PonyGuard({ onVerify, loginAccount }: Pick<CaptchaModalProps, 'onVerify' | 'loginAccount'>) {
  const latest = useRef(onVerify);
  const pending = useRef<AbortController | null>(null);
  const [slider, setSlider] = useState<CaptchaChallenge | true | null>(null);
  const [photo, setPhoto] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    latest.current = onVerify;
  }, [onVerify]);

  useEffect(() => {
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    let finish = 0;
    const run = async () => {
      if (!loginAccount || !globalThis.crypto?.subtle) {
        setSlider(true);
        return;
      }
      try {
        const challenge = await guardChallenge(signal, loginAccount);
        if (signal.aborted) return;
        if (challenge.kind === 'slider') {
          setSlider(challenge);
          return;
        }
        setPhoto(challenge.background);
        const started = performance.now();
        const result = await guardVerify(challenge, signal);
        if (signal.aborted) return;
        if (!result.proof) throw new Error('验证失败');
        // Keep the illustration and status visible even on fast hardware.
        finish = window.setTimeout(
          () => {
            if (signal.aborted) return;
            setDone(true);
            finish = window.setTimeout(() => {
              if (!signal.aborted) latest.current(result.proof);
            }, 450);
          },
          Math.max(0, 1050 - (performance.now() - started)),
        );
      } catch (err) {
        if (signal.aborted) return;
        if (isApiError(err) && err.status === 429) {
          setError(apiErrorMessage(err));
          return;
        }
        setSlider(true);
      }
    };
    // Do not issue a second challenge during the development Strict Mode remount.
    const start = window.setTimeout(() => void run(), 0);
    return () => {
      controller.abort();
      window.clearTimeout(start);
      window.clearTimeout(finish);
    };
  }, [loginAccount]);

  if (slider) return <SliderCaptcha active onVerify={onVerify} initial={slider === true ? undefined : slider} />;
  return (
    <div className="flex w-78 max-w-full flex-col gap-3">
      <div className="aspect-2/1 w-full overflow-hidden rounded-md bg-surface-container-highest">
        {photo && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={photo}
            width={310}
            height={155}
            alt="小马插画"
            draggable={false}
            className="block h-full w-full object-contain"
          />
        )}
      </div>
      <div role="status" aria-live="polite" className="flex min-h-10 items-center gap-2">
        {!done && !error && <Spinner size="sm" />}
        <span className={error ? 'text-body-s text-error' : 'text-body-m text-on-surface'}>
          {error || (done ? '验证成功' : '正在验证浏览器…')}
        </span>
        {!done && !error && (
          <div className="ml-auto">
            <Button
              variant="text"
              onClick={() => {
                pending.current?.abort();
                setSlider(true);
              }}
            >
              改用滑块
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function CaptchaModal({ isOpen, onClose, onVerify, loginAccount }: CaptchaModalProps) {
  /* Renders null on the server and before hydration: the captcha needs browser
     APIs, and the Modal is client-only anyway. */
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  if (!mounted) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="fit"
      hideCloseButton
      title="安全验证"
      footer={
        <Button variant="text" onClick={onClose}>
          取消
        </Button>
      }
    >
      {isOpen && <PonyGuard key={loginAccount} loginAccount={loginAccount} onVerify={onVerify} />}
    </Modal>
  );
}
