"""Playwright assertions for `tests/browser/presenceFocus.mjs`."""
import json
import sys

from playwright.sync_api import sync_playwright

from runtime import launch_browser

ACTIVE = "(()=>{const a=document.activeElement;return a===document.body?'BODY':(a.id||a.tagName)})()"


def run(origin):
    checks = []

    def ok(name):
        checks.append(name)

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            page = browser.new_page()
            cdp = page.context.new_cdp_session(page)
            cdp.send('Performance.enable')
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(origin + '/', wait_until='networkidle')

            remove = lambda item_id: page.evaluate('(i)=>{window.fx.remove(i);return ' + ACTIVE + ';}', item_id)

            def fresh(tier):
                page.evaluate('(t)=>{window.__tier=t;window.fx.reset();}', tier)
                page.wait_for_timeout(450)

            for tier in ('standard', 'reduced', 'off'):
                fresh(tier)
                # 1. inside a leaving row: the same control of the row now in its place, then of the one before
                page.focus('#menu-b')
                result = page.evaluate("""() => {
                    window.fx.remove('b');
                    const leaving = document.getElementById('row-b');
                    const next = document.getElementById('row-c');
                    const plays = (node, prop) => node?.getAnimations().some(a =>
                        a.effect.getKeyframes().some(frame => prop in frame)) ?? false;
                    return [document.activeElement.id, plays(leaving, 'opacity'), plays(next, 'transform')];
                }""")
                assert result == ['menu-c', tier != 'off', tier == 'standard'], (tier, result)
                got = remove('c')
                assert got == 'menu-a', (
                    tier,
                    'last of two goes back',
                    got,
                    page.evaluate("()=>[...document.querySelectorAll('ul > li')].map(l=>l.id+(l.inert?'(inert)':''))"),
                )
                # 2. the last row: the fallback (a heading: a landing, no tab stop left behind)
                got = remove('a')
                assert got == 'empty-heading', (tier, got)
                assert page.evaluate("()=>document.getElementById('empty-heading').hasAttribute('data-route-focus')")
                page.wait_for_timeout(450)
                # 3. a lost focus is placed only for a claimed removal, at the slot the row last had
                fresh(tier)
                page.focus('#menu-a')
                page.evaluate('()=>document.activeElement.blur()')
                assert remove('a') == 'BODY', (tier, 'unclaimed lost focus must stay')
                page.focus('#menu-b')
                page.evaluate("()=>{window.fx.claim(['b']);document.activeElement.blur();}")
                assert remove('b') == 'menu-c', (tier, 'claimed lost focus is placed at the same control')
                # 4. a live focus elsewhere is never moved, claimed or not
                fresh(tier)
                page.evaluate("()=>window.fx.claim(['a'])")
                page.focus('#elsewhere')
                assert remove('a') == 'elsewhere', (tier, 'live focus moved')
                # 5. a released claim is no claim
                page.evaluate("()=>{window.fx.claim(['b']);window.fx.release();}")
                page.evaluate('()=>document.activeElement.blur()')
                assert remove('b') == 'BODY', (tier, 'released claim still placed focus')
                # 6. a control the row disables while its delete is out does not shift the count
                fresh(tier)
                page.focus('#menu-a')
                page.evaluate("()=>window.fx.busy('a')")
                assert remove('a') == 'menu-b', (tier, 'slot shifted by a disabled control')
                ok('presence-focus-' + tier)

                # Count disabled actions but not optional links in unrelated columns.
                result = page.evaluate(
                    """tier=>{
                      window.__tier='off';
                      window.table.rows(['0','1','2','3','4','5','6']);
                      window.__tier=tier;
                      window.scrollTo(0,0);
                      document.getElementById('delete-1').focus({preventScroll:true});
                      window.table.rows(['5','6']);
                      const next = document.querySelector('#records [data-presence-key="5"]');
                      const style = getComputedStyle(next);
                      return {focus:document.activeElement.id, top:style.marginTop, corner:style.borderTopLeftRadius,
                        leavers:document.querySelectorAll('#records [data-presence-row]').length,
                        moving:next.getAnimations().some(a=>a.effect.getKeyframes().some(k=>k.transform))};
                    }""",
                    tier,
                )
                assert result == {'focus': 'delete-5', 'top': '0px', 'corner': '16px',
                                  'leavers': 0 if tier == 'off' else 5, 'moving': tier == 'standard'}, (tier, result)
                page.focus('#delete-6')
                assert page.evaluate("()=>{window.table.rows(['5']);return document.activeElement.id}") == 'delete-5'
                assert page.evaluate(
                    """()=>{
                      window.table.rows([]);
                      return document.activeElement.tabIndex===-1 && !!document.activeElement.closest('#records');
                    }"""
                )
                page.wait_for_function("()=>!document.querySelector('#records [data-presence-row]')")
                ok('data-table-focus-and-motion-' + tier)

            page.evaluate("()=>{window.table.rows(['0','1']);window.table.paging(true)}")
            assert page.locator('#records .m3-table-container').get_attribute('aria-busy') == 'true'
            assert page.locator('#records [inert].paging-dim').count() == 1
            page.focus('#elsewhere')
            page.evaluate("()=>{window.table.paging(false);window.table.rows(['1'])}")
            assert page.evaluate(ACTIVE) == 'elsewhere'
            assert page.locator('#records [inert].paging-dim').count() == 0
            ok('data-table-paging')

            # An undo can land after a preference change, while a standard fade still owns the row.
            restored = page.evaluate(
                """()=>{
                  window.table.rows(['0','1']);
                  window.__tier='standard';
                  window.table.rows(['1']);
                  window.__tier='off';
                  window.table.rows(['0','1']);
                  const control = document.getElementById('delete-0');
                  control.focus({preventScroll:true});
                  return document.activeElement===control && !control.closest('[data-presence-row]');
                }"""
            )
            assert restored
            ok('data-table-interrupted-restore')

            # 7. a block leaving with the focus inside hands it to its fallback, on the commit that starts the exit
            page.evaluate("()=>{window.__tier='standard';}")
            page.focus('#in-block')
            got = page.evaluate('()=>{window.fx.hideBlock();return ' + ACTIVE + ';}')
            assert got == 'block-landing', got
            ok('presence-block-focus')

            # 8. tabs: one tab stop, moved to the selected tab after the commit, never written by React
            stops = lambda: page.evaluate("()=>[...document.querySelectorAll('[role=tab]')].map(t=>t.tabIndex)")
            assert stops() == [0, -1, -1], stops()
            page.evaluate(
                """()=>{
                  window.__writes=[];
                  const o=Element.prototype.setAttribute;
                  Element.prototype.setAttribute=function(n,v){
                    if(n==='tabindex')window.__writes.push(v);
                    return o.call(this,n,v);
                  };
                }"""
            )
            page.evaluate("()=>window.fx.tab('three')")
            assert stops() == [-1, -1, 0], stops()
            assert page.evaluate('()=>window.__writes.length') == 0, page.evaluate('()=>window.__writes')
            page.get_by_role('tab', name='三', exact=True).focus()
            page.keyboard.press('ArrowLeft')
            assert stops() == [-1, 0, -1], stops()
            page.keyboard.press('Home')
            assert stops() == [0, -1, -1], stops()
            page.keyboard.press('End')
            assert stops() == [-1, -1, 0], stops()
            ok('tabs-roving-stop')

            # A press only primes a switch: the outgoing tab still owns the foreground until play.
            phases = page.evaluate(
                """async()=>{
                  const main = document.createElement('main');
                  main.className = 'app-scroller';
                  main.innerHTML = `<div data-page-plane><div><div data-tab-panel>
                    <div data-tab-pane data-tab-pane-active><div data-page-loading></div></div>
                    <div data-tab-pane inert><div data-page-loading></div></div>
                  </div></div></div><div><footer></footer></div>`;
                  const panel = main.querySelector('[data-tab-panel]');
                  const [current, next] = panel.children;
                  const {bindPageEnd, isPageLoading} = window.pageLoading;
                  const stop = bindPageEnd(main.querySelector('footer'));
                  const phases = [isPageLoading()];
                  const sample = async (prime, leaving) => {
                    panel.toggleAttribute('data-tab-primed', prime);
                    current.toggleAttribute('data-tab-pane-leaving', leaving);
                    next.toggleAttribute('data-tab-pane-entering', leaving);
                    await Promise.resolve();
                    phases.push(isPageLoading());
                  };
                  await sample(true, true);
                  await sample(false, false);
                  await sample(false, true);
                  stop();
                  return phases;
                }"""
            )
            assert phases == [True, True, True, False], phases
            ok('tabs-primed-loading')

            # A batch costs a bounded number of layout/style passes, independent of the number removed.
            def metrics():
                return {item['name']: item['value'] for item in cdp.send('Performance.getMetrics')['metrics']}

            batches = []
            batch_samples = []
            for count in (1, 24):
                page.evaluate("()=>{window.__tier='standard';window.batch.reset();}")
                page.wait_for_timeout(300)
                before = metrics()
                sample = page.evaluate(
                    """count=>{
                      const row=document.getElementById('batch-row-'+count);
                      const old=row.getBoundingClientRect().top;
                      const radii=[...document.querySelectorAll('#batch-list > li')].slice(0,count).map(el=>getComputedStyle(el).borderRadius);
                      let afterWrites=0;
                      const computed=window.getComputedStyle;
                      window.getComputedStyle=function(el,...args){
                        if(el.matches?.('.batch-row.m3-row')&&document.querySelector('#batch-list > li[style*="position: absolute"]'))afterWrites++;
                        return computed.call(this,el,...args);
                      };
                      try { window.batch.remove(count); } finally { window.getComputedStyle=computed; }
                      const leavers=[...document.querySelectorAll('#batch-list > li')].filter(el=>el.inert);
                      return {old,now:row.getBoundingClientRect().top,afterWrites,leavers:leavers.length,
                        radiiHeld:leavers.every((el,index)=>el.style.borderRadius===radii[index])};
                    }""",
                    count,
                )
                after = metrics()
                batches.append({
                    'rows': count,
                    'layout': after['LayoutCount'] - before['LayoutCount'],
                    'style': after['RecalcStyleCount'] - before['RecalcStyleCount'],
                    'readAfterWrite': sample['afterWrites'],
                })
                batch_samples.append(sample)
                assert sample['leavers'] == count, sample
                assert abs(sample['now'] - sample['old']) < 1, ('batch jumped before its first frame', sample)
                page.wait_for_timeout(300)
                assert page.locator('#batch-list > li').count() == 32 - count
            print(json.dumps({'presenceBatch': batches}), flush=True)
            assert all(sample['radiiHeld'] for sample in batch_samples), ('leaving corners changed', batch_samples)
            assert batches[1]['readAfterWrite'] == 0, batches
            assert batches[1]['layout'] <= batches[0]['layout'] + 2, batches
            assert batches[1]['style'] <= batches[0]['style'] + 3, batches
            ok('presence-batch-layout')

            # A second removal, then undo during its glide, starts from the actual pose on screen.
            page.evaluate('()=>window.batch.reset()')
            page.wait_for_timeout(300)
            interrupted = page.evaluate(
                """async()=>{
                  const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                  const row=document.getElementById('batch-row-24');
                  window.batch.remove(8);
                  await frames();
                  const beforeRemove=row.getBoundingClientRect().top;
                  window.batch.remove(12);
                  const afterRemove=row.getBoundingClientRect().top;
                  await frames();
                  const beforeRestore=row.getBoundingClientRect().top;
                  window.batch.restore();
                  return {removeJump:Math.abs(row.getBoundingClientRect().top-beforeRestore),
                    firstJump:Math.abs(afterRemove-beforeRemove),
                    pinned:[...document.querySelectorAll('#batch-list > li')].some(el=>el.inert||el.style.position==='absolute')};
                }"""
            )
            assert interrupted['firstJump'] < 1 and interrupted['removeJump'] < 1 and not interrupted['pinned'], interrupted
            page.wait_for_timeout(300)
            assert page.locator('#batch-list > li').count() == 32
            ok('presence-batch-interrupt-restore')

            # A quick filter switch can reuse the actual DOM node before its old fade completes.
            for tier in ('standard', 'reduced'):
                reused = page.evaluate(
                    """tier=>{
                      window.__tier=tier;
                      const row=document.getElementById('batch-row-0');
                      window.batch.remove(1);
                      const leaving=row.inert && row.style.position==='absolute' && row.getAnimations().length>0;
                      const own=row.animate({outlineOffset:['0px','1px']},1000);
                      window.batch.replace();
                      const button=document.getElementById('batch-control-0');
                      button.focus({preventScroll:true});
                      const remaining=row.getAnimations();
                      own.cancel();
                      return {leaving,same:row===button.parentElement,focus:document.activeElement===button,
                        position:row.style.position,pointer:row.style.pointerEvents,
                        grouped:row.classList.contains('m3-row'),onlyOwn:remaining.length===1 && remaining[0]===own};
                    }""",
                    tier,
                )
                assert reused == {'leaving': True, 'same': True, 'focus': True, 'position': '',
                                  'pointer': '', 'grouped': True, 'onlyOwn': True}, (tier, reused)
            ok('presence-reset-interrupted-exit')

            # An update in a concealed, retained pane must not lay out its descendants or animate them.
            page.evaluate("()=>{window.__tier='standard';window.batch.reset();}")
            page.wait_for_timeout(300)
            hidden = page.evaluate(
                """()=>{
                  window.batch.show(false);
                  document.getElementById('elsewhere').focus();
                  const box=Element.prototype.getBoundingClientRect,animate=Element.prototype.animate;
                  let reads=0,runs=0;
                  Element.prototype.getBoundingClientRect=function(){if(this.closest('#batch-pane'))reads++;return box.call(this);};
                  Element.prototype.animate=function(...args){if(this.closest('#batch-pane'))runs++;return animate.apply(this,args);};
                  try { window.batch.remove(24); } finally { Element.prototype.getBoundingClientRect=box;Element.prototype.animate=animate; }
                  return {reads,runs,rows:document.querySelectorAll('#batch-list > li').length,focus:document.activeElement.id};
                }"""
            )
            assert hidden == {'reads': 0, 'runs': 0, 'rows': 8, 'focus': 'elsewhere'}, hidden

            # If it was visible when the removal started, restoring it while hidden releases the pinned rows.
            page.evaluate('()=>window.batch.reset()')
            page.wait_for_timeout(300)
            hidden_restore = page.evaluate(
                """()=>{
                  window.batch.remove(12);
                  window.batch.show(false);
                  const box=Element.prototype.getBoundingClientRect,animate=Element.prototype.animate;
                  let reads=0,runs=0;
                  Element.prototype.getBoundingClientRect=function(){if(this.closest('#batch-pane'))reads++;return box.call(this);};
                  Element.prototype.animate=function(...args){if(this.closest('#batch-pane'))runs++;return animate.apply(this,args);};
                  try { window.batch.restore(); } finally { Element.prototype.getBoundingClientRect=box;Element.prototype.animate=animate; }
                  return {reads,runs,rows:document.querySelectorAll('#batch-list > li').length,
                    pinned:[...document.querySelectorAll('#batch-list > li')].some(el=>el.inert||el.style.position==='absolute')};
                }"""
            )
            assert hidden_restore == {'reads': 0, 'runs': 0, 'rows': 32, 'pinned': False}, hidden_restore
            page.evaluate('()=>window.batch.show(true)')
            page.wait_for_timeout(300)
            assert page.locator('#batch-list > li').count() == 32
            ok('presence-concealed-pane')

            # A claimed deletion answered while hidden still consumes the claim, including off.
            for tier in ('standard', 'reduced', 'off'):
                focus = page.evaluate(
                    """tier=>{
                      window.__tier=tier;
                      window.batch.reset();
                      document.getElementById('batch-control-0').focus();
                      window.batch.claim(['0']);
                      window.batch.show(false);
                      document.activeElement.blur();
                      window.batch.remove(1);
                      window.batch.restore();
                      window.batch.show(true);
                      document.activeElement.blur();
                      window.batch.remove(1);
                      return document.activeElement===document.body?'BODY':document.activeElement.id;
                    }""",
                    tier,
                )
                assert focus == 'BODY', ('a hidden removal left a stale claim', tier, focus)
            ok('presence-concealed-claim-consumed')
            if errors:
                raise AssertionError(errors)

    print(json.dumps({'ok': True, 'checks': checks}, ensure_ascii=False))


if __name__ == '__main__':
    run(sys.argv[1])
