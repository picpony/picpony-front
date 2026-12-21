'use client';

import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { MdClose } from '@/components/icons/shell';
import IconButton from './IconButton';
import Modal from './Modal';
import LottieIcon from './LottieIcon';
import Logo from './Logo';
import FollowHeight from './FollowHeight';
import LoadingIndicator from '@/components/LoadingIndicator';
import { cn } from '@/lib/utils';
import { useMotionTier } from '@/lib/appearance';
import { useMediaQuery } from '@/lib/hooks';
import { MEDIA } from '@/lib/constants';

// Modal owns focus, history and closing even while the form chunk is loading. Its body is
// mounted only when shown, so the shell never loads the forms merely to provide openAuth.
const AuthForms = lazy(() => import('./AuthForms'));
/* Module scope: the React Compiler does not lower a dynamic `import()` inside a component. */
const loadLoginArtwork = () => import('@/lib/lottie/login.json').then((m) => m.default);

export type AuthView = 'login' | 'register' | 'reset';

interface AuthContextValue {
  openAuth: (view?: AuthView) => void;
  closeAuth: () => void;
  switchView: (view: AuthView) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuthModal() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuthModal 必须在 AuthProvider 内使用');
  return ctx;
}

/**
 * A sign-up that is waiting for its e-mail code. It outlives the dialog — and, through
 * `sessionStorage`, a reload or a phone discarding the tab while the user fetches the code
 * from their mail app: without it, closing the dialog threw the verification step away for
 * good and signing up again failed because the account already existed. It ends when the code
 * is accepted or the user explicitly starts over. No password is kept.
 */
export interface PendingRegistration {
  /** The backend's id for the code request (`verification`); a resend replaces it. */
  verification: string;
  username: string;
  email: string;
}

const PENDING_REGISTRATION_KEY = 'picpony_pending_registration';

function readPendingRegistration(): PendingRegistration | null {
  try {
    const raw = sessionStorage.getItem(PENDING_REGISTRATION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PendingRegistration> | null;
    if (
      value &&
      typeof value.verification === 'string' &&
      typeof value.username === 'string' &&
      typeof value.email === 'string'
    ) {
      return { verification: value.verification, username: value.username, email: value.email };
    }
  } catch {
    // Storage can be disabled; the step then lasts as long as the page.
  }
  return null;
}

function writePendingRegistration(value: PendingRegistration | null) {
  try {
    if (value) sessionStorage.setItem(PENDING_REGISTRATION_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(PENDING_REGISTRATION_KEY);
  } catch {
    // As above: the in-memory copy still carries the step for this page.
  }
}

/** Where a view switch hands the value the user already typed (忘记密码 carries the account). */
export interface ViewSwitch {
  view: AuthView;
  account?: string;
}

// 全局登录弹窗：登录/注册/找回共用，切换视图时窗口不关闭
export function AuthProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const [view, setView] = useState<AuthView>('login');
  // 验证码弹窗打开时禁用外层 Esc，避免误关整窗
  const [captchaOpen, setCaptchaOpen] = useState(false);
  const [flow, setFlow] = useState(0);
  /** A switch inside an open dialog plays the pane swap; the dialog's own entrance does not. */
  const [switched, setSwitched] = useState(false);
  const [prefillAccount, setPrefillAccount] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState<PendingRegistration | null>(null);
  const flowRef = useRef(0);
  const openRef = useRef(false);

  const openAuth = useCallback((v: AuthView = 'login') => {
    openRef.current = true;
    setFlow(++flowRef.current);
    setCaptchaOpen(false);
    setSwitched(false);
    setPrefillAccount(undefined);
    // Read at the gesture, not during render: storage is not there on the server.
    setPending(readPendingRegistration());
    setView(v);
    setIsOpen(true);
  }, []);

  const closeAuth = useCallback(() => {
    openRef.current = false;
    flowRef.current += 1;
    setCaptchaOpen(false);
    setIsOpen(false);
  }, []);

  const switchTo = useCallback((next: ViewSwitch) => {
    setFlow(++flowRef.current);
    setCaptchaOpen(false);
    setSwitched(true);
    setPrefillAccount(next.account);
    setView(next.view);
  }, []);

  const switchView = useCallback((v: AuthView) => switchTo({ view: v }), [switchTo]);

  const updatePending = useCallback((value: PendingRegistration | null) => {
    writePendingRegistration(value);
    setPending(value);
  }, []);

  /* Consumers open the dialog; its local view does not affect them. Keeping the actions stable
     avoids re-rendering the shell and the page beneath it on every open, close or view switch. */
  const value = useMemo(() => ({ openAuth, closeAuth, switchView }), [openAuth, closeAuth, switchView]);

  return (
    <AuthContext.Provider value={value}>
      {children}
      <AuthModal
        isOpen={isOpen}
        view={view}
        onClose={closeAuth}
        onSwitch={switchTo}
        captchaOpen={captchaOpen}
        onCaptchaChange={setCaptchaOpen}
        flow={flow}
        switched={switched}
        prefillAccount={prefillAccount}
        pending={pending}
        onPendingChange={updatePending}
        isCurrentFlow={() => openRef.current && flowRef.current === flow}
      />
    </AuthContext.Provider>
  );
}

/** What every view receives from the dialog. */
export interface AuthFormProps {
  headingId: string;
  onSwitch: (next: ViewSwitch) => void;
  onCaptchaChange: (open: boolean) => void;
  onSuccess: () => void;
  isCurrentFlow: () => boolean;
  /** Typed input exists: a stray tap on the scrim must not throw it away. */
  onDirtyChange: (dirty: boolean) => void;
  /** Put focus in a form when it arrives, including a deferred first load. */
  focusOnMount: boolean;
  /** Under a mouse the first field takes focus; under a finger that would raise the keyboard. */
  finePointer: boolean;
  /** The account typed on the sign-in form, handed to the reset form. */
  prefillAccount?: string;
  pending: PendingRegistration | null;
  onPendingChange: (value: PendingRegistration | null) => void;
}

function AuthModal({
  isOpen,
  view,
  onClose,
  onSwitch,
  captchaOpen,
  onCaptchaChange,
  flow,
  switched,
  prefillAccount,
  pending,
  onPendingChange,
  isCurrentFlow,
}: {
  isOpen: boolean;
  view: AuthView;
  onClose: () => void;
  onSwitch: (next: ViewSwitch) => void;
  captchaOpen: boolean;
  onCaptchaChange: (open: boolean) => void;
  flow: number;
  switched: boolean;
  prefillAccount?: string;
  pending: PendingRegistration | null;
  onPendingChange: (value: PendingRegistration | null) => void;
  isCurrentFlow: () => boolean;
}) {
  const headingId = useId();
  const overlayTier = useMotionTier('overlay');
  const finePointer = useMediaQuery(MEDIA.pointerFine);
  const artworkVisible = useMediaQuery(MEDIA.md);
  /* Keyed on the flow, so a fresh form never inherits the last one's answer: each form
     reports its own state after it mounts. */
  const [dirtyFlow, setDirtyFlow] = useState<number | null>(null);
  const onDirtyChange = useCallback(
    (dirty: boolean) => setDirtyFlow((current) => (dirty ? flow : current === flow ? null : current)),
    [flow],
  );
  const dirty = dirtyFlow === flow;

  const shared: Omit<AuthFormProps, 'onSuccess'> = {
    headingId,
    onSwitch,
    onCaptchaChange,
    isCurrentFlow,
    onDirtyChange,
    // A cold lazy form arrives after Modal has focused its loading state.
    focusOnMount: true,
    finePointer,
    prefillAccount,
    pending,
    onPendingChange,
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="4xl"
      aria-labelledby={headingId}
      bodyClassName="p-0"
      closeOnEscape={!captchaOpen}
      // 已输入内容时，点击遮罩不关闭（关闭按钮、Esc 与返回键仍然有效）
      closeOnOverlayClick={!dirty}
      hideCloseButton
      // Only the standard tier recedes behind the challenge. Modal owns the foreground transform.
      panelClassName={
        overlayTier === 'standard'
          ? cn('transition-[scale] spring-default-spatial', captchaOpen ? 'scale-98' : 'scale-100')
          : undefined
      }
    >
      {/* 手机高度跟随内容自适应，桌面保持固定较高高度 */}
      <div className="flex md:min-h-[min(40rem,calc(100dvh-3rem))]">
        <div
          aria-hidden="true"
          className="hidden md:flex md:w-3/5 items-center justify-center bg-surface-container-low"
        >
          {/* CSS hides this column on a phone, but does not stop a mounted player from loading
              its artwork and building an SVG. Mount it only at the column's own breakpoint. */}
          {artworkVisible && (
            <LottieIcon
              className="w-4/5 max-w-md"
              load={loadLoginArtwork}
              /* 3257×2148, the composition's own box. Reserving it matters more here
                 than on /search: this pane is 60% of a 640px-tall dialog, so an
                 unreserved host let the form column decide the height and then
                 resized it when the chunk landed. */
              aspect={3257 / 2148}
              /* Keep the login illustration across every motion tier: below `standard`,
                 hold its final frame statically instead of substituting the wordmark. */
              staticMode="last-frame"
              /* Explicit width: `LottieIcon` centres its fallback in a shrink-to-fit grid cell,
                 so a percentage width on `.logo-mask` resolved to 0px while loading or if
                 loading fails. */
              fallback={<Logo className="h-auto w-56 max-w-full text-on-surface" interactive={false} />}
              /* The illustration is a chunk away on a cold open, and the wordmark there reads as
                 the finished artwork. Say "loading" in the meantime: the same morphing shape the
                 rest of the app waits on, drawn on the pane itself with no disc behind it. */
              loading={<LoadingIndicator variant="default" size="lg" paused={!isOpen} delay={120} />}
            />
          )}
        </div>
        {/* flex-col + my-auto：内容短时垂直居中。The dialog's body is the one scroller;
            pretty wrapping reaches every helper line under the fields, so no rule
            ends on a lone character. */}
        <div className="relative flex w-full flex-col p-6 text-pretty sm:p-8 md:w-2/5">
          <div className="pointer-events-none sticky top-5 z-10 -mt-1 -mr-2 -mb-9 flex justify-end sm:top-7">
            <IconButton
              onClick={onClose}
              aria-label="关闭"
              dismiss
              className="pointer-events-auto"
              icon={<MdClose />}
            />
          </div>
          <FollowHeight className="my-auto">
            <div
              key={`${view}:${flow}`}
              /* A view switch owns this fade; opening the dialog already fades its panel. */
              className={cn(switched && 'animate-page-transition')}
            >
              <Suspense
                fallback={
                  <div className="flex min-h-72 items-center justify-center">
                    <h2 id={headingId} tabIndex={-1} data-autofocus className="sr-only">
                      {view === 'login' ? '登录' : view === 'register' ? '注册' : '找回密码'}
                    </h2>
                    <LoadingIndicator variant="contained" size="md" label="加载中" paused={!isOpen} delay={120} />
                  </div>
                }
              >
                <AuthForms {...shared} view={view} onSuccess={onClose} />
              </Suspense>
            </div>
          </FollowHeight>
        </div>
      </div>
    </Modal>
  );
}
