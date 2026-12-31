'use client';

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { guardChallenge, guardVerify } from '@/lib/api/picpony';
import { apiErrorMessage, apiErrorStatus } from '@/lib/api/errors';
import { scaledMs } from '@/lib/appearance';
import { ICON } from '@/lib/icons';
import { SPRING_MS } from '@/lib/spring';
import type { CaptchaChallenge } from '@/lib/types/captcha';
import { cn } from '@/lib/utils';
import Button from './Button';
import CaptchaArtwork from './CaptchaArtwork';
import ErrorRetry from './ErrorRetry';
import { MdCheckCircle, MdOutlineShield } from './icons/shell';
import { MediaLoadingPlaceholder } from './LoadingIndicator';
import Modal from './Modal';
import SliderCaptcha from './SliderCaptcha';
import Spinner from './Spinner';
import SwapContent from './SwapContent';

interface CaptchaModalProps {
  loginAccount?: string;
  isOpen: boolean;
  onClose: () => void;
  /** The solved challenge's single-use proof (`captcha_proof`). */
  onVerify: (proof: string) => void;
}

type BrowserStep = { kind: 'checking' | 'verified'; photo: string } | { kind: 'limited'; message: string };
type GuardStep = BrowserStep | { kind: 'slider'; initial?: CaptchaChallenge; hint?: string };

const manual: GuardStep = { kind: 'slider', hint: '已改用滑块，拖动拼图对齐缺口' };

function firstStep(account: string | null | undefined): GuardStep {
  if (!account) return { kind: 'slider' };
  return globalThis.crypto?.subtle ? { kind: 'checking', photo: '' } : manual;
}

/** Match SliderCaptcha's 2:1 picture, 40/48 dp track, 16 dp gap and body-s hint. */
function BrowserFeedback({ step, active }: { step: BrowserStep; active: boolean }) {
  const [image, setImage] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [slow, setSlow] = useState(false);
  const limited = step.kind === 'limited';
  const verified = step.kind === 'verified';

  useEffect(() => {
    if (!active || step.kind !== 'checking') return;
    const timer = window.setTimeout(() => setSlow(true), 3000);
    return () => window.clearTimeout(timer);
  }, [active, step.kind]);

  return (
    <div className="flex w-78 max-w-full flex-col gap-4">
      <div className="relative grid aspect-2/1 w-full place-items-center overflow-hidden rounded-md bg-surface-container-highest">
        {step.kind === 'checking' &&
          (image === 'failed' ? (
            <MdOutlineShield size={ICON.display} aria-hidden="true" className="text-primary-ink" />
          ) : (
            <>
              <MediaLoadingPlaceholder
                variant="contained"
                size="md"
                paused={!active}
                settled={image === 'ready'}
                className="rounded-md bg-surface-container-highest"
              />
              {step.photo && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={step.photo}
                  width={310}
                  height={155}
                  alt="小马插画"
                  draggable={false}
                  onLoad={() => setImage('ready')}
                  onError={() => setImage('failed')}
                  className={cn(
                    'absolute inset-0 h-full w-full object-contain transition-opacity spring-default-effects',
                    image === 'ready' ? 'opacity-100' : 'opacity-0',
                  )}
                />
              )}
            </>
          ))}
        {limited ? (
          <CaptchaArtwork kind="cooldown" />
        ) : step.photo || verified ? (
          <CaptchaArtwork kind="verified" visible={verified} />
        ) : null}
      </div>
      <div
        role="status"
        aria-atomic="true"
        className="grid min-h-18.5 items-center text-center pointer-coarse:min-h-20.5"
      >
        <SwapContent contentKey={step.kind} active={active}>
          {limited ? (
            <ErrorRetry size="inline" title="暂时无法验证" message={step.message} entrance={false} />
          ) : (
            <div className="flex flex-col items-center gap-1">
              <div className="flex items-center justify-center gap-2 text-title-m text-on-surface">
                {verified ? (
                  <MdCheckCircle size={ICON.standard} aria-hidden="true" className="shrink-0 text-success" />
                ) : image !== 'loading' ? (
                  <span className="inline-flex" aria-hidden="true">
                    <Spinner size="sm" />
                  </span>
                ) : null}
                {verified ? '已通过验证' : step.photo ? '正在验证浏览器…' : '正在准备验证…'}
              </div>
              <p className="text-body-s text-on-surface-variant">
                {verified ? '正在登录…' : slow ? '等待时间较长，可改用滑块' : '验证通过后将自动继续登录'}
              </p>
            </div>
          )}
        </SwapContent>
      </div>
    </div>
  );
}

export default function CaptchaModal({ isOpen, onClose, onVerify, loginAccount }: CaptchaModalProps) {
  const submit = useEffectEvent(onVerify);
  const pending = useRef<AbortController | null>(null);
  const account = isOpen ? loginAccount : null;
  const [attempt, setAttempt] = useState({ account, id: 0 });
  const [step, setStep] = useState<GuardStep>(() => firstStep(account));

  // Keep the last frame while Modal exits. A reopen, even mid-exit, starts a fresh attempt.
  if (account !== attempt.account) {
    setAttempt({ account, id: isOpen ? attempt.id + 1 : attempt.id });
    if (isOpen) setStep(firstStep(account));
  }

  const autoAccount = step.kind === 'checking' || step.kind === 'verified' ? account : null;
  useLayoutEffect(() => {
    if (!autoAccount) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    let finish = 0;
    const run = async () => {
      if (signal.aborted) return;
      try {
        const challenge = await guardChallenge(signal, autoAccount);
        if (signal.aborted) return;
        if (challenge.kind === 'slider') {
          setStep({ kind: 'slider', initial: challenge, hint: '请拖动滑块，将拼图对齐缺口' });
          return;
        }
        setStep({ kind: 'checking', photo: challenge.background });
        const result = await guardVerify(challenge, signal);
        if (signal.aborted) return;
        if (!result.proof) throw new Error('验证失败');
        // Show the confirmation immediately. Only its short feedback beat precedes the handoff.
        setStep({ kind: 'verified', photo: challenge.background });
        finish = window.setTimeout(
          () => {
            if (!signal.aborted) submit(result.proof);
          },
          scaledMs(SPRING_MS.fastSpatial, 'feedback'),
        );
      } catch (err) {
        if (signal.aborted) return;
        setStep(apiErrorStatus(err) === 429 ? { kind: 'limited', message: apiErrorMessage(err) } : manual);
      }
    };
    // Do not issue a second challenge during the development Strict Mode remount.
    const start = window.setTimeout(() => void run(), 0);
    return () => {
      controller.abort();
      pending.current = null;
      window.clearTimeout(start);
      window.clearTimeout(finish);
    };
  }, [autoAccount]);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="fit"
      hideCloseButton
      title="安全验证"
      footer={
        <>
          {step.kind === 'checking' && (
            <Button
              variant="text"
              className="mr-auto"
              onClick={(event) => {
                // Both paths set the same challenge cookie. Abort the automatic request first.
                pending.current?.abort();
                event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
                setStep(manual);
              }}
            >
              改用滑块
            </Button>
          )}
          <Button variant="text" onClick={onClose}>
            取消
          </Button>
        </>
      }
    >
      {step.kind === 'slider' ? (
        <div className={step.hint && 'animate-fade-in'}>
          <SliderCaptcha key={attempt.id} active={isOpen} onVerify={onVerify} initial={step.initial} hint={step.hint} />
        </div>
      ) : (
        <BrowserFeedback key={attempt.id} step={step} active={isOpen} />
      )}
    </Modal>
  );
}
