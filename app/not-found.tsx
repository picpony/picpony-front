import { MdHome } from 'react-icons/md';
import EmptyState from '@/components/EmptyState';
import StatusIllustration from '@/components/StatusIllustration';
import ButtonLink from '@/components/ButtonLink';

/**
 * `fill` because this block *is* the route: without it the half-viewport floor left the
 * sentence in the upper third of an otherwise blank screen.
 *
 * One action, not two — the header on this route already carries a home link and search.
 * ButtonLink retains anchor semantics and the shared control presentation during SSR.
 */
export default function NotFound() {
  return (
    <EmptyState
      fill
      icon={<StatusIllustration artwork="404" />}
      title="这里什么都没有"
      description="页面可能已被删除，或链接地址有误"
      action={
        <ButtonLink href="/" variant="filled" icon={<MdHome />}>
          回到首页
        </ButtonLink>
      }
    />
  );
}
