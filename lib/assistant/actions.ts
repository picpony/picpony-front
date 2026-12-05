import { obj, positiveId, str, type AssistantAction, type JsonObject } from './protocol';

/**
 * The catalogue endpoints this client can execute for `call_site_api`, in 1:1 parity with the
 * backend's `pg::assistant_site_api` executable allowlist: `mode:"read"` rows are dispatched
 * without confirmation, `mode:"write_confirm"` rows only after user confirmation (or under a
 * current full grant). Any other endpoint receives an honest `unsupported_action` receipt.
 * `account_summary`, `my_collections`, `assistant_quota_status`, `my_task_status`,
 * `claim_task_reward` and `search_by_image` are server-owned specialized tools; `search_by_image`
 * uploads a picture the user attached through this front end's own 以图搜图 route.
 */
export const READ_ENDPOINTS = new Set([
  'get_faves',
  'get_recent_contacts',
  'get_tag_subscriptions',
  'get_my_ponies',
  'get_available_ponies',
  'get_shop_items',
  'get_coin_transactions',
  'get_my_badges',
  'get_unread_counts',
  'get_announcement',
  'get_tag_groups',
  'get_block_groups',
]);
export const WRITE_ENDPOINTS = new Set([
  'send_message',
  'create_fave_folder',
  'delete_fave_folders',
  'merge_fave_folders',
  'set_image_fave_folders',
  'toggle_fave',
  'batch_transfer_faves',
  'add_tag_subscription',
  'remove_tag_subscription',
  'save_my_ponies',
]);
export class ActionRejected extends Error {}
const NAVIGATION: Record<string, { label: string; href: string }> = {
  home: { label: '图库', href: '/' },
  forum: { label: '论坛', href: '/?tab=forum' },
  search: { label: '搜索', href: '/search' },
  settings: { label: '设置', href: '/settings' },
  personalise: { label: '个性化', href: '/settings?tab=personalise' },
  account: { label: '账户设置', href: '/settings?tab=account' },
  tasks: { label: '任务', href: '/tasks' },
  favorites: { label: '收藏夹', href: '/favorites' },
  messages: { label: '消息', href: '/messages' },
  shop: { label: '商店', href: '/shop' },
  history: { label: '浏览历史', href: '/history' },
  subscriptions: { label: '标签订阅', href: '/subscriptions' },
  about: { label: '关于', href: '/about' },
};
export const PAGE_CONTROLS = Object.entries(NAVIGATION).map(([id, { label }]) => ({
  id: `nav.${id}`,
  label,
  kind: 'click',
  risk: 'read',
}));
export function controlHref(id: unknown): string | null {
  return typeof id === 'string' && id.startsWith('nav.') ? (NAVIGATION[id.slice(4)]?.href ?? null) : null;
}

/** Same-origin, named application destinations only; no raw URL/DOM execution contract. */
export function assistantHref(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000 || /[\\\u0000-\u001f]/.test(value)) return null;
  try {
    const url = new URL(value, 'https://picpony.top');
    if (url.origin !== 'https://picpony.top' || url.username || url.password || url.hash) return null;
    if (
      !/^(\/(?:settings|tasks(?:\/coins)?|messages|favorites(?:\/folder\/[1-9]\d*)?|shop|history|subscriptions|about|policy|search)?|\/(?:pic|user|forum)\/[1-9]\d*)$/.test(
        url.pathname,
      )
    )
      return null;
    const params = new URLSearchParams();
    for (const key of ['tab', 'q', 'sort', 'dir', 'page', 'tags', 'raw']) {
      const v = url.searchParams.get(key);
      if (v && v.length <= 800) params.set(key, v);
    }
    const query = params.toString();
    return url.pathname + (query ? `?${query}` : '');
  } catch {
    return null;
  }
}
/**
 * Page actions this client performs itself. The backend's tool registry (`assistant_tools::NAMES`)
 * dispatches `get_page_controls`, `interact_page`, `open_search`, and `open_image` to the client;
 * the others are this front end's own page actions, kept for when the registry offers them again.
 */
const PAGE_ACTIONS = [
  'get_page_controls',
  'get_capabilities',
  'open_search',
  'search_images',
  'set_search_filters',
  'navigate',
  'open_settings',
  'open_main_folder',
  'open_folder',
  'open_image',
  'start_folder_slideshow',
];
/** Writes the server itself executes once the user confirms (`assistant_actions::decide_pending`). */
const SERVER_WRITES = ['claim_task_reward'];
function isSupportedNavClick(args: JsonObject): boolean {
  const hasValue = typeof args.value === 'string' && args.value.length > 0;
  return controlHref(args.control_id) !== null && args.action === 'click' && !hasValue;
}
/** Strip an optional audited `domain/` prefix if a model namespaced `call_site_api.endpoint`. */
export function normalizeSiteEndpoint(value: unknown): string {
  const raw = str(value, 120).trim();
  const slash = raw.indexOf('/');
  if (slash > 0 && raw.indexOf('/', slash + 1) === -1) {
    const domain = raw.slice(0, slash);
    const name = raw.slice(slash + 1);
    if (Object.hasOwn(CATALOG_DOMAIN_LABELS, domain) && /^[a-z0-9_]{1,80}$/.test(name)) {
      return name;
    }
  }
  return raw.slice(0, 80);
}
export function actionIsWrite(action: AssistantAction): boolean {
  if (action.name === 'call_site_api') return !READ_ENDPOINTS.has(normalizeSiteEndpoint(action.arguments.endpoint));
  if (action.name === 'interact_page') return !isSupportedNavClick(action.arguments);
  return !PAGE_ACTIONS.includes(action.name);
}
export function actionSupported(action: AssistantAction): boolean {
  if (action.name === 'call_site_api') {
    const endpoint = normalizeSiteEndpoint(action.arguments.endpoint);
    return READ_ENDPOINTS.has(endpoint) || WRITE_ENDPOINTS.has(endpoint);
  }
  if (action.name === 'interact_page') return isSupportedNavClick(action.arguments);
  if (SERVER_WRITES.includes(action.name)) return true;
  return !actionIsWrite(action);
}
/** Human-readable Chinese names for every backend `claim_task_reward` enum value. */
const TASK_LABELS: Record<string, string> = {
  login: '每日签到',
  fav: '每日收藏',
  share: '每日分享',
  comment: '每日评论',
  weekly_upload: '每周上传',
  novice_bind_api: '绑定 API Key',
  novice_verify_api: '核验 API Key',
  novice_set_bg: '设置主页横幅',
};
function taskLabel(value: unknown): string {
  return TASK_LABELS[str(value, 40)] ?? '';
}
/**
 * What the confirmation card says an action does. `folderName` (review P5-O2) turns a folder id
 * into its name where the account's folder list is at hand: 「删除收藏夹：12、15」 asked somebody to
 * confirm an irreversible delete without saying what it deleted.
 */
export function actionLabel(action: AssistantAction, folderName?: (id: number) => string | undefined): string {
  const folders = (value: unknown) => foldersLabel(value, folderName);
  const folder = (value: unknown) => foldersLabel([value], folderName);
  const args = action.arguments;
  const params = obj(args.parameters);
  if (action.name === 'call_site_api') {
    const endpoint = normalizeSiteEndpoint(args.endpoint);
    const ponyList = Array.isArray(params.ponies)
      ? params.ponies
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join('、')
          .slice(0, 500)
      : '';
    const targetFolder = positiveId(params.folder_id);
    const emptyFolderIds = Array.isArray(params.folder_ids) && params.folder_ids.length === 0;
    const labels: Record<string, string> = {
      send_message: `向用户 ${positiveId(params.receiver_id)} 发送私信：${str(params.content, 4000)}`,
      create_fave_folder: `创建收藏夹「${str(params.name, 80)}」`,
      delete_fave_folders: `删除收藏夹及其中记录：${folders(params.folder_ids)}`,
      merge_fave_folders: `将收藏夹 ${folders(params.source_folder_ids)} 合并至 ${folder(params.target_folder_id)}`,
      set_image_fave_folders: emptyFolderIds
        ? `取消收藏图片 ${positiveId(params.image_id)}`
        : `调整图片 ${positiveId(params.image_id)} 的收藏夹：${folders(params.folder_ids)}`,
      toggle_fave: targetFolder
        ? `收藏图片 ${positiveId(params.image_id)} 至 ${folder(targetFolder)}`
        : `收藏图片 ${positiveId(params.image_id)}`,
      batch_transfer_faves: `${params.mode === 'move' ? '移动' : '复制'}图片 ${idsLabel(params.image_ids)} 至收藏夹 ${folders(params.target_folder_ids)}`,
      add_tag_subscription: `订阅标签「${str(params.tag_name, 120)}」`,
      remove_tag_subscription: `取消订阅标签「${str(params.tag_name, 120)}」`,
      save_my_ponies: ponyList ? `保存桌面小马：${ponyList}` : '清空桌面小马',
    };
    return (
      labels[endpoint] ||
      (READ_ENDPOINTS.has(endpoint)
        ? (SITE_ENDPOINT_LABELS[endpoint] ?? '读取站内信息')
        : '此操作需要在对应页面手动完成')
    );
  }
  if (action.name === 'interact_page') {
    if (!isSupportedNavClick(args)) return '此控件需要手动操作';
    const label = PAGE_CONTROLS.find((c) => c.id === args.control_id)?.label;
    return label ? `前往「${label}」页面` : '此控件需要手动操作';
  }
  if (action.name === 'claim_task_reward') {
    const task = taskLabel(args.task);
    return task ? `领取任务奖励（${task}）` : '领取任务奖励';
  }
  const labels: Record<string, string> = {
    open_search: '打开搜索结果页',
    search_images: '查找图片',
    set_search_filters: '调整搜索条件',
    navigate: '打开站内页面',
    open_settings: '打开设置',
    open_folder: '打开收藏夹',
    open_main_folder: '打开主收藏夹',
    start_folder_slideshow: '放映收藏夹',
    open_image: '打开图片',
    get_capabilities: '查看支持的功能',
    get_page_controls: '查看页面入口',
  };
  return labels[action.name] ?? '此操作需要手动完成';
}
/** The line the live turn shows beside the wrench while the model is calling a tool. */
const TOOL_LABELS: Record<string, string> = {
  account_summary: '读取账号信息',
  my_collections: '读取收藏夹',
  assistant_quota_status: '查询彩彩 AI 额度',
  my_task_status: '查询任务进度',
  claim_task_reward: '领取任务奖励',
  get_site_api_catalog: '查询可用功能',
  call_site_api: '执行站内操作',
  get_page_controls: '查看页面控件',
  interact_page: '操作页面控件',
  open_search: '打开搜索结果页',
  open_image: '打开图片详情页',
  lookup_tags: '查询标签',
  search_by_image: '以图搜图',
  search_images: '按标签搜图',
};
const CATALOG_DOMAIN_LABELS: Record<string, string> = {
  account: '账号与设置',
  messages: '消息与公告',
  forum: '论坛与评论',
  dictionary: '词库与标签',
  favorites: '收藏夹',
  tasks_shop: '任务与商店',
  mascot: '吉祥物与小马',
  relay: '站点与中转',
  metrics: '站点统计',
};
const SITE_ENDPOINT_LABELS: Record<string, string> = {
  get_faves: '读取收藏图片',
  get_recent_contacts: '读取联系人',
  get_tag_subscriptions: '读取标签订阅',
  get_my_ponies: '读取桌面小马',
  get_available_ponies: '查询可选小马',
  get_shop_items: '查询商店商品',
  get_coin_transactions: '查询金币明细',
  get_my_badges: '查询我的徽章',
  get_unread_counts: '查询未读消息',
  get_announcement: '读取最新公告',
  get_tag_groups: '读取标签组',
  get_block_groups: '读取屏蔽组',
  send_message: '发送私信',
  create_fave_folder: '新建收藏夹',
  delete_fave_folders: '删除收藏夹',
  merge_fave_folders: '合并收藏夹',
  set_image_fave_folders: '调整图片收藏夹',
  toggle_fave: '收藏图片',
  batch_transfer_faves: '批量整理收藏',
  add_tag_subscription: '订阅标签',
  remove_tag_subscription: '取消订阅标签',
  save_my_ponies: '保存桌面小马',
};
export function toolLabel(name: string, args: JsonObject): string {
  if (name === 'claim_task_reward') {
    const task = taskLabel(args.task);
    return task ? `${TOOL_LABELS[name]} · ${task}` : TOOL_LABELS[name];
  }
  if (name === 'get_site_api_catalog') {
    const domain = CATALOG_DOMAIN_LABELS[str(args.domain, 40)];
    return domain ? `${TOOL_LABELS[name]} · ${domain}` : TOOL_LABELS[name];
  }
  if (name === 'call_site_api') {
    const label = SITE_ENDPOINT_LABELS[normalizeSiteEndpoint(args.endpoint)];
    return label ? `执行操作 · ${label}` : TOOL_LABELS[name];
  }
  if (name === 'interact_page') {
    const control = PAGE_CONTROLS.find((item) => item.id === args.control_id)?.label;
    if (control)
      return args.action === 'click' || args.action === undefined ? `前往页面 · ${control}` : `操作页面 · ${control}`;
    return TOOL_LABELS[name];
  }
  if (name === 'open_search' || name === 'lookup_tags' || name === 'search_images') {
    const query = str(args.query, 80).trim();
    if (query) {
      const shown = query.length > 24 ? `${query.slice(0, 24)}…` : query;
      return `${TOOL_LABELS[name]} · ${shown}`;
    }
    return TOOL_LABELS[name];
  }
  if (name === 'open_image') {
    const id = positiveId(args.image_id);
    return id ? `打开图片 #${id}` : TOOL_LABELS[name];
  }
  return TOOL_LABELS[name] ?? '执行操作';
}
function foldersLabel(value: unknown, name?: (id: number) => string | undefined): string {
  if (!Array.isArray(value)) return '';
  return value
    .map(positiveId)
    .filter(Boolean)
    .map((id) => {
      const known = name?.(id);
      return known ? `「${known.slice(0, 40)}」（${id}）` : String(id);
    })
    .join('、');
}
function idsLabel(value: unknown): string {
  return Array.isArray(value) ? value.map(positiveId).filter(Boolean).join('、') : '';
}
export function requireId(value: unknown): number {
  const id = positiveId(value);
  if (!id) throw new ActionRejected('操作目标无效，未执行');
  return id;
}
export function requireIds(value: unknown, allowEmpty = false): number[] {
  if (!Array.isArray(value) || value.length > 200 || (!allowEmpty && !value.length))
    throw new ActionRejected('操作目标无效，未执行');
  return [...new Set(value.map(requireId))];
}
export function requireText(value: unknown, max = 4000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new ActionRejected('操作内容无效，未执行');
  return value.trim();
}
export function validateSiteSpec(
  action: AssistantAction,
  raw: unknown,
): { endpoint: string; method: 'GET' | 'POST'; values: JsonObject } {
  const request = obj(raw);
  const endpoint = str(request.endpoint, 80);
  const method = request.method;
  if (
    endpoint !== normalizeSiteEndpoint(action.arguments.endpoint) ||
    (method !== 'GET' && method !== 'POST') ||
    (method === 'GET' && !READ_ENDPOINTS.has(endpoint)) ||
    (method === 'POST' && !WRITE_ENDPOINTS.has(endpoint))
  ) {
    throw new Error('此操作不支持自动执行，请前往对应页面手动完成');
  }
  const values = obj(method === 'GET' ? request.query : request.body);
  if (Object.keys(values).some((key) => /token|password|secret|authorization|user_id|url|headers|action/i.test(key)))
    throw new Error('操作包含受限信息，未执行');
  const reviewed = obj(action.arguments.parameters);
  const targets: Record<string, string[]> = {
    send_message: ['receiver_id', 'content'],
    create_fave_folder: ['name'],
    delete_fave_folders: ['folder_ids'],
    merge_fave_folders: ['source_folder_ids', 'target_folder_id'],
    set_image_fave_folders: ['image_id', 'folder_ids'],
    toggle_fave: ['image_id', 'folder_id'],
    batch_transfer_faves: ['image_ids', 'source_folder_id', 'target_folder_ids', 'mode'],
    add_tag_subscription: ['tag_name'],
    remove_tag_subscription: ['tag_name'],
    save_my_ponies: ['ponies'],
  };
  for (const key of targets[endpoint] ?? []) {
    if (Object.hasOwn(values, key) !== Object.hasOwn(reviewed, key) || !sameParameter(values[key], reviewed[key]))
      throw new Error('服务器操作与已核对的内容不一致，未执行');
  }
  return { endpoint, method, values };
}

function sameParameter(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, i) => sameParameter(value, b[i]));
  if ((typeof a === 'number' && typeof b === 'string') || (typeof b === 'number' && typeof a === 'string'))
    return String(a) === String(b);
  return false;
}
