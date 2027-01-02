'use client';

import { useEffect, useRef, useState } from 'react';
import Button from '@/components/Button';
import { FormProblem, routePayload } from '@/lib/adminSiteTools/model';
import { checkGalleryLink, type LinkResult } from '@/lib/api/checkGalleryLink';
import { validThirdPartyOrigin } from '@/lib/routePlan';

type Props = { busy?: boolean } & (
  { relay: true; input?: never; multiple?: never } | { relay?: false; input: string; multiple?: boolean }
);

export default function LinkCheck(props: Props) {
  return <DraftCheck key={props.input} {...props} />;
}

function DraftCheck({ input, busy, multiple, relay }: Props) {
  const active = useRef<AbortController | null>(null);
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<Record<string, LinkResult | null>>({});
  useEffect(() => () => active.current?.abort(), []);
  async function run() {
    let urls: string[];
    try {
      urls = relay
        ? ['PicPony API']
        : multiple
          ? String(routePayload({ policy: 'third_party', third_party_urls: input }).third_party_urls).split('\n')
          : [validThirdPartyOrigin(input)];
    } catch (error) {
      setResults({
        '': {
          ok: false,
          message: error instanceof FormProblem ? error.fields.third_party_urls || error.message : '请检查线路地址',
        },
      });
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setTesting(true);
    setResults(Object.fromEntries(urls.map((url) => [url, null])));
    for (const url of urls) {
      const result = await checkGalleryLink(relay ? { relay: true } : { origin: url }, controller.signal);
      if (controller.signal.aborted) return;
      setResults((previous) => ({ ...previous, [url]: result }));
    }
    setTesting(false);
  }
  return (
    <div className="min-w-0 space-y-2">
      <Button
        size="xs"
        variant="tonal"
        loading={testing}
        disabled={busy || (!relay && !input.trim())}
        onClick={() => void run()}
      >
        测试链接
      </Button>
      {Object.keys(results).length > 0 && (
        <ul className="space-y-1 text-body-s wrap-anywhere" aria-label="线路测试结果" aria-live="polite">
          {Object.entries(results).map(([url, result]) => (
            <li key={url} className={!result ? 'text-on-surface-variant' : result.ok ? 'text-success' : 'text-error'}>
              {(multiple || relay) && url ? url + '：' : ''}
              {result?.message ?? '等待结果…'}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
