'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import Button from '@/components/Button';
import ErrorRetry from '@/components/ErrorRetry';
import { useAuthModal } from '@/components/AuthModal';
import PageHeader from '@/components/PageHeader';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import Tabs from '@/components/Tabs';
import TabPanes, { TabPane } from '@/components/TabPanes';
import { useSession } from '@/lib/hooks';
import { isScreenQuiet, subscribeScreenQuiet } from '@/lib/overlay';
import { getAppScroller } from '@/lib/appScroller';
import { scrollAppToElement } from '@/lib/scrollTo';
import type { SemanticSearchConfig } from '@/lib/semanticConfig';
import { retrySettingsSync, useSettingsSyncState } from '@/lib/settingsSync';
import { useSemanticConfig } from '@/lib/useSiteStatus';
import AccountPane from './AccountPane';
import PersonalisePane from './PersonalisePane';
import PreferencesPane from './PreferencesPane';
import {
  clearSettingsSection,
  dropQueuedSettingsAddress,
  isSettingsTab,
  landingTab,
  readSettingsSection,
  replaceSettingsAddress,
  requestSettingsSection,
  settingsTabs,
  subscribeSettingsSection,
  type SettingsTab,
} from './tabs';

const TAB_ROW_LABEL = '设置分区';
const noSubscription = () => () => {};
const notQuiet = () => false;
const notRequested = () => null;
/** As long as the shell waits for a returning page's boundary (`lib/scrollMemory.ts`). */
const SECTION_SETTLE_MS = 1500;

/**
 * /settings — 偏好 / 账户 / 个性化 (decision 23; see `tabs.ts` for what each holds and the signed-out
 * row). Split by what it holds: `PreferencesPane` (`LinesSection`), `AccountPane` and its dialogs,
 * `PersonalisePane` (`AppearanceSection`), `SettingsRow` (the one row anatomy), `useAccount`,
 * `identity`. The values are this device's and the account's, synced by `lib/settingsSync.ts`.
 *
 * The screen renders once the session is known: the server has neither the device's values nor
 * the session, so its render is the screen's shape — no tab row that could show a tab the visitor
 * is not offered, no defaults that would flip under the reader after hydration.
 */
export default function SettingsContent({ semantic }: { semantic: SemanticSearchConfig }) {
  const { ready } = useSession();
  if (!ready) return <SettingsSkeleton />;
  return <SettingsScreen initialSemantic={semantic} />;
}

function SettingsScreen({ initialSemantic }: { initialSemantic: SemanticSearchConfig }) {
  const semantic = useSemanticConfig(initialSemantic);
  const { token } = useSession();
  const { openAuth } = useAuthModal();
  const signedIn = token !== null;
  const tabParam = useSearchParams().get('tab');
  const requested = isSettingsTab(tabParam) ? tabParam : null;

  const [tab, setTab] = useState<SettingsTab>(() => landingTab(requested ?? 'preferences', signedIn));
  /* Signed out, a link into 账户 lands on 偏好 and is kept, to open once the visitor signs in. */
  const [pending, setPending] = useState<SettingsTab | null>(() =>
    !signedIn && requested && landingTab(requested, false) !== requested ? requested : null,
  );

  /* A link followed while the screen is up selects its tab (or lands, and is kept). */
  const [seen, setSeen] = useState(requested);
  if (seen !== requested) {
    setSeen(requested);
    if (requested && requested !== tab) {
      const landing = landingTab(requested, signedIn);
      setPending(landing === requested ? null : requested);
      setTab(landing);
    }
  }

  /* Signed in on the spot: the kept request opens once the sign-in dialog has gone, so the tab
     changes in view. */
  const quiet = useSyncExternalStore(
    signedIn && pending ? subscribeScreenQuiet : noSubscription,
    isScreenQuiet,
    notQuiet,
  );
  if (signedIn && pending && quiet) {
    setPending(null);
    setTab(landingTab(pending, true));
  }

  /* The row never selects a tab it does not offer: signing out on 账户 lands on 偏好, and the
     choice is forgotten rather than waiting to reappear with the next sign-in. */
  if (landingTab(tab, signedIn) !== tab) setTab(landingTab(tab, signedIn));
  const shown = landingTab(tab, signedIn);

  /* The address names the tab on screen: corrected in place when it names one the row does not
     offer (or no tab at all), kept bare for 偏好 when it was bare. */
  useEffect(() => {
    const addressed = tabParam !== null;
    if (!addressed && shown === 'preferences') return;
    if (requested === shown) return;
    replaceSettingsAddress(shown);
  }, [shown, tabParam, requested]);
  useEffect(() => dropQueuedSettingsAddress, []);

  /* Bring an account prerequisite action or the assistant section into view. The pane's own reads land
     after the screen does — the section mounts on one, the rows above it on another — so the
     placement repeats while the page is still growing, and ends when the reader takes the
     scroller. Bounded by the same wait the shell gives a returning page. */
  const sectionRequest = useSyncExternalStore(subscribeSettingsSection, readSettingsSection, notRequested);
  useEffect(() => {
    if (!sectionRequest) return;
    const scroller = getAppScroller();
    const page = document.querySelector('[data-page-content]');
    if (!scroller || !page) return;
    const deadline = performance.now() + SECTION_SETTLE_MS;
    let timer = 0;
    let focused = false;
    const place = () => {
      const anchor = document.getElementById(sectionRequest);
      /* Not mounted yet, or in a pane that is not on screen: the next size change answers both. */
      if (!anchor || anchor.closest('[inert]') || !anchor.getBoundingClientRect().height) return;
      scrollAppToElement(anchor, { align: 'comfortable', smooth: false });
      if (!focused && anchor instanceof HTMLButtonElement && !anchor.disabled) {
        anchor.focus({ preventScroll: true });
        focused = true;
      }
    };
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      /* Spent either way: a reader who scrolled, or a section that never mounted, must not be
         pulled to it on some later visit. */
      clearSettingsSection();
      scroller.removeEventListener('wheel', stop);
      scroller.removeEventListener('pointerdown', stop);
      document.removeEventListener('keydown', stop);
    };
    const observer = new ResizeObserver(() => {
      if (performance.now() > deadline) {
        stop();
        return;
      }
      place();
    });
    place();
    observer.observe(page);
    timer = window.setTimeout(stop, SECTION_SETTLE_MS);
    scroller.addEventListener('wheel', stop, { passive: true });
    scroller.addEventListener('pointerdown', stop, { passive: true });
    document.addEventListener('keydown', stop);
    return stop;
  }, [sectionRequest]);

  const select = (next: SettingsTab) => {
    setPending(null);
    setTab(next);
    replaceSettingsAddress(next);
  };

  const sync = useSettingsSyncState();

  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader
        title="设置"
        /* The header reserves its action height even after sign-in. */
        actions={
          signedIn ? undefined : (
            <Button variant="tonal" onClick={() => openAuth('login')}>
              登录
            </Button>
          )
        }
      />
      {sync === 'failed' && (
        <div className="mb-4">
          <ErrorRetry
            size="inline"
            title="有设置尚未同步到账号"
            message="已保存在本设备，网络恢复后会自动重试"
            onRetry={retrySettingsSync}
          />
        </div>
      )}
      <Tabs
        activation="manual"
        tabs={settingsTabs(signedIn)}
        value={shown}
        onChange={select}
        label={TAB_ROW_LABEL}
        className="mb-section"
      />
      {/* Leaning: the three panes are static once mounted (docs/transitions.md#window-and-lean), and a pane still
          showing placeholders marks itself loading, which the lean stands down for. */}
      <TabPanes value={shown} lean>
        <TabPane value="preferences">
          <PreferencesPane
            onOpenAccount={(action) => {
              select('account');
              requestSettingsSection(action);
            }}
            semanticAvailable={semantic.availability === 'on'}
          />
        </TabPane>
        {settingsTabs(signedIn).some((item) => item.value === 'account') && (
          <TabPane value="account">
            {/* One instance per account: a sign-in in another tab starts its dialogs afresh. */}
            <AccountPane key={token ?? 'signed-out'} />
          </TabPane>
        )}
        <TabPane value="personalise">
          <PersonalisePane signedIn={signedIn} active={shown === 'personalise'} />
        </TabPane>
      </TabPanes>
    </div>
  );
}

/** Header plus a centred M3E loading indicator while the session resolves. */
export function SettingsSkeleton() {
  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader title="设置" />
      <PageLoadingIndicator size="pane" holdFooter delay={160} label="正在加载设置…" />
    </div>
  );
}
