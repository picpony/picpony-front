/** F5 site administration against `/api/v1`: wire contracts, strict boundaries, no real transport. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plain } from '../helpers/env.mjs';
import { createReactHarness, createTsLoader, findElement, findAllElements } from '../helpers/vmLoader.mjs';
import { opOf } from '../../scripts/lib/rustRoutes.mjs';

function load(file, overrides = {}, globals = {}, cache = new Map()) {
  return createTsLoader({ jsx: false, overrides, globals, cache })(file);
}
const model = load('lib/adminSiteTools/model.ts');
const providerIdA = '11111111-1111-4111-8111-111111111111';
const providerIdGemini = '22222222-2222-4222-8222-222222222222';
const provider = {
  name: '彩彩供应商',
  provider_type: 'openai_compatible',
  base_url: 'https://models.example.test/v1',
  api_key: '',
  enabled: true,
  clear_key: false,
};
const providerChoices = [
  {
    id: providerIdA,
    name: 'OpenAI 中转',
    provider_type: 'openai_compatible',
    enabled: true,
    has_key: true,
    key_available: true,
  },
  {
    id: providerIdGemini,
    name: 'Gemini 官方',
    provider_type: 'gemini',
    enabled: true,
    has_key: true,
    key_available: true,
  },
];
const modelForm = {
  provider_id: providerIdA,
  name: '主力对话',
  model: 'pony',
  timeout_seconds: '15',
  max_tokens_k: '8',
  thinking: 'off',
  enabled: true,
};

/**
 * The adapters with `./http`'s `api` and `@/lib/adminMutations` replaced: every call is recorded as
 * `{ method, path, options, write }` and answered by `reply(call, n)` (a value, or a throw).
 * `fetch` is only the Derpibooru reads and the line probes, which bypass the backend.
 */
function fixture(
  reply = () => ({}),
  { fetchPayload = { total: 1 }, fetchStatus = 200, imageOk = true, globals = {} } = {},
) {
  const calls = [];
  const fetches = [];
  const images = [];
  let currentToken = 'fixture-token';
  const cache = new Map();
  const errors = load('lib/api/errors.ts', {}, {}, cache);
  const send = async (method, path, options = {}, write = false) => {
    const call = { method, path, options, write };
    calls.push(call);
    return reply(call, calls.length);
  };
  const http = {
    api: (method, path, options) => send(method, path, options),
    waitForShared: (read) => read(),
    seg: (value) => encodeURIComponent(String(value)),
    deadlineSignal: (caller) => ({
      signal: caller ?? new AbortController().signal,
      timedOut: () => false,
      dispose() {},
    }),
    readObject: async (res) => {
      const data = await res.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new errors.ApiError('invalid');
      return data;
    },
  };
  const mutations = {
    requestUuid: () => '00000000-0000-4000-8000-000000000000',
    adminWrite: async (method, path, options) =>
      (await send(method, path, { idempotencyKey: 'fixture-key', ...options }, true)) ?? {},
  };
  const api = load(
    'lib/api/adminSiteTools.ts',
    {
      './http': http,
      '@/lib/adminMutations': mutations,
      './messages': { readAnnouncementHistory() {} },
      '@/lib/hooks': { readToken: () => currentToken },
      '@/lib/constants': {
        LS_KEYS: { galleryHold: 'picpony_gallery_hold_v1', galleryPool: 'picpony_gallery_pool_v1' },
        DERPIBOORU_API_BASE: 'https://fixture.test/api/v1/json',
        IMAGE_PROBE_URL: 'https://images.fixture.test/probe.png',
        SITE_ORIGIN: 'https://site.fixture.test',
      },
      '@/lib/route': {
        ensureRoutePolicy: async () => {},
        refreshRoutePolicy: async () => {},
        buildApiLineUrl: (url) => url,
        resolveApiLine: () => 'direct',
        apiPolicy: () => 'auto',
        /* The real `probeImage` decodes a bitmap so direct `derpicdn.net` reachability is verified rather than an opaque fetch. */
        probeImage: async (url) => {
          images.push(String(url));
          if (!imageOk) throw new Error('probe failed');
        },
      },
    },
    {
      ...globals,
      fetch: async (url, options = {}) => {
        fetches.push({ url: String(url), options });
        return Response.json(typeof fetchPayload === 'function' ? fetchPayload(fetches.length) : fetchPayload, {
          status: fetchStatus,
        });
      },
    },
    cache,
  );
  return {
    api,
    calls,
    fetches,
    images,
    errors,
    setToken: (token) => {
      currentToken = token;
    },
  };
}
const refusal = (f, status, serverMessage = '权限不足') => new f.errors.ApiError('http', { status, serverMessage });

test('numeric settings, providers and models enforce strict bounds and two-layer separation', () => {
  for (const bad of ['', ' ', '2.5', '1e3', '-1', '9007199254740992'])
    assert.equal(model.integer(bad, 0, 100000), null);
  assert.equal(
    model.fieldsPayload(model.quotaFields, {
      enabled: false,
      daily_points: '0',
      points_per_coin: '1',
    }).daily_points,
    0,
  );
  // Layer 1: Provider holds vendor connection + credentials only (no model/thinking/system_prompt).
  const pDraft = model.providerPayload(provider);
  assert.equal('model' in pDraft, false);
  assert.equal('system_prompt' in pDraft, false);
  assert.equal('thinking' in pDraft, false);
  assert.equal(pDraft.provider_type, 'openai_compatible');
  assert.equal(
    model.providerPayload({
      ...provider,
      provider_type: 'gemini',
      base_url: 'HTTPS://generativelanguage.googleapis.com/v1beta',
    }).provider_type,
    'gemini',
  );
  assert.throws(() => model.providerPayload({ ...provider, base_url: `https://example.test/${'a'.repeat(2040)}` }));
  assert.throws(() => model.providerPayload({ ...provider, base_url: 'http://models.example.test/v1' }));
  assert.equal(model.providerFieldsFor({ lockType: true }).find((f) => f.key === 'provider_type').disabled, true);
  assert.equal(
    model.providerFieldsFor({ showClearKey: false }).some((f) => f.key === 'clear_key'),
    false,
  );

  // The model editor only manages this provider’s model parameters, never the chat route.
  assert.equal('system_prompt' in model.modelPayload(modelForm, providerChoices), false);
  assert.equal(model.modelPayload({ ...modelForm, timeout_seconds: '180' }, providerChoices).timeout_ms, 180_000);
  assert.equal(model.modelPayload({ ...modelForm, max_tokens_k: '512' }, providerChoices).max_tokens, 524_288);
  assert.throws(() => model.modelPayload({ ...modelForm, enabled: false, model: '' }, providerChoices));
  assert.equal(model.modelPayload({ ...modelForm, thinking: 'max' }, providerChoices).thinking, 'max');
  const legacy = { ...modelForm, is_primary: true, chat_enabled: false, fallback_rank: 'bad' };
  assert.deepEqual(
    plain(model.modelPayload(legacy, providerChoices)),
    plain(model.modelPayload(modelForm, providerChoices)),
  );

  const geminiModelDraft = model.modelPayload(
    {
      ...modelForm,
      provider_id: providerIdGemini,
      model: 'gemini-2.5-pro',
      thinking: 'xhigh',
    },
    providerChoices,
  );
  assert.equal(geminiModelDraft.provider_id, providerIdGemini);
  assert.equal(geminiModelDraft.thinking, 'xhigh');
  assert.equal(model.normalizeThinking('gemini', 'minimum'), 'minimal');
  assert.equal(
    model.modelPayload(
      {
        ...modelForm,
        provider_id: providerIdGemini,
        model: 'gemini-3-flash',
        thinking: 'minimum',
      },
      providerChoices,
    ).thinking,
    'minimal',
  );
  assert.equal(model.validateModelName('gemini', 'bad/model') !== null, true);
  assert.equal(model.validateModelName('openai_compatible', 'a'.repeat(161)) !== null, true);
  assert.equal(model.coerceThinkingForProvider('gemini', 'off'), 'minimal');
  assert.equal(model.coerceThinkingForProvider('gemini', 'max'), 'xhigh');
  assert.throws(() =>
    model.modelPayload(
      { ...modelForm, provider_id: providerIdGemini, model: 'bad/model', thinking: 'minimal' },
      providerChoices,
    ),
  );
  assert.throws(() =>
    model.modelPayload({ ...modelForm, provider_id: providerIdGemini, thinking: 'off' }, providerChoices),
  );
  assert.throws(() =>
    model.modelPayload({ ...modelForm, provider_id: providerIdGemini, thinking: 'max' }, providerChoices),
  );
  for (const [key, val] of [
    ['timeout_seconds', '0'],
    ['timeout_seconds', '181'],
    ['timeout_seconds', '1.0001'],
    ['timeout_seconds', '1e2'],
    ['max_tokens_k', '0.0615234375'],
    ['max_tokens_k', '1.1'],
    ['max_tokens_k', '0'],
    ['max_tokens_k', '513'],
  ])
    assert.throws(() => model.modelPayload({ ...modelForm, [key]: val }, providerChoices));
  const roundtrip = model.modelValues(
    {
      provider_id: providerIdGemini,
      name: 'Gemini',
      model: 'gemini-2.5-flash',
      timeout_ms: 180_000,
      max_tokens: 524_288,
      thinking: 'minimal',
      enabled: true,
      chat_enabled: true,
      is_primary: false,
      fallback_rank: 1,
    },
    providerIdGemini,
    'gemini',
  );
  assert.equal(roundtrip.timeout_seconds, '180');
  assert.equal(roundtrip.max_tokens_k, '512');
  for (const key of ['chat_enabled', 'is_primary', 'fallback_rank']) assert.equal(key in roundtrip, false);
  assert.equal(roundtrip.thinking, 'minimal');
});

test('editing a bound model preserves exact milliseconds and tokens even for fractional seconds or K', () => {
  for (const [timeout_ms, max_tokens] of [
    [173456, 83],
    [1001, 64],
    [65432, 8193],
  ]) {
    const draft = { ...model.modelPayload(modelForm, providerChoices), timeout_ms, max_tokens };
    const values = model.modelValues(draft);
    const renamed = model.modelPayload({ ...values, name: '搜索模型' }, providerChoices);
    assert.deepEqual(plain(renamed), { ...draft, name: '搜索模型' });
  }
});

test('assistant harness config validates global system_prompt, rounds, turn/token thresholds, nullable compaction model, and wire contract', async () => {
  const modelA = '33333333-3333-4333-8333-333333333333';
  const modelDisabled = '44444444-4444-4444-8444-444444444444';
  const deletedId = '55555555-5555-4555-8555-555555555555';
  const choices = [
    {
      id: modelA,
      name: '压缩专用',
      model: 'deepseek-chat',
      provider_name: 'DeepSeek',
      status: 'ready',
      ready: true,
    },
    {
      id: modelDisabled,
      name: '已停用模型',
      model: 'gpt-4o-mini',
      provider_name: 'OpenAI',
      status: 'model_disabled',
      ready: false,
    },
  ];

  assert.deepEqual(
    plain(
      model.harnessPayload(
        {
          system_prompt: '温柔地回答',
          model_rounds_per_run: '8',
          image_retain_turns: '0',
          context_max_turns: '12',
          context_max_tokens: '',
          compaction_model_id: '',
        },
        choices,
      ),
    ),
    {
      system_prompt: '温柔地回答',
      model_rounds_per_run: 8,
      image_retain_turns: 0,
      context_max_turns: 12,
      context_max_tokens: null,
      compaction_model_id: null,
    },
  );
  assert.deepEqual(
    plain(
      model.harnessPayload(
        {
          system_prompt: '',
          model_rounds_per_run: '20',
          image_retain_turns: '50',
          context_max_turns: '',
          context_max_tokens: '32000',
          compaction_model_id: modelA,
        },
        choices,
      ),
    ),
    {
      system_prompt: '',
      model_rounds_per_run: 20,
      image_retain_turns: 50,
      context_max_turns: null,
      context_max_tokens: 32000,
      compaction_model_id: modelA,
    },
  );
  // Rejects when both turns and tokens are blank.
  assert.throws(() =>
    model.harnessPayload(
      {
        system_prompt: '',
        model_rounds_per_run: '8',
        image_retain_turns: '3',
        context_max_turns: '',
        context_max_tokens: '',
        compaction_model_id: '',
      },
      choices,
    ),
  );
  // Rejects out-of-range numeric bounds, oversized global system_prompt, unready or deleted compaction model.
  for (const patch of [
    { system_prompt: 'x'.repeat(12001) },
    { model_rounds_per_run: '0' },
    { model_rounds_per_run: '21' },
    { image_retain_turns: '' },
    { image_retain_turns: '-1' },
    { image_retain_turns: '51' },
    { context_max_turns: '1' },
    { context_max_turns: '201' },
    { context_max_tokens: '1999' },
    { context_max_tokens: '500001' },
    { compaction_model_id: deletedId },
    { compaction_model_id: modelDisabled },
  ]) {
    assert.throws(() =>
      model.harnessPayload(
        {
          system_prompt: '',
          model_rounds_per_run: '8',
          image_retain_turns: '3',
          context_max_turns: '12',
          context_max_tokens: '32000',
          compaction_model_id: '',
          ...patch,
        },
        choices,
      ),
    );
  }
  const fieldsWithDeleted = model.harnessFieldsFor(choices, deletedId);
  const retainField = fieldsWithDeleted.find((f) => f.key === 'image_retain_turns');
  assert.equal(retainField.min, 0);
  assert.equal(retainField.max, 50);
  const compactionOptions = fieldsWithDeleted.find((f) => f.key === 'compaction_model_id').options;
  assert.equal(compactionOptions[0].value, '');
  assert.ok(compactionOptions.some((o) => o.value === deletedId));
  assert.equal(model.compactionStatusSummary('provider_disabled').tone, 'warning');
  assert.equal(model.compactionStatusSummary('model_disabled').tone, 'warning');
  assert.equal(model.compactionStatusSummary('ready', '压缩专用', 'deepseek-chat', 'DeepSeek').tone, 'neutral');

  const wire = {
    revision: 4,
    system_prompt: '全局人设',
    model_rounds_per_run: 8,
    image_retain_turns: 5,
    max_cumulative_rounds: 24,
    context_max_turns: 16,
    context_max_tokens: 32000,
    compaction_model_id: modelA,
    compaction_model_name: '压缩专用',
    compaction_provider_name: 'DeepSeek',
    compaction_model: 'deepseek-chat',
    compaction_ready: true,
    compaction_status: 'ready',
    updated_at: '2026-12-05T07:00:00Z',
  };
  const f = fixture(() => wire);
  const read = await f.api.readAssistantHarnessConfig('fixture-token');
  assert.equal(f.calls[0].method, 'GET');
  assert.equal(f.calls[0].path, '/admin/assistant/harness-config');
  assert.equal(read.revision, 4);
  assert.equal(read.systemPrompt, '全局人设');
  assert.equal(read.imageRetainTurns, 5);
  assert.equal(read.maxCumulativeRounds, 24);
  assert.equal(read.contextMaxTokens, 32000);
  assert.equal(read.compactionModelId, modelA);
  assert.equal(read.compactionProviderName, 'DeepSeek');
  assert.equal(read.compactionStatus, 'ready');
  assert.deepEqual(plain(read.values), {
    system_prompt: '全局人设',
    model_rounds_per_run: '8',
    image_retain_turns: '5',
    context_max_turns: '16',
    context_max_tokens: '32000',
    compaction_model_id: modelA,
  });

  const saved = await f.api.saveAssistantHarnessConfig(
    'fixture-token',
    4,
    {
      system_prompt: '新版人设',
      model_rounds_per_run: '10',
      image_retain_turns: '0',
      context_max_turns: '16',
      context_max_tokens: '',
      compaction_model_id: '',
    },
    choices,
  );
  assert.equal(f.calls[1].write, true);
  assert.equal(f.calls[1].method, 'PUT');
  assert.equal(f.calls[1].path, '/admin/assistant/harness-config');
  assert.deepEqual(plain(f.calls[1].options.json), {
    expected_revision: 4,
    system_prompt: '新版人设',
    model_rounds_per_run: 10,
    image_retain_turns: 0,
    context_max_turns: 16,
    context_max_tokens: null,
    compaction_model_id: null,
  });
  assert.equal(saved.revision, 4);
});

const chatModels = [
  { id: 'later', is_primary: false, chat_enabled: true, fallback_rank: 3 },
  { id: 'first', is_primary: false, chat_enabled: true, fallback_rank: 1 },
  { id: 'vision', is_primary: false, chat_enabled: false, fallback_rank: 0 },
  { id: 'main', is_primary: true, chat_enabled: true, fallback_rank: 0 },
].map((row) => ({
  ...row,
  ready: true,
  status: 'ready',
  provider_id: providerIdA,
  name: row.id,
  model: row.id,
  provider_name: 'OpenAI 中转',
}));

test('chat routing restores rank order, excludes non-chat models and never silently drops disabled bindings', () => {
  const route = model.chatRoutingFor(chatModels);
  assert.deepEqual(plain(route), { primary_model_id: 'main', fallback_model_ids: ['first', 'later'] });
  const moved = model.moveFallback(route, 1, -1);
  assert.deepEqual(plain(moved.fallback_model_ids), ['later', 'first']);
  assert.deepEqual(plain(model.moveFallback(moved, 0, 1)), plain(route));
  assert.equal(model.moveFallback(route, 0, -1), route);
  assert.equal(model.moveFallback(route, 1, 1), route);
  assert.deepEqual(plain(model.selectChatPrimary(route, 'first', chatModels)), {
    primary_model_id: 'first',
    fallback_model_ids: ['main', 'later'],
  });
  assert.deepEqual(plain(model.selectChatPrimary(route, null, chatModels)), {
    primary_model_id: null,
    fallback_model_ids: [],
  });
  const unready = chatModels.map((m) => (m.id === 'later' ? { ...m, ready: false, status: 'provider_disabled' } : m));
  assert.deepEqual(plain(model.chatRoutingFor(unready)), plain(route));
  assert.match(model.chatRoutingProblem(route, unready), /未就绪/);
  assert.equal(model.chatRoutingProblem(route, chatModels), null);
});

test('promoting a fallback swaps the same slot and switching back restores the original queue', () => {
  const route = model.chatRoutingFor(chatModels);
  const promoted = model.selectChatPrimary(route, 'later', chatModels);
  assert.deepEqual(plain(promoted), { primary_model_id: 'later', fallback_model_ids: ['first', 'main'] });
  assert.deepEqual(plain(model.selectChatPrimary(promoted, 'main', chatModels)), plain(route));
  assert.deepEqual(plain(model.selectChatPrimary(route, 'vision', chatModels)), {
    primary_model_id: 'vision',
    fallback_model_ids: ['first', 'later'],
  });
  assert.deepEqual(plain(route.fallback_model_ids), ['first', 'later']);
});

test('promoting a fallback can repair a route without reintroducing a disabled or missing primary', () => {
  const route = model.chatRoutingFor(chatModels);
  for (const models of [
    chatModels.map((m) => (m.id === 'main' ? { ...m, ready: false, status: 'key_missing' } : m)),
    chatModels.filter((m) => m.id !== 'main'),
  ]) {
    const repaired = model.selectChatPrimary(route, 'first', models);
    assert.deepEqual(plain(repaired), { primary_model_id: 'first', fallback_model_ids: ['later'] });
    assert.equal(model.chatRoutingProblem(repaired, models), null);
  }
});

test('model options distinguish duplicate names before long model IDs and retain unready status', () => {
  const choice = { ...chatModels[0], name: '同名配置', model: 'long-name-'.repeat(15) };
  assert.equal(model.modelOptionLabel(choice), `OpenAI 中转 · 同名配置 · ${choice.model}`);
  assert.equal(model.modelOption(choice).shortLabel, '同名配置');
  const disabled = { ...choice, provider_name: '其他供应商', ready: false, status: 'provider_disabled' };
  assert.equal(model.modelOptionLabel(disabled), `其他供应商 · 同名配置 · ${choice.model}（供应商已停用）`);
  assert.equal(model.modelOption(disabled).shortLabel, undefined);
});

test('duplicate catalog entries have stable labels even with identical parameters and a shared ID suffix', () => {
  const base = { ...chatModels[0], name: '同名配置', model: 'vision' };
  const a = { ...base, id: '11111111-1111-4111-8111-0000aaaaaaaa' };
  const b = { ...base, id: '22222222-2222-4222-8222-0000aaaaaaaa' };
  const other = { ...base, id: 'other', provider_name: '其他供应商' };
  const choices = [a, b, other];
  const labels = model.duplicateModelNames(choices);
  assert.notEqual(labels.get(a.id), labels.get(b.id));
  assert.equal(labels.has(other.id), false);
  assert.deepEqual(model.duplicateModelNames([...choices].reverse()), labels);
  const options = model.harnessFieldsFor(choices).find((f) => f.key === 'compaction_model_id').options;
  for (const m of [a, b]) {
    const option = options.find((o) => o.value === m.id);
    assert.equal(option.shortLabel, labels.get(m.id));
    assert.equal(option.label, `OpenAI 中转 · ${option.shortLabel} · vision`);
  }
  assert.equal(options.find((o) => o.value === other.id).label, '其他供应商 · 同名配置 · vision');
});

const emptyHarness = {
  revision: 5,
  system_prompt: '',
  model_rounds_per_run: 8,
  max_cumulative_rounds: 24,
  context_max_turns: 16,
  context_max_tokens: 32000,
  compaction_model_id: null,
  compaction_model_name: null,
  compaction_provider_name: null,
  compaction_model: null,
  compaction_ready: false,
  compaction_status: 'not_configured',
  auto_tag_model_id: null,
  auto_tag_model_name: null,
  auto_tag_model: null,
  auto_tag_provider_name: null,
  auto_tag_ready: false,
  auto_tag_status: 'not_configured',
  semantic_search_model_id: null,
  semantic_search_model_name: null,
  semantic_search_model: null,
  semantic_search_provider_name: null,
  semantic_search_ready: false,
  semantic_search_status: 'not_configured',
  updated_at: null,
};

test('chat routing saves the full order or a paused route with the shared revision and receives a unified snapshot', async () => {
  const snapshot = { revision: 5, providers: providerChoices, models: chatModels, harness: emptyHarness };
  const f = fixture(() => snapshot);
  const route = model.moveFallback(model.chatRoutingFor(chatModels), 0, 1);
  const saved = await f.api.saveAssistantChatRoutingConfig('fixture-token', 4, route, chatModels);
  assert.equal(saved.revision, 5);
  assert.equal(saved.providers.length, 2);
  assert.equal(saved.models.length, 4);
  assert.equal(saved.harness.autoTagStatus, 'not_configured');
  assert.equal(f.calls[0].method, 'PUT');
  assert.equal(f.calls[0].path, '/admin/assistant/chat-routing-config');
  assert.equal(f.calls[0].options.idempotencyKey, 'fixture-key');
  assert.deepEqual(plain(f.calls[0].options.json), {
    revision: 4,
    primary_model_id: 'main',
    fallback_model_ids: ['later', 'first'],
  });
  await f.api.saveAssistantChatRoutingConfig('fixture-token', 5, model.selectChatPrimary(route, null), []);
  assert.deepEqual(plain(f.calls[1].options.json), { revision: 5, primary_model_id: null, fallback_model_ids: [] });
  for (const invalid of [
    { ...route, primary_model_id: null },
    { ...route, primary_model_id: 'deleted' },
    { ...route, fallback_model_ids: ['main'] },
    { ...route, fallback_model_ids: ['first', 'first'] },
    { ...route, fallback_model_ids: ['deleted'] },
  ]) {
    await assert.rejects(f.api.saveAssistantChatRoutingConfig('fixture-token', 5, invalid, chatModels));
  }
  assert.equal(f.calls.length, 2, 'invalid routes must not reach the API');
});

for (const [feature, wire, method, endpoint] of [
  ['autoTag', 'auto_tag', 'saveAssistantAutoTagConfig', '/admin/assistant/auto-tag-config'],
  ['semanticSearch', 'semantic_search', 'saveAssistantSemanticSearchConfig', '/admin/assistant/semantic-search-config'],
]) {
  test(`${feature} accepts a ready non-chat model or explicit null with the shared revision, independently of the harness editor`, async () => {
    const field = `${wire}_model_id`;
    const bound = {
      ...emptyHarness,
      revision: 6,
      [field]: 'vision',
      [`${wire}_model_name`]: '图片识别',
      [`${wire}_provider_name`]: 'OpenAI 中转',
      [`${wire}_model`]: 'vision-v1',
      [`${wire}_ready`]: true,
      [`${wire}_status`]: 'ready',
    };
    const f = fixture((call) => {
      if (call.method === 'GET')
        return { revision: 5, providers: providerChoices, models: chatModels, harness: emptyHarness };
      return call.options.json[field] ? bound : { ...emptyHarness, revision: 7 };
    });
    const config = await f.api.readAssistantConfig('fixture-token');
    assert.equal(config.harness[`${feature}ModelId`], null);
    assert.equal(config.harness[`${feature}Prompt`], '', 'legacy snapshots still support model-only writes');
    assert.equal(config.models.find((m) => m.id === 'vision').chat_enabled, false);
    const saved = await f.api[method]('fixture-token', 5, 'vision', config.models);
    assert.equal(saved.revision, 6);
    assert.equal(saved[`${feature}ModelId`], 'vision');
    assert.equal(saved[`${feature}ModelName`], '图片识别');
    assert.equal(saved[`${feature}ProviderName`], 'OpenAI 中转');
    assert.equal(saved[`${feature}Model`], 'vision-v1');
    assert.equal(saved[`${feature}Ready`], true);
    assert.equal(saved[`${feature}Status`], 'ready');
    assert.equal(field in saved.values, false);
    assert.equal(f.calls[1].method, 'PUT');
    assert.equal(f.calls[1].path, endpoint);
    assert.equal(opOf('PUT', '/api/v1' + endpoint), 'PUT ' + endpoint);
    assert.equal(f.calls[1].options.idempotencyKey, 'fixture-key');
    assert.deepEqual(plain(f.calls[1].options.json), { revision: 5, [field]: 'vision' });
    const cleared = await f.api[method]('fixture-token', 6, null, []);
    assert.deepEqual(plain(f.calls[2].options.json), { revision: 6, [field]: null });
    assert.equal(cleared.revision, 7);
    assert.equal(cleared[`${feature}Ready`], false);
    assert.equal(cleared[`${feature}Status`], 'not_configured');
    for (const status of ['model_disabled', 'model_deleted', 'provider_disabled', 'key_missing', 'key_unavailable']) {
      const bad = { ...bound, [`${wire}_status`]: status, [`${wire}_ready`]: false };
      const read = fixture(() => bad);
      const unavailable = await read.api.readAssistantHarnessConfig('fixture-token');
      assert.equal(unavailable[`${feature}Status`], status);
      assert.equal(unavailable[`${feature}Ready`], false);
      await assert.rejects(
        f.api[method]('fixture-token', 7, 'vision', [{ id: 'vision', ready: false, status }]),
        /已就绪/,
      );
    }
    for (const invalidId of ['deleted', '', undefined])
      await assert.rejects(f.api[method]('fixture-token', 7, invalidId, config.models), /已就绪/);
    assert.equal(f.calls.length, 3);
  });

  test(`${feature} edits and resets its own prompt without selecting or replacing a model`, async () => {
    const search = feature === 'semanticSearch';
    const modelId = search ? null : 'offline';
    const original = search ? '提取标签：\n{query}' : '识别图片\n只列出可见内容';
    const custom = search ? '搜索词：{query}\n输出标签' : '逐项检查\n\t名称与置信度';
    const key = `${wire}_prompt`;
    const harness = {
      ...emptyHarness,
      [`${wire}_model_id`]: modelId,
      [`${wire}_status`]: modelId ? 'model_disabled' : 'not_configured',
      [`${wire}_default_prompt`]: original,
      [key]: original,
    };
    const f = fixture(({ method, options }) =>
      method === 'GET'
        ? { revision: 5, providers: [], models: [], harness }
        : { ...harness, revision: options.json.revision + 1, [key]: options.json[key] || original },
    );
    let config = await f.api.readAssistantConfig('fixture-token');
    assert.equal(config.harness[`${feature}DefaultPrompt`], original);
    assert.equal(key in config.harness.values, false);
    const panel = assistantView('FeatureBindingSection', f.api, {
      './queries': {
        assistantQuery: {
          write: (_token, update) => {
            config = update(config);
          },
        },
      },
      '@/lib/adminSiteTools/propagation': { publishSemanticBinding: () => assert.fail('unchanged search binding') },
      '@/lib/upload/queries': { autoTagStatus: { invalidate: () => assert.fail('unchanged tagging binding') } },
    });
    const render = () => panel.render({ config, feature });
    const input = () => findElement(render(), (node) => node.props?.label?.endsWith('提示词')).props;
    const change = (value) => input().onChange({ target: { value } });
    const button = (label) => findElement(render(), (node) => node.props?.children === label).props;
    const submit = () => findElement(render(), (node) => node.props?.type === 'submit').props;
    assert.equal(input().value, original);
    assert.match(input().helper, search ? /\{query\}/ : /JSON.*name.*confidence/);
    assert.equal(button('恢复默认').disabled, true);
    change(`  ${original}  `);
    assert.equal(submit().disabled, true);
    change(search ? '{query}{query}' : '禁止\u0001');
    assert.ok(input().error);
    render().props.onSubmit();
    assert.equal(panel.questions.length, 0);
    change(`  ${custom}  `);
    assert.equal(submit().disabled, false);
    render().props.onSubmit();
    assert.equal(f.calls.length, 1, 'only the initial read before confirmation');
    assert.match(panel.questions[0].title, /保存.*提示词/);
    assert.doesNotMatch(panel.questions[0].message, /解绑|关闭/);
    await panel.questions[0].commit();
    assert.deepEqual(plain(f.calls[1].options.json), { revision: 5, [`${wire}_model_id`]: modelId, [key]: custom });
    assert.equal(input().value, custom);
    button('恢复默认').onClick();
    assert.equal(input().value, original);
    button('放弃修改').onClick();
    assert.equal(input().value, custom);
    change(' \n\t');
    render().props.onSubmit();
    assert.equal(f.calls.length, 2);
    assert.match(panel.questions[1].title, /恢复.*默认提示词/);
    await panel.questions[1].commit();
    assert.deepEqual(plain(f.calls[2].options.json), { revision: 6, [`${wire}_model_id`]: modelId, [key]: '' });
    assert.equal(input().value, original);
    change(custom);
    config = { ...config, revision: 8 };
    assert.equal(input().readOnly, true);
    render().props.onSubmit();
    assert.equal(panel.questions.length, 2);
    button('载入最新配置').onClick();
    assert.equal(input().value, original);
  });
}

test('prompt limits count Unicode code points and invalid changes never reach the server', async () => {
  const value = '🐴'.repeat(12_000);
  const f = fixture(() => ({ ...emptyHarness, revision: 6, auto_tag_prompt: value, auto_tag_default_prompt: '图片' }));
  const save = (prompt) => f.api.saveAssistantAutoTagConfig('fixture-token', 5, null, [], prompt);
  for (const bad of [null, '\u000b图片', '标签\u0080', `${value}x`]) await assert.rejects(save(bad), /提示词/);
  for (const bad of ['缺少占位符', '{query} {query}'])
    await assert.rejects(f.api.saveAssistantSemanticSearchConfig('fixture-token', 5, null, [], bad), /\{query\}/);
  assert.equal(f.calls.length, 0);
  await save(` ${value} `);
  assert.equal(f.calls[0].options.json.auto_tag_prompt, value);
  await assert.rejects(save('另一份提示词'), /未能确认操作结果/);
});

test('malformed successful binding writes hold the outcome instead of inviting an automatic retry', async () => {
  const f = fixture(() => ({}));
  await assert.rejects(
    f.api.saveAssistantChatRoutingConfig('fixture-token', 5, model.chatRoutingFor(chatModels), chatModels),
    /未能确认操作结果/,
  );
  await assert.rejects(f.api.saveAssistantAutoTagConfig('fixture-token', 5, null, []), /未能确认操作结果/);
  await assert.rejects(f.api.saveAssistantSemanticSearchConfig('fixture-token', 5, null, []), /未能确认操作结果/);
  assert.equal(f.calls.length, 3);
});

/** Exercise the actual control callbacks without mounting the rest of the admin console. */
function assistantView(name, api, overrides = {}) {
  const hooks = createReactHarness();
  const questions = [];
  const noop = () => {};
  const mount = createTsLoader({
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/lib/adminSiteTools/model': model,
      '@/lib/api/adminSiteTools': api,
      '@/lib/appearance': { MOTION_SPEED_SCALE: { slow: 1 } },
      '@/lib/assistant/queries': { assistantRuntime: { invalidate: noop }, assistantQuota: { invalidate: noop } },
      '@/lib/upload/queries': { autoTagStatus: { invalidate: noop } },
      '@/components/Toast': { showToast: noop },
      '@/components/ConfirmDialog': {
        useConfirm: () => ({ confirmThen: (title, message, commit) => questions.push({ title, message, commit }) }),
      },
      '../useAdminMutation': { useAdminMutation: () => ({ busy: false, pendingKeys: new Set() }) },
      '../catalogTools/useCatalogMutation': {
        useCatalogMutation: () => ({
          busy: false,
          report: noop,
          run: async (request, onSuccess, commit) => {
            const result = await request();
            commit(result);
            onSuccess(result);
          },
        }),
      },
      './common': { protectedPanel: (component) => component },
      ...overrides,
    },
  });
  const file = name.endsWith('Section') && name !== 'ProvidersSection' ? 'AssistantBindings' : 'AssistantTab';
  const component = mount(`components/admin/siteTools/${file}.tsx`, undefined, undefined, name).testComponent;
  return { questions, render: (props) => hooks.render(() => component({ token: 'fixture-token', ...props })) };
}

function listContent(tree) {
  const list = findElement(tree, (node) => node.props?.getKey);
  return list.props.children(
    list.props.items.map((item) => ({ item, key: list.props.getKey(item), leaving: false })),
    () => {},
  );
}

test('each supplier owns its rows and its add-model action preselects that supplier, including an empty Gemini supplier', () => {
  const config = {
    revision: 5,
    providers: providerChoices.map((p) => ({ ...p, model_catalog: [] })),
    models: chatModels,
    harness: {},
  };
  const panel = assistantView('ProvidersSection', { MODEL_LIMIT: 32, PROVIDER_LIMIT: 8 });
  const cards = listContent(panel.render({ config }));
  const rows = findAllElements(cards, (node) => node.type?.name === 'ModelRows');
  assert.deepEqual(
    rows.map((row) => row.props.models.length),
    [4, 0],
  );
  const addButtons = findAllElements(cards, (node) => node.props?.children === '添加模型');
  assert.equal(addButtons.length, 2);
  addButtons[1].props.onClick();
  const editor = findElement(panel.render({ config }), (node) => node.type?.name === 'ModelEditor');
  const form = assistantView('ModelEditor', {}).render(editor.props);
  assert.equal(findElement(form, (node) => node.props?.label === '所属供应商').props.value, providerIdGemini);
  assert.equal(findElement(form, (node) => node.props?.label === '思考等级').props.value, 'minimal');
  for (const name of ['备用顺序', '参与对话路由', '设为主模型'])
    assert.equal(
      findElement(form, (node) => node.props?.label === name),
      undefined,
    );
});

test('model rows, routing and independent feature bindings identify the same duplicate even when a peer is filtered out', () => {
  const a = { ...chatModels[3], id: '11111111-1111-4111-8111-0000aaaaaaaa', name: '视觉', model: 'vision' };
  const b = { ...a, id: '22222222-2222-4222-8222-0000bbbbbbbb', is_primary: false, fallback_rank: 1 };
  const config = {
    revision: 5,
    providers: [{ ...providerChoices[0], model_catalog: [a.model] }],
    models: [a, b],
    harness: {
      autoTagModelId: null,
      autoTagStatus: 'not_configured',
      semanticSearchModelId: null,
      semanticSearchStatus: 'not_configured',
    },
  };
  const providers = assistantView('ProvidersSection', { MODEL_LIMIT: 32, PROVIDER_LIMIT: 8 });
  const cards = listContent(providers.render({ config }));
  const rows = findElement(cards, (node) => node.type?.name === 'ModelRows');
  const list = listContent(assistantView('ModelRows', {}).render(rows.props));
  const action = (tree, label) => findElement(tree, (node) => node.props?.['aria-label'] === label);
  assert.ok(action(list, '编辑模型 #aaaaaaaa 视觉'));
  action(list, '删除模型 #bbbbbbbb 视觉').props.onClick();
  assert.match(providers.questions[0].message, /#bbbbbbbb 视觉/);

  const chat = assistantView('ChatRoutingSection', {});
  const primary = findElement(chat.render({ config }), (node) => node.props?.label === '主模型');
  assert.deepEqual(plain(primary.props.options.map((o) => o.shortLabel)), ['#aaaaaaaa 视觉', '#bbbbbbbb 视觉']);
  primary.props.onChange(b.id);
  const route = chat.render({ config });
  assert.ok(action(listContent(route), '移除 #aaaaaaaa 视觉'));
  route.props.onSubmit();
  assert.match(chat.questions[0].message, /#bbbbbbbb 视觉（OpenAI 中转）作为主模型/);
  assert.match(chat.questions[0].message, /备选 1：#aaaaaaaa 视觉/);

  for (const [feature, label] of [
    ['autoTag', '自动打标模型'],
    ['semanticSearch', '智能搜索模型'],
  ]) {
    const binding = assistantView('FeatureBindingSection', {});
    const filtered = { ...config, models: [{ ...a, ready: false, status: 'model_disabled' }, b] };
    const props = { config: filtered, feature };
    const select = findElement(binding.render(props), (node) => node.props?.label === label);
    assert.equal(select.props.options.length, 2);
    assert.equal(select.props.options[1].label, 'OpenAI 中转 · #bbbbbbbb 视觉 · vision');
    select.props.onChange(b.id);
    binding.render(props).props.onSubmit();
    assert.match(binding.questions[0].message, /#bbbbbbbb 视觉（OpenAI 中转）/);
  }
});

test('chat controls add only unused ready models, ask before committing order, and require a fresh draft after a revision change', async () => {
  const config = { revision: 5, models: [...chatModels, { id: 'bad', ready: false, status: 'model_disabled' }] };
  const f = fixture(() => ({
    revision: 6,
    models: chatModels,
    providers: providerChoices,
    harness: { ...emptyHarness, revision: 6 },
  }));
  let snapshot;
  const panel = assistantView('ChatRoutingSection', f.api, {
    './queries': {
      assistantQuery: {
        write: (_token, answer) => {
          snapshot = answer;
        },
      },
    },
  });
  const render = () => panel.render({ config });
  const add = findElement(render(), (node) => node.props?.label === '添加备选模型');
  assert.deepEqual(plain(add.props.options.map((item) => item.value)), ['vision']);
  add.props.onChange('vision');
  findElement(listContent(render()), (node) => node.props?.['aria-label'] === '上移 vision').props.onClick();
  const primary = () => findElement(render(), (node) => node.props?.label === '主模型');
  primary().props.onChange('vision');
  assert.deepEqual(plain(findElement(render(), (node) => node.props?.getKey).props.items), ['first', 'main', 'later']);
  primary().props.onChange('main');
  render().props.onSubmit();
  assert.equal(f.calls.length, 0);
  assert.equal(panel.questions[0].title, '确认保存对话路由');
  assert.match(panel.questions[0].message, /每轮最多尝试 3 个就绪模型（含主模型）/);
  assert.match(panel.questions[0].message, /按顺序从全部备选中选择可用模型/);
  assert.doesNotMatch(panel.questions[0].message, /尝试 3 个备选模型/);
  await panel.questions[0].commit();
  assert.deepEqual(plain(f.calls[0].options.json), {
    revision: 5,
    primary_model_id: 'main',
    fallback_model_ids: ['first', 'vision', 'later'],
  });
  assert.equal(snapshot.revision, 6);
  findElement(render(), (node) => node.props?.label === '主模型').props.onChange('vision');
  const stale = panel.render({ config: snapshot });
  stale.props.onSubmit();
  assert.equal(panel.questions.length, 1);
  assert.ok(findElement(stale, (node) => node.props?.children === '载入最新配置'));
});

test('a missing auto-tag binding remains visible and can be cleared without replacing provider/model data', async () => {
  const f = fixture(() => ({ ...emptyHarness, revision: 6 }));
  const config = {
    revision: 5,
    providers: providerChoices,
    models: chatModels,
    harness: { autoTagModelId: 'gone', autoTagStatus: 'model_deleted', autoTagReady: false },
  };
  let saved;
  const invalidations = [];
  const panel = assistantView('FeatureBindingSection', f.api, {
    '@/lib/upload/queries': { autoTagStatus: { invalidate: (key) => invalidations.push(key) } },
    './queries': {
      assistantQuery: {
        write: (_key, fn) => {
          saved = fn(config);
        },
      },
    },
  });
  const render = () => panel.render({ config, feature: 'autoTag' });
  const select = findElement(render(), (node) => node.props?.label === '自动打标模型');
  assert.equal(select.props.options.find((o) => o.value === 'gone').disabled, true);
  select.props.onChange('');
  render().props.onSubmit();
  assert.equal(f.calls.length, 0);
  assert.equal(panel.questions[0].title, '确认关闭自动打标');
  await panel.questions[0].commit();
  assert.equal(saved.revision, 6);
  assert.equal(saved.harness.autoTagModelId, null);
  assert.equal(saved.providers, config.providers);
  assert.equal(saved.models, config.models);
  assert.deepEqual(plain(invalidations), [{ token: 'fixture-token' }]);
});

test('search shares the feature picker, leaves a removed binding visible, and updates timing only after confirmation', async () => {
  const f = fixture(() => ({ ...emptyHarness, revision: 6 }));
  const config = {
    revision: 5,
    providers: providerChoices,
    models: [],
    harness: { semanticSearchModelId: 'gone', semanticSearchStatus: 'model_deleted', semanticSearchReady: false },
  };
  let saved;
  const published = [];
  const panel = assistantView('FeatureBindingSection', f.api, {
    '@/lib/adminSiteTools/propagation': { publishSemanticBinding: (...args) => published.push(args) },
    './queries': {
      assistantQuery: {
        write: (_key, fn) => {
          saved = fn(config);
        },
      },
    },
  });
  const render = (snapshot = config) => panel.render({ config: snapshot, feature: 'semanticSearch' });
  const select = findElement(render(), (node) => node.props?.label === '智能搜索模型');
  const save = () => findElement(render(), (node) => node.props?.children === '保存智能搜索模型');
  assert.equal(select.props.options.find((o) => o.value === '').label, '解绑模型');
  assert.equal(select.props.options.find((o) => o.value === 'gone').disabled, true);
  assert.equal(select.props.disabled, false, 'a stale model can be unbound even with no ready choices');
  assert.equal(save().props.disabled, true);
  select.props.onChange('');
  assert.equal(save().props.disabled, false, 'the only available operation is to save the cleared binding');
  render({ ...config, revision: 7 }).props.onSubmit();
  assert.equal(panel.questions.length, 0, 'a stale draft cannot be submitted');
  render().props.onSubmit();
  assert.equal(f.calls.length, 0);
  assert.equal(published.length, 0);
  assert.equal(panel.questions[0].title, '确认解绑模型');
  assert.match(panel.questions[0].message, /解绑智能搜索模型.*搜索解析方式不变.*本机解析/);
  await panel.questions[0].commit();
  assert.deepEqual(plain(f.calls[0].options.json), { revision: 5, semantic_search_model_id: null });
  assert.equal(saved.revision, 6);
  assert.equal(saved.harness.semanticSearchModelId, null);
  assert.equal(saved.providers, config.providers);
  assert.equal(saved.models, config.models);
  assert.deepEqual(published, [[saved.harness, config.models]]);
});

test('assistant R2 storage config validates HTTPS URLs, safe prefixes, secret guards, and CRUD/probe wire contracts', async () => {
  const validStorage = {
    enabled: true,
    endpoint: 'https://r2-api.example.test',
    bucket: 'assistant-media-test',
    public_base_url: 'https://cdn.example.test/r2',
    key_prefix: 'assistant/chat-v1',
    access_key_id: 'fake-access-key-id',
    secret_access_key: '',
    clear_secret: false,
  };

  // Defaults never expose secrets and clear_secret toggles visibility cleanly.
  assert.equal(
    model.storageValues({
      ...model.storagePayload(validStorage),
      secret_access_key: 'fake-leaked-secret',
    }).secret_access_key,
    '',
  );
  assert.equal(model.storageValues(null).key_prefix, 'assistant');
  assert.equal(
    model.storageFieldsFor({ showClearSecret: false }).some((f) => f.key === 'clear_secret'),
    false,
  );
  assert.equal(
    model.storageFieldsFor({ showClearSecret: true }).some((f) => f.key === 'clear_secret'),
    true,
  );

  // Disabled storage permits blank fields; enabled storage requires endpoint, bucket, public_base_url, access_key_id.
  assert.deepEqual(
    plain(
      model.storagePayload({
        enabled: false,
        endpoint: '',
        bucket: '',
        public_base_url: '',
        key_prefix: '',
        access_key_id: '',
        secret_access_key: '',
        clear_secret: false,
      }),
    ),
    {
      enabled: false,
      endpoint: '',
      bucket: '',
      public_base_url: '',
      key_prefix: '',
      access_key_id: '',
      secret_access_key: '',
      clear_secret: false,
    },
  );
  assert.deepEqual(plain(model.storagePayload(validStorage)), validStorage);

  // Rejects non-HTTPS URLs, query/hash/credentials, unsafe prefixes/buckets, missing required fields when enabled, and conflicting secret flags.
  for (const patch of [
    { endpoint: '' },
    { endpoint: 'http://r2-api.example.test' },
    { endpoint: 'https://r2-api.example.test?foo=1' },
    { endpoint: 'https://user:pass@r2-api.example.test' },
    { public_base_url: '' },
    { public_base_url: 'http://cdn.example.test' },
    { public_base_url: 'https://cdn.example.test?token=1' },
    { bucket: '' },
    { bucket: 'bad/bucket' },
    { bucket: 'bad..bucket' },
    { bucket: 'UpperBucket' },
    { bucket: '-leading-dash' },
    { bucket: 'trailing-dot.' },
    { key_prefix: '../escape' },
    { key_prefix: '/leading' },
    { key_prefix: 'trailing/' },
    { key_prefix: 'a//b' },
    { key_prefix: 'has space' },
    { access_key_id: '' },
    { access_key_id: 'bad key' },
    { access_key_id: 'bad+key' },
    { secret_access_key: 'bad secret' },
    { enabled: false, secret_access_key: 'fake-secret', clear_secret: true },
    { enabled: true, clear_secret: true },
  ]) {
    assert.throws(() => model.storagePayload({ ...validStorage, ...patch }), `should reject ${JSON.stringify(patch)}`);
  }

  assert.equal(model.storageStatusSummary('ready', { hasSecret: true, secretHint: 'abcd...wxyz' }).tone, 'neutral');
  assert.equal(model.storageStatusSummary('disabled', { hasSecret: false }).tone, 'neutral');
  assert.equal(model.storageStatusSummary('incomplete', { hasSecret: false }).tone, 'warning');
  assert.equal(model.storageStatusSummary('secret_unavailable', { hasSecret: true }).tone, 'warning');
  assert.equal(model.storageStatusBadge('ready').tone, 'success');
  assert.equal(model.storageStatusBadge('secret_unavailable').tone, 'error');

  // Wire contracts: GET, PUT (with Idempotency-Key), POST probe (with Idempotency-Key).
  const storageWire = {
    revision: 7,
    enabled: true,
    endpoint: 'https://r2-api.example.test',
    bucket: 'assistant-media-test',
    public_base_url: 'https://cdn.example.test',
    key_prefix: 'assistant',
    access_key_id: 'fake-access-key-id',
    has_secret: true,
    secret_available: true,
    secret_hint: 'fake...hint',
    ready: true,
    status: 'ready',
    updated_at: '2026-12-05T12:00:00Z',
  };
  const f = fixture((call) => {
    if (call.path === '/admin/assistant/storage-config/probe') {
      return {
        ok: true,
        latency_ms: 84,
        put_ok: true,
        public_read_ok: true,
        delete_ok: true,
        error: null,
      };
    }
    return storageWire;
  });

  const read = await f.api.readAssistantStorageConfig('fixture-token');
  assert.equal(f.calls[0].method, 'GET');
  assert.equal(f.calls[0].path, '/admin/assistant/storage-config');
  assert.equal(read.revision, 7);
  assert.equal(read.ready, true);
  assert.equal(read.status, 'ready');
  assert.equal(read.hasSecret, true);
  assert.equal(read.secretHint, 'fake...hint');
  assert.equal(read.values.secret_access_key, '');
  assert.equal(read.values.clear_secret, false);

  await f.api.saveAssistantStorageConfig('fixture-token', 7, validStorage);
  assert.equal(f.calls[1].write, true);
  assert.equal(f.calls[1].method, 'PUT');
  assert.equal(f.calls[1].path, '/admin/assistant/storage-config');
  assert.equal('secret_access_key' in f.calls[1].options.json, false, 'empty secret is omitted');
  assert.deepEqual(plain(f.calls[1].options.json), {
    expected_revision: 7,
    enabled: true,
    endpoint: 'https://r2-api.example.test',
    bucket: 'assistant-media-test',
    public_base_url: 'https://cdn.example.test/r2',
    key_prefix: 'assistant/chat-v1',
    access_key_id: 'fake-access-key-id',
    clear_secret: false,
  });

  await f.api.saveAssistantStorageConfig('fixture-token', 8, {
    ...validStorage,
    secret_access_key: 'fake-new-secret-key',
  });
  assert.equal(f.calls[2].options.json.secret_access_key, 'fake-new-secret-key');

  const probe = await f.api.probeAssistantStorage('fixture-token', 9);
  assert.equal(f.calls[3].write, true);
  assert.equal(f.calls[3].method, 'POST');
  assert.equal(f.calls[3].path, '/admin/assistant/storage-config/probe');
  assert.deepEqual(plain(f.calls[3].options.json), { expected_revision: 9 });
  assert.deepEqual(plain(probe), {
    ok: true,
    latency_ms: 84,
    put_ok: true,
    public_read_ok: true,
    delete_ok: true,
    error: null,
  });
  assert.equal(opOf('GET', '/api/v1/admin/assistant/storage-config'), 'GET /admin/assistant/storage-config');
  assert.equal(opOf('PUT', '/api/v1/admin/assistant/storage-config'), 'PUT /admin/assistant/storage-config');
  assert.equal(
    opOf('POST', '/api/v1/admin/assistant/storage-config/probe'),
    'POST /admin/assistant/storage-config/probe',
  );
});
test('URL, origin, IP and date validation fails before submitting any setting', () => {
  for (const s of [
    'javascript:alert(1)',
    'https://user:password@example.test',
    '//example.test',
    'https://example.test/#secret',
  ])
    assert.equal(model.webUrl(s), false);
  assert.equal(model.webUrl('https://example.test:10443/v1'), true);
  for (const s of ['2026-02-30', '2026-13-01', 'nonsense']) assert.throws(() => model.dateValue(s));
  assert.equal(model.dateValue('2024-02-29'), '2024-02-29');
  assert.equal(model.ipAddress('256.1.2.3'), false);
  assert.equal(model.ipAddress('2001:db8::1'), true);
  assert.equal(model.ipAddress('::ffff:192.168.1.1'), true);
  assert.throws(() =>
    model.routePayload({
      policy: 'third_party',
      third_party_urls: '',
    }),
  );
  assert.throws(() =>
    model.routePayload({
      policy: 'third_party',
      third_party_urls: 'http://example.test',
    }),
  );
  assert.throws(() =>
    model.fieldsPayload(model.relayFields, {
      concurrency: '50',
      switchback_enabled: true,
      whitelisted_ips: 'broken',
      allowed_origins: '',
    }),
  );
});
test('the API route editor offers auto, and candidates are deduplicated in order', () => {
  assert.ok(model.apiRouteFields[0].options.some((o) => o.value === 'auto'));
  assert.deepEqual(plain(model.routePayload({ policy: 'auto', third_party_urls: '' })), {
    policy: 'auto',
    third_party_urls: '',
    force_media_acceleration: false,
  });
  assert.equal(
    model.routePayload({
      policy: 'third_party',
      third_party_urls: 'https://two.test\nhttps://one.test https://two.test',
    }).third_party_urls,
    'https://two.test\nhttps://one.test',
  );
});
test('the base route accepts only canonical origins and public route settings', () => {
  assert.equal(
    model.routePayload({ policy: 'third_party', third_party_urls: 'https://gallery.example:40443' }).third_party_urls,
    'https://gallery.example:40443',
  );
  const values = {
    policy: 'third_party',
    third_party_urls: 'https://EXAMPLE.test:443/ https://example.test',
  };
  assert.equal(model.routePayload(values).third_party_urls, 'https://example.test');
  for (const policy of ['auto', 'direct', 'picpony_api', 'third_party']) {
    const body = model.routePayload({ ...values, policy, api_key: 'not-a-field' });
    assert.deepEqual(plain(body), {
      policy,
      third_party_urls: 'https://example.test',
      force_media_acceleration: false,
    });
  }
  for (const third_party_urls of [
    'https://host.test?',
    'https://host.test#',
    'https://host.test/api/v1',
    'https://host.test?key=private',
    'https://user@host.test',
    Array.from({ length: 11 }, (_, i) => `https://node${i}.test`).join('\n'),
  ])
    assert.throws(() => model.routePayload({ ...values, third_party_urls }), model.FormProblem);
});

test('scheduler editor accepts only public origins, unique operations and relay-scoped rules', () => {
  const { checkPlan, editNode } = load('lib/routeDashboard.ts');
  const { initialPlan, newNode } = load('lib/routePlan.ts');
  const plan = initialPlan();
  plan.mode = 'primary';
  const extra = newNode('custom-1', 'custom', '备用', 1, 'https://12.34.example.test:4433');
  plan.nodes.push(extra);
  assert.equal(checkPlan(plan), '');
  assert.equal(checkPlan(editNode(plan, 'relay', { rules: { relay_busy: 8 } })), '');
  for (const url of [
    'https://example.internal',
    'https://127.0.0.1',
    'https://test.lan',
    'https://test.home.arpa',
    'https://a..test',
    'https://a.test?key=no',
    'https://user:pw@a.test',
  ])
    assert.ok(checkPlan(editNode(plan, extra.id, { url })), url);
  for (const patch of [{ id: 'legacy' }, { id: 'relay' }, { ops: ['tags', 'tags'] }, { rules: { relay_busy: 7 } }])
    assert.ok(checkPlan(editNode(plan, extra.id, patch)));
  assert.ok(checkPlan({ ...plan, groups: [{}, { relay_timeout: 9 }, {}] }));
  assert.equal(checkPlan(plan), '', 'validating edits does not mutate the original plan');
});

test('service pauses affect actual returns, not node health or transfer success', () => {
  const { describe, outcomeLabel } = load('lib/routeDashboard.ts');
  const row = (hits, outcome, prev = '', final = true) => ({
    hits,
    outcome,
    prev,
    final,
    total_ms: hits * 10,
    elapsed: 100,
  });
  const result = describe([
    row(4, 'ok'),
    row(3, 'service_pause'),
    row(1, '429'),
    row(2, '502', '', false),
    row(1, 'ok', 'relay'),
    row(1, 'timeout', 'relay'),
  ]);
  assert.equal(outcomeLabel('service_pause'), '服务暂停');
  assert.equal(result.final, '50.0%');
  assert.equal(result.rescuedRate, '50.0%');
  assert.equal(result.health, '62.5%');
  assert.equal(describe([row(3, 'service_pause')]).rescuedRate, '—');
});

test('scheduler reads one requested window and writes only its plan and expected revision', async () => {
  const plan = load('lib/routePlan.ts').initialPlan();
  const f = fixture(({ method }) => ({ revision: method === 'PUT' ? 13 : 11, plan }));
  const signal = new AbortController().signal;
  const data = await f.api.readScheduler('fixture-token', signal, 1440);
  await f.api.saveScheduler('fixture-token', data.revision, data.plan);
  assert.deepEqual(
    f.calls.map((c) => `${c.method} ${c.path}`),
    ['GET /admin/route-scheduler', 'PUT /admin/route-scheduler'],
  );
  assert.deepEqual(plain(f.calls[0].options.query), { minutes: 1440 });
  assert.equal(f.calls[0].options.signal, signal);
  assert.equal(f.calls[1].options.idempotencyKey, 'fixture-key');
  assert.deepEqual(plain(f.calls[1].options.json), { revision: 11, plan: plain(plan) });
});

test('administrator inputs use decimal GB and distinguish no correction from resetting usage', () => {
  const { mediaControlPatch, FormProblem } = model;
  const snapshot = { usedBytes: 123456789, limitBytes: 100e9, version: 42, untilMs: 1800000000000, method: null };
  const form = {
    force_media_acceleration: true,
    media_method: 'worker',
    adjust_traffic: true,
    limit_gb: '80.25',
    used_gb: '0',
  };
  assert.deepEqual(plain(mediaControlPatch(snapshot, form)), {
    method: 'worker',
    version: 42,
    untilMs: snapshot.untilMs,
    limitBytes: 80_250_000_000,
    usage: { from: 123456789, to: 0 },
  });
  assert.deepEqual(
    plain(mediaControlPatch(snapshot, { ...form, used_gb: '', limit_gb: '100', force_media_acceleration: false })),
    { method: null, version: 42, untilMs: snapshot.untilMs },
  );
  for (const amount of ['-1', '1e2', '0.0000000001', '1001', 'Infinity'])
    assert.throws(() => mediaControlPatch(snapshot, { ...form, used_gb: amount }), FormProblem);
  assert.throws(() => mediaControlPatch(snapshot, { ...form, media_method: 'none' }), FormProblem);
  assert.equal(mediaControlPatch(snapshot, { ...form, adjust_traffic: false }).usage, undefined);
});
const remoteModel = load(
  'lib/adminSiteTools/model.ts',
  {},
  {
    process: { env: { NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: 'https://media-relay.invalid' } },
  },
);
const remoteMeter = { usedBytes: 3e9, limitBytes: 20e9, version: 9, untilMs: 1814371200000 };
const dualMeter = {
  usedBytes: 12e9,
  limitBytes: 100e9,
  version: 7,
  untilMs: 1811779200000,
  method: null,
  taiwan: remoteMeter,
};
const remoteForm = {
  force_media_acceleration: true,
  media_method: 'taiwan',
  remote_adjust_traffic: remoteModel.trafficFields('taiwan', remoteMeter).token,
  remote_limit_gb: '20',
  remote_used_gb: '',
};
test('the remote relay has an independent monthly cap, correction baseline and revision', () => {
  const { mediaControlPatch } = remoteModel;
  const unchanged = { method: 'taiwan', version: dualMeter.version, untilMs: dualMeter.untilMs };
  assert.deepEqual(plain(mediaControlPatch(dualMeter, remoteForm)), unchanged);
  assert.deepEqual(plain(mediaControlPatch(dualMeter, { ...remoteForm, remote_used_gb: '3.000000001' })), {
    ...unchanged,
    taiwan: { version: remoteMeter.version, untilMs: remoteMeter.untilMs, usage: { from: 3e9, to: 3e9 + 1 } },
  });
  const both = {
    ...remoteForm,
    adjust_traffic: true,
    limit_gb: '95',
    used_gb: '11',
    remote_limit_gb: '0',
    remote_used_gb: '0',
  };
  assert.deepEqual(plain(mediaControlPatch(dualMeter, both)), {
    ...unchanged,
    limitBytes: 95e9,
    usage: { from: 12e9, to: 11e9 },
    taiwan: { version: remoteMeter.version, untilMs: remoteMeter.untilMs, limitBytes: 0, usage: { from: 3e9, to: 0 } },
  });
  assert.throws(
    () => mediaControlPatch(dualMeter, { ...both, limit_gb: '', remote_used_gb: '1001' }),
    (error) => {
      assert.ok(error instanceof remoteModel.FormProblem);
      assert.deepEqual(Object.keys(error.fields), ['limit_gb', 'remote_used_gb']);
      return true;
    },
  );
});
test('unavailable, cancelled or stale remote edits never block local changes or fabricate a remote write', () => {
  const form = { ...remoteForm, adjust_traffic: true, limit_gb: '80', remote_limit_gb: '-1' };
  const expected = { method: 'taiwan', version: dualMeter.version, untilMs: dualMeter.untilMs, limitBytes: 80e9 };
  for (const meter of [
    null,
    undefined,
    { ...remoteMeter, version: 10 },
    { ...remoteMeter, untilMs: dualMeter.untilMs },
  ])
    assert.deepEqual(plain(remoteModel.mediaControlPatch({ ...dualMeter, taiwan: meter }, form)), expected);
  assert.deepEqual(
    plain(remoteModel.mediaControlPatch(dualMeter, { ...form, remote_adjust_traffic: false })),
    expected,
  );
  const disabled = load(
    'lib/adminSiteTools/model.ts',
    {},
    {
      process: { env: { NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: 'off' } },
    },
  );
  assert.throws(() => disabled.mediaControlPatch(dualMeter, form), disabled.FormProblem);
  assert.deepEqual(plain(disabled.mediaControlPatch(dualMeter, { ...form, media_method: 'relay' })), {
    ...expected,
    method: 'relay',
  });
});
test('site route save sends one local control snapshot and no unedited usage', async () => {
  const media = { untilMs: 1811779200000, version: 7, limitBytes: 90e9, usedBytes: 12e9, method: 'relay' };
  const f = fixture(() => ({
    global_api_route_policy: 'direct',
    global_api_third_party_urls: [],
    global_api_third_party_history: [],
    global_force_media_acceleration: true,
    media_control: media,
    revision: 23,
  }));
  const data = await f.api.readSiteRoutes('fixture-token');
  assert.equal(data.api.media_method, 'relay');
  await f.api.saveApiRoute('fixture-token', { ...data.api, media_method: 'worker' }, data.media);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(plain(f.calls[1].options.json.media_control), {
    method: 'worker',
    version: 7,
    untilMs: media.untilMs,
  });
  assert.equal(f.calls[1].options.json.force_media_acceleration, true);
});
test('the media override is an independent boolean on every API line', () => {
  const media = model.apiRouteFields.find((field) => field.key === 'force_media_acceleration');
  assert.equal(media.kind, 'boolean');
  assert.equal(media.label, '强制使用媒体加速线路');
  for (const policy of ['auto', 'direct', 'picpony_api', 'third_party']) {
    const api = { policy, third_party_urls: 'https://one.test' };
    for (const force_media_acceleration of [true, false]) {
      const values = { ...api, force_media_acceleration };
      assert.deepEqual(plain(model.routePayload(values)), values);
    }
    assert.throws(() => model.routePayload({ ...api, force_media_acceleration: 'false' }), model.FormProblem);
  }
});
test('only accepted model timing crosses the admin boundary; independent search mode survives edits and unbinding', () => {
  const cache = new Map();
  const globals = { window: {} };
  let invalidations = 0;
  const { publishSemanticBinding } = load(
    'lib/adminSiteTools/propagation.ts',
    {
      '@/lib/resources': { semanticQuery: { invalidate: () => invalidations++ } },
    },
    globals,
    cache,
  );
  const status = load('lib/siteStatus.ts', {}, globals, cache);
  const { resolveSemanticConfig } = load('lib/semanticConfig.ts', {}, globals, cache);
  const harness = {
    semanticSearchModelId: 'm',
    semanticSearchReady: true,
    semanticSearchStatus: 'ready',
    privateKey: 'hidden',
  };
  const models = [{ id: 'm', timeout_ms: 180_000, provider_name: 'private' }];
  status.publishSavedSiteStatus({ semantic: { mode: 'off' } });
  publishSemanticBinding(harness, models);
  assert.deepEqual(plain(status.getSavedSiteStatus()), { semantic: { mode: 'off', cloudTimeoutMs: 180_000 } });
  const config = () => resolveSemanticConfig(status.getSavedSiteStatus().semantic);
  assert.equal(config().availability, 'off');
  assert.equal(config().timeoutMs, 40_000);
  status.publishSavedSiteStatus({ semantic: { mode: 'qwen' } });
  assert.equal(config().timeoutMs, 220_000);
  publishSemanticBinding(harness, [{ id: 'm', timeout_ms: 3000 }]);
  assert.equal(config().timeoutMs, 43_000);
  publishSemanticBinding({ ...harness, semanticSearchStatus: 'provider_disabled', semanticSearchReady: false }, models);
  assert.equal(config().timeoutMs, 40_000);
  publishSemanticBinding(
    { semanticSearchModelId: null, semanticSearchReady: false, semanticSearchStatus: 'not_configured' },
    [],
  );
  assert.deepEqual(plain(status.getSavedSiteStatus()), { semantic: { mode: 'qwen', cloudTimeoutMs: 0 } });
  assert.equal(config().availability, 'on');
  assert.equal(invalidations, 4);
});
test('announcement keeps its Markdown as typed and rejects incomplete drafts', () => {
  assert.deepEqual(
    plain(
      model.announcementPayload({
        version: ' v1 ',
        title: ' 更新 ',
        content: '  ## 标题\r\n\r\n- **新增**  ',
      }),
    ),
    { version: 'v1', title: '更新', content: '## 标题\r\n\r\n- **新增**' },
  );
  assert.throws(() => model.announcementPayload({ version: '', title: '更新', content: '内容' }));
});
test('config secrets never become form defaults, clear and replace are mutually exclusive', () => {
  assert.equal(
    model.providerValues({
      ...model.providerPayload(provider),
      api_key: 'server-secret',
    }).api_key,
    '',
  );
  assert.throws(() => model.providerPayload({ ...provider, api_key: 'fixture-secret', clear_key: true }));
  assert.throws(() =>
    model.harnessPayload({
      system_prompt: 'x'.repeat(12001),
      model_rounds_per_run: '8',
      image_retain_turns: '3',
      context_max_turns: '12',
      context_max_tokens: '',
      compaction_model_id: '',
    }),
  );
  assert.throws(() =>
    model.textTranslationPayload({
      enabled: true,
      endpoint: 'https://api.cognitive.microsofttranslator.com',
      region: '',
      target_language: 'zh-Hans',
      timeout_ms: '5000',
      api_key: 'k',
      clear_key: true,
    }),
  );
});
test('atomic rate rule payload excludes labels and validates every rule', () => {
  const rules = [{ action: 'search', label: '搜索', max: '20', window: '60', key_type: 'ip' }];
  assert.deepEqual(plain(model.ratePayload(rules)), {
    rules: { search: { max: 20, window: 60, key_type: 'ip' } },
  });
  assert.throws(
    () =>
      model.ratePayload([
        { ...rules[0], max: '0' },
        { ...rules[0], action: 'other', window: '0', key_type: 'bad' },
      ]),
    (error) => {
      assert.deepEqual(Object.keys(error.fields), ['search:max', 'other:window', 'other:key_type']);
      return true;
    },
  );
});

/* [adapter, args, method, path, body] — every console write is one `adminWrite` (an Idempotency-Key). */
const mutations = [
  [
    'saveSemanticMode',
    [{ semantic_search_mode: 'qwen' }],
    'PUT',
    '/admin/semantic-search',
    { semantic_search_mode: 'qwen' },
  ],
  ['archiveFeedback', [7, false], 'PUT', '/admin/search/feedback/7/archive', { archived: false }],
  ['deleteFeedback', [[7, 8, 7]], 'POST', '/admin/search/feedback/deletions', { ids: [7, 8] }],
  [
    'saveApiRoute',
    [
      {
        policy: 'third_party',
        third_party_urls: 'https://one.test\nhttps://two.test',
        force_media_acceleration: false,
      },
    ],
    'PUT',
    '/admin/api-route-policy',
    {
      policy: 'third_party',
      third_party_urls: ['https://one.test', 'https://two.test'],
      force_media_acceleration: false,
    },
  ],
  [
    'saveApiRoute',
    [{ policy: 'auto', third_party_urls: '', force_media_acceleration: true }],
    'PUT',
    '/admin/api-route-policy',
    { policy: 'auto', third_party_urls: [], force_media_acceleration: true },
  ],
  [
    'saveRelayConfig',
    [
      {
        concurrency: '60',
        switchback_enabled: false,
        whitelisted_ips: '127.0.0.1\n::1',
        allowed_origins: 'https://site.test',
      },
    ],
    'PUT',
    '/admin/relay-config',
    {
      concurrency: 60,
      switchback_enabled: false,
      whitelisted_ips: ['127.0.0.1', '::1'],
      allowed_origins: ['https://site.test'],
    },
  ],
  [
    'saveRateLimits',
    [[{ action: 'search', label: '搜索', max: '30', window: '60', key_type: 'user' }]],
    'PUT',
    '/admin/rate-limit-rules',
    { rules: { search: { max: 30, window: 60, key_type: 'user' } } },
  ],
  ['releaseLock', [9], 'POST', '/admin/temporary-locks/9/release', undefined],
  [
    'saveAiQuota',
    [3, { enabled: false, daily_points: '0', points_per_coin: '7' }],
    'PUT',
    '/admin/assistant/quota-config',
    { expected_revision: 3, enabled: false, daily_points: 0, points_per_coin: 7 },
  ],
];
for (const [method, args, verb, route, body] of mutations)
  test(`wire contract: ${method} → ${verb} ${route}${method === 'saveApiRoute' ? ` (${JSON.stringify(args.at(-1))})` : ''}`, async () => {
    const f = fixture(() => ({ ok: true }));
    await f.api[method]('fixture-token', ...args);
    assert.equal(f.calls.length, 1);
    const [call] = f.calls;
    assert.equal(call.write, true, 'a console write goes through adminWrite (Idempotency-Key)');
    assert.equal(call.method, verb);
    assert.equal(call.path, route);
    assert.equal(call.options.token, 'fixture-token');
    assert.deepEqual(call.options.json === undefined ? undefined : plain(call.options.json), body);
    assert.equal(f.fetches.length, 0, 'nothing bypasses the transport');
  });
test('assistant provider and model writes name the shared revision and return the unified snapshot', async () => {
  const harnessWire = emptyHarness;
  const configuration = { revision: 5, providers: [], models: [], harness: harnessWire };
  const f = fixture(() => ({ saved_id: 'p1', configuration }));
  const draft = model.providerPayload(provider);
  const saved = await f.api.saveAssistantProvider('fixture-token', 4, draft);
  assert.equal(saved.savedId, 'p1');
  assert.equal(saved.config.revision, 5);
  assert.equal(saved.config.harness.contextMaxTokens, 32000);
  assert.equal(f.calls[0].method, 'POST');
  assert.equal(f.calls[0].path, '/admin/assistant/providers');
  assert.equal(f.calls[0].options.json.expected_revision, 4);
  assert.match(f.calls[0].options.json.request_id, /^[0-9a-f-]{36}$/);
  assert.equal('api_key' in f.calls[0].options.json, false, 'an empty key is not sent');
  await f.api.saveAssistantProvider('fixture-token', 5, { ...draft, api_key: 'new-key' }, 'p 1');
  assert.equal(f.calls[1].method, 'PUT');
  assert.equal(f.calls[1].path, '/admin/assistant/providers/p%201');
  assert.equal(f.calls[1].options.json.api_key, 'new-key');
  const removing = fixture(() => configuration);
  await removing.api.removeAssistantProvider('fixture-token', 5, 'p1');
  assert.equal(removing.calls[0].method, 'DELETE');
  assert.equal(removing.calls[0].options.json.expected_revision, 5);

  const modelDraft = model.modelPayload(modelForm, providerChoices);
  const mf = fixture(() => ({ saved_id: 'm1', configuration }));
  const savedModel = await mf.api.saveAssistantModel('fixture-token', 5, modelDraft);
  assert.equal(savedModel.savedId, 'm1');
  assert.equal(mf.calls[0].method, 'POST');
  assert.equal(mf.calls[0].path, '/admin/assistant/models');
  assert.equal(mf.calls[0].options.json.config.provider_id, providerIdA);
  assert.deepEqual(plain(mf.calls[0].options.json.config), plain(modelDraft));
  const existing = { ...modelDraft, chat_enabled: true, is_primary: true, fallback_rank: 1 };
  await mf.api.saveAssistantModel('fixture-token', 5, existing, 'm 1');
  assert.deepEqual(plain(mf.calls[1].options.json.config), plain(modelDraft));
  for (const field of ['chat_enabled', 'is_primary', 'fallback_rank'])
    assert.ok(mf.calls.every((call) => !(field in call.options.json.config)));
  assert.equal(mf.calls[1].method, 'PUT');
  assert.equal(mf.calls[1].path, '/admin/assistant/models/m%201');
  const removingModel = fixture(() => configuration);
  await removingModel.api.removeAssistantModel('fixture-token', 5, 'm1');
  assert.equal(removingModel.calls[0].method, 'DELETE');
  assert.equal(removingModel.calls[0].path, '/admin/assistant/models/m1');
  assert.equal(removingModel.calls[0].options.json.expected_revision, 5);

  const listingModels = fixture(() => ({
    revision: 6,
    models: [
      {
        id: 'm1',
        revision: 1,
        provider_id: providerIdA,
        provider_name: 'OpenAI 中转',
        provider_type: 'openai_compatible',
        provider_enabled: true,
        name: '主力对话',
        model: 'pony',
        timeout_ms: 15_000,
        max_tokens: 8192,
        thinking: 'off',
        enabled: true,
        chat_enabled: true,
        is_primary: true,
        fallback_rank: 0,
        ready: true,
        status: 'ready',
        updated_at: '2026-12-05T07:00:00Z',
      },
    ],
  }));
  const listed = await listingModels.api.readAssistantModels('fixture-token');
  assert.equal(listingModels.calls[0].path, '/admin/assistant/models');
  assert.equal(listed.revision, 6);
  assert.equal(listed.models[0].status, 'ready');
});
test('a refusal keeps its status and the backend sentence; a 501 says the server lacks it', async () => {
  for (const status of [400, 403, 409]) {
    const f = fixture(() => {
      throw refusal(f, status, '配置版本已变化');
    });
    await assert.rejects(
      f.api.saveRelayConfig('fixture-token', {
        concurrency: '60',
        switchback_enabled: false,
        whitelisted_ips: '',
        allowed_origins: '',
      }),
      (error) => {
        assert.equal(error.status, status);
        assert.equal(error.message, '配置版本已变化');
        return true;
      },
    );
    assert.equal(f.calls.length, 1, 'never retried');
  }
  const gone = fixture(() => {
    throw refusal(gone, 404, '用户不存在');
  });
  await assert.rejects(gone.api.releaseLock('fixture-token', 9), (error) => {
    assert.equal(error.notFound, true);
    assert.equal(error.retryable, false);
    return true;
  });
  const missing = fixture(() => {
    throw refusal(missing, 501);
  });
  await assert.rejects(missing.api.releaseLock('fixture-token', 9), (error) => {
    assert.match(error.message, /尚未提供/);
    assert.equal(error.retryable, false);
    return true;
  });
});
test('feedback pagination sends the exact filter and cursor, and forwards cancellation', async () => {
  const f = fixture(() => ({
    feedback: [
      {
        id: 3,
        status: 'new',
        query: 'q',
        result: 'r',
        engine: 'qwen',
        username: null,
        created_at: '2026-10-01T00:00:00Z',
      },
    ],
    next_cursor: 3,
    counts: { all: 21, new: 20, archived: 1 },
  }));
  const controller = new AbortController();
  const page = await f.api.readFeedback(
    'fixture-token',
    { status: 'archived', q: ' 中文 ', before: 9 },
    controller.signal,
  );
  const [call] = f.calls;
  assert.equal(call.method, 'GET');
  assert.equal(call.path, '/admin/search/feedback');
  assert.deepEqual(plain(call.options.query), {
    status: 'archived',
    keyword: '中文',
    before: 9,
    limit: 20,
  });
  assert.equal(call.options.signal, controller.signal);
  assert.equal(page.next, 3);
  assert.equal(page.rows[0].user, '');
  assert.equal(page.counts.all, 21);
  await fixture(() => ({
    feedback: [],
    next_cursor: null,
    counts: { all: 0, new: 0, archived: 0 },
  })).api.readFeedback('fixture-token', { status: 'new', q: '  ' });
});
test('the route panel reads the stored API line, with candidates, history and revision', async () => {
  const f = fixture(() => ({
    global_api_route_policy: 'third_party',
    global_api_third_party_url: 'https://one.test',
    global_api_third_party_urls: ['https://one.test', 'https://two.test'],
    global_force_media_acceleration: true,
    relay_origin_previous_policy: 'auto',
    global_api_third_party_history: [
      { time: '2026-10-18 10:00:00', url: 'https://one.test', reason: 'timeout' },
      { url: 7 },
    ],
    revision: 12,
  }));
  const routes = await f.api.readSiteRoutes('fixture-token');
  assert.deepEqual(
    f.calls.map((c) => `${c.method} ${c.path}`),
    ['GET /admin/api-route-policy'],
  );
  assert.ok(
    f.calls.every((c) => c.write === false && c.options.json === undefined),
    'a GET carries no body',
  );
  assert.deepEqual(plain(routes.api), {
    policy: 'third_party',
    third_party_urls: 'https://one.test\nhttps://two.test',
    force_media_acceleration: true,
  });
  assert.equal(routes.revision, 12);
  assert.equal(routes.currentUrl, 'https://one.test');
  assert.equal(routes.previousPolicy, 'auto');
  assert.deepEqual(plain(routes.history), [
    { time: '2026-10-18 10:00:00', url: 'https://one.test', reason: 'timeout' },
    { time: '', url: '', reason: '' },
  ]);
});
test('route reads default to personal media preferences and saves return the stored override', async () => {
  const current = {
    global_api_route_policy: 'direct',
    global_api_third_party_url: '',
    global_api_third_party_urls: [],
    relay_origin_previous_policy: null,
    global_api_third_party_history: [],
    revision: 2,
  };
  const saved = { ...current, global_force_media_acceleration: true, revision: 3 };
  const f = fixture(({ method }) => (method === 'GET' ? current : saved));
  const { api } = await f.api.readSiteRoutes('fixture-token');
  assert.equal(api.force_media_acceleration, false);
  const result = await f.api.saveApiRoute('fixture-token', { ...api, force_media_acceleration: true });
  assert.deepEqual(plain(result), saved);
  assert.equal(f.calls[1].options.json.policy, 'direct');
  assert.equal(f.calls[1].options.json.force_media_acceleration, true);
});
test('the search panel fetches and updates the parsing mode alone', async () => {
  const f = fixture(() => ({ semantic_search_mode: 'qwen', semantic_search_enabled: true }));
  const mode = await f.api.readSemanticMode('fixture-token');
  assert.deepEqual(
    f.calls.map((c) => `${c.method} ${c.path}`),
    ['GET /admin/semantic-search'],
  );
  assert.deepEqual(plain(mode), { semantic_search_mode: 'qwen' });
  await f.api.saveSemanticMode('fixture-token', {
    ...mode,
    semantic_search_mode: 'legacy',
    semantic_search_model_id: 'other',
  });
  assert.deepEqual(plain(f.calls.at(-1).options.json), { semantic_search_mode: 'legacy' });
});
test('访问统计 joins registrations and visitors by day and keeps the 30-minute online counts', async () => {
  const f = fixture((call) =>
    call.path === '/admin/metrics/registrations'
      ? {
          stats: [
            { date: '2026-10-18', new_users: 4 },
            { date: '2026-10-17', new_users: 0 },
          ],
        }
      : {
          timezone: 'Asia/Shanghai',
          source: 'site_visits',
          today_visitors: 42,
          online_visitors_30m: 5,
          today_new_users: 4,
          online_users_30m: 3,
          days: [{ date: '2026-10-18', visitors: 42, hits: 90 }],
        },
  );
  const stats = await f.api.readStatistics('fixture-token');
  for (const call of f.calls) assert.deepEqual(plain(call.options.query), { days: 30 });
  assert.deepEqual(f.calls.map((c) => c.path).sort(), ['/admin/metrics/registrations', '/admin/metrics/visitors']);
  assert.deepEqual(plain(stats), {
    todayNewUsers: 4,
    onlineUsers: 3,
    todayVisitors: 42,
    onlineVisitors: 5,
    days: [
      { date: '2026-10-18', newUsers: 4, visitors: 42, hits: 90 },
      { date: '2026-10-17', newUsers: 0, visitors: null, hits: null },
    ],
  });
});
test('typed reads map the handler DTOs without fallbacks', async () => {
  const quota = await fixture(() => ({
    enabled: true,
    daily_points: 0,
    points_per_coin: 7,
    revision: 2,
  })).api.readAiQuota('fixture-token');
  assert.deepEqual(plain(quota), {
    values: { enabled: true, daily_points: '0', points_per_coin: '7' },
    revision: 2,
  });
  const relay = await fixture(() => ({
    concurrency: 50,
    switchback_enabled: true,
    switchback_attempts: 3,
    whitelisted_ips: ['::1'],
    allowed_origins: [],
  })).api.readRelayConfig('fixture-token');
  assert.deepEqual(plain(relay), {
    values: {
      concurrency: '50',
      switchback_enabled: true,
      whitelisted_ips: '::1',
      allowed_origins: '',
    },
    attempts: 3,
  });
  const text = await fixture(() => ({
    enabled: false,
    endpoint: 'https://api.cognitive.microsofttranslator.com',
    region: '',
    target_language: 'zh-Hans',
    timeout_ms: 5000,
    has_key: true,
    api_key_masked: 'abcd********wxyz',
  })).api.readTextTranslation('fixture-token');
  assert.equal(text.hasKey, true);
  assert.equal(text.values.api_key, '');
  assert.equal(text.values.timeout_ms, '5000');
  const rates = await fixture(() => ({
    rules: { search: { label: '', max: 3, window: 60, key_type: 'ip' } },
    temporary_locks: [{ id: 4, username: 'u', attempts: 5, locked_until: null }],
    server_time: 1,
  })).api.readRateLimits('fixture-token');
  assert.deepEqual(plain(rates.rules), [{ action: 'search', label: 'search', max: '3', window: '60', key_type: 'ip' }]);
  assert.deepEqual(plain(rates.locks), [{ id: 4, username: 'u', attempts: 5, until: null }]);
});
test('provider models read returns discovered catalogue while probeFailure formats error codes', async () => {
  const f = fixture(() => ({
    revision: 3,
    provider_revision: 2,
    models: ['a', 'b'],
    catalog_checked_at: '2026-11-28T00:00:00Z',
    source: 'cache',
  }));
  const result = await f.api.readProviderModels('fixture-token', 'p1');
  assert.equal(f.calls[0].path, '/admin/assistant/providers/p1/models');
  assert.deepEqual(plain(result), {
    revision: 3,
    providerRevision: 2,
    models: ['a', 'b'],
    checkedAt: '2026-11-28T00:00:00Z',
    source: 'cache',
  });
  assert.equal(f.api.probeFailure({ code: 'MODEL_TIMEOUT', upstream_status: null }), '请求超时');
  assert.equal(f.api.probeFailure({ code: 'MODEL_RATE_LIMIT', upstream_status: 429 }), '模型服务限流（HTTP 429）');
  assert.equal(f.api.probeFailure({ code: 'SOMETHING_NEW' }), '检查失败（SOMETHING_NEW）');
});
test('provider discovery and model benchmark re-send the same body while running, and end on a refusal', async () => {
  let n = 0;
  const f = fixture(() =>
    ++n === 1
      ? { state: 'running', retry_after_seconds: 0 }
      : { state: 'done', ok: true, revision: 8, result: { models: ['pony'], latency_ms: 12 } },
  );
  const result = await f.api.discoverProviderModels('fixture-token', 'p1', 7);
  assert.deepEqual(plain(result), {
    ok: true,
    revision: 8,
    result: { models: ['pony'], latency_ms: 12 },
  });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].path, '/admin/assistant/providers/p1/model-discoveries');
  assert.deepEqual(f.calls[0].options.json, f.calls[1].options.json, 'the poll repeats the same request_id');
  const refused = fixture(() => {
    throw refusal(refused, 409, '配置已变化');
  });
  await assert.rejects(refused.api.benchmarkAssistantModel('fixture-token', 'm1', 7, 'pony'), /配置已变化/);
  assert.equal(refused.calls.length, 1);
  assert.equal(refused.calls[0].path, '/admin/assistant/models/m1/benchmarks');
  assert.equal(refused.calls[0].options.json.model, 'pony');
});
test('a long model benchmark can poll beyond 90s without extending catalogue discovery', async () => {
  let now = 0;
  const globals = { Date: { now: () => now }, setTimeout: (fn) => fn() };
  const pending = () =>
    fixture(
      (_, n) => {
        now += 100_000;
        return n === 1
          ? { state: 'running' }
          : { state: 'done', ok: true, revision: 9, result: { latency_ms: 170000 } };
      },
      { globals },
    );
  const f = pending();
  assert.equal((await f.api.benchmarkAssistantModel('fixture-token', 'm', 8)).revision, 9);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0].options.json, f.calls[1].options.json);
  const discovery = pending();
  await assert.rejects(discovery.api.discoverProviderModels('fixture-token', 'p', 8), /检查仍在进行/);
  assert.equal(discovery.calls.length, 1);
});
test('manual accelerator checks judge direct images by a decode and API lines by their status', async () => {
  /* The direct image probe decodes a bitmap (`probeImage`), never an opaque `fetch` (which
     resolves on a 500 as readily as on a 200); the three API/site probes still report HTTP status. */
  const f = fixture(undefined, { fetchStatus: 503 }),
    reports = [];
  await f.api.checkServiceLines('fixture-token', new AbortController().signal, (row) => reports.push(row));
  assert.equal(reports.length, 4);
  assert.equal(f.images.length, 1, 'direct image reachability is decoded, not fetched');
  assert.ok(
    f.images.every((url) => /[?&]_t=\d+/.test(url)),
    'an image probe must not be answered from cache',
  );
  assert.equal(f.fetches.length, 3);
  assert.deepEqual(
    reports.filter((r) => r.status === 'decoded').map((r) => r.name),
    ['图片直连'],
  );
  assert.ok(reports.filter((r) => r.status !== 'decoded').every((r) => r.status === 503 && !r.error));
  assert.ok(f.fetches.every((r) => r.options.credentials === 'omit' && r.options.signal));
  assert.equal(f.calls.length, 0, 'the probes never reach the backend');

  const failing = fixture(undefined, { imageOk: false }),
    failed = [];
  await failing.api.checkServiceLines('fixture-token', new AbortController().signal, (row) => failed.push(row));
  const image = failed.find((r) => r.name === '图片直连');
  assert.equal(image.status, null);
  assert.equal(image.error, '无法加载图片');

  const stopped = fixture(),
    controller = new AbortController();
  await assert.rejects(
    stopped.api.checkServiceLines('fixture-token', controller.signal, () => controller.abort()),
    (e) => e.name === 'AbortError',
  );
  assert.equal(stopped.fetches.length, 1, 'cancellation is observed between probes');
  assert.equal(stopped.images.length, 0);
});
test('site-stat collection completes all totals and abandons stale account before any subsequent request', async () => {
  const f = fixture(undefined, { fetchPayload: () => ({ total: 42 }) });
  assert.deepEqual(plain(await f.api.collectSiteStats('fixture-token', () => true)), {
    images: 42,
    tags: 42,
    comments: 42,
  });
  assert.equal(f.fetches.length, 3);
  for (const { options } of f.fetches) {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
  }
  assert.equal(new URL(f.fetches[0].url).searchParams.get('filter_id'), '56027');
  const stale = fixture(undefined, {
    fetchPayload: () => {
      stale.setToken('other-account');
      return { total: 42 };
    },
  });
  assert.equal(await stale.api.collectSiteStats('fixture-token', () => true), null);
  assert.equal(stale.fetches.length, 1);
  const failed = fixture(undefined, { fetchPayload: { total: 'bad' } });
  await assert.rejects(failed.api.collectSiteStats('fixture-token', () => true));
  assert.equal(failed.fetches.length, 1);
});

/* ---- F7 FX3 (admin2): timestamp units, optional fields, outcome-unknown writes, derived views ---- */
test('G2-005 / NEW-1: 最后请求 reads its unit from the magnitude — the same instant in ms or s prints the same', async () => {
  const instant = Date.UTC(2025, 9, 3, 14, 0, 0);
  assert.equal(
    model.epochStamp(instant),
    instant,
    'a millisecond stamp is kept (both original consoles read it as one)',
  );
  assert.equal(model.epochStamp(instant / 1000), instant, 'a second stamp is scaled');
  assert.equal(model.epochStamp(String(instant)), instant);
  assert.equal(model.epochStamp(String(instant / 1000)), instant);
  /* The boundary: 1e11 seconds is the year 5138, 1e11 milliseconds is 1973. */
  assert.equal(model.epochStamp(99_999_999_999), 99_999_999_999_000);
  assert.equal(model.epochStamp(100_000_000_000), 100_000_000_000);
  assert.equal(model.epochStamp('2026-10-03 22:00:00'), '2026-10-03 22:00:00', 'a formatted stamp is kept as text');
  for (const bad of [null, undefined, '', '  ', -1, Number.NaN, {}]) assert.equal(model.epochStamp(bad), null);
  for (const last_seen of [instant, instant / 1000]) {
    const f = fixture(() => ({
      stats: [{ ip: '1.2.3.4', username: '', total: 1, search: 0, normal: 1, last_seen }],
      pagination: { total: 1, page: 1 },
      available: true,
    }));
    const page = await f.api.readRelayStats('fixture-token', {
      range: '1',
      date: '',
      page: 1,
      sort: 'total',
      order: 'desc',
    });
    assert.equal(page.rows[0].last_seen, instant);
    assert.deepEqual(plain(f.calls[0].options.query), {
      page: 1,
      per_page: 20,
      range: '1',
      sort: 'total',
      order: 'desc',
    });
  }
});
test('NEW-3: a relay error log answers its own availability; a missing upstream status is unknown, never 0', async () => {
  const empty = await fixture(() => ({
    logs: [],
    total: 0,
    page: 1,
    dates: [],
    available: false,
  })).api.readRelayErrors('fixture-token', { page: 1, date: '' });
  assert.equal(empty.available, false);
  assert.deepEqual(plain(empty.dates), []);
  assert.equal(empty.rows.length, 0);
  const live = await fixture(() => ({
    logs: [
      {
        time_beijing: '2026-10-01 08:00:00',
        reason: 'dns',
        method: 'GET',
        phase: 'connect',
        target_host: 'derpi',
        target_path: '/x',
      },
    ],
    total: 1,
    page: 1,
    available: true,
    dates: ['2026-10-01'],
  })).api.readRelayErrors('fixture-token', { page: 1, date: '2026-10-01' });
  assert.equal(live.available, true);
  assert.deepEqual(plain(live.dates), ['2026-10-01']);
  assert.equal(live.rows[0].status, null);
  assert.equal(live.rows[0].relay, null);
  assert.equal(live.rows[0].duration, null);
  assert.equal(live.rows[0].target, 'derpi/x');
  /* A wrong type in the relay's own rows is still a broken response. */
  await assert.rejects(
    fixture(() => ({
      logs: [],
      total: 'bad',
      page: 1,
      available: true,
      dates: [],
    })).api.readRelayErrors('fixture-token', { page: 1, date: '' }),
  );
  const invalid = fixture();
  await assert.rejects(invalid.api.readRelayErrors('fixture-token', { page: 1, date: '2026-02-30' }));
  assert.equal(invalid.calls.length, 0, 'an impossible date is refused before any request');
});
test('G2-009: a write nobody heard the answer to is outcome-unknown, held without a retry; a refusal stays a refusal', async () => {
  const unknown = (error) => {
    assert.equal(error.name, 'ApiError');
    assert.match(error.message, /未能确认操作结果/);
    assert.equal(error.retryable, false);
    return true;
  };
  /* No answer at all, our own deadline, a 5xx other than 501. */
  for (const failure of [
    () => new TypeError('socket hang up'),
    (f) => new f.errors.ApiError('network'),
    (f) => new f.errors.ApiError('timeout'),
    (f) => refusal(f, 502, '上游错误'),
  ]) {
    const f = fixture(() => {
      throw failure(f);
    });
    await assert.rejects(
      f.api.saveApiRoute('fixture-token', {
        policy: 'direct',
        third_party_urls: '',
      }),
      unknown,
    );
    assert.equal(f.calls.length, 1, 'never retried');
  }
  /* Answers: a refusal and a refusal by status. Neither is unknown. */
  const refused = fixture(() => {
    throw refusal(refused, 403, '权限不足');
  });
  await assert.rejects(
    refused.api.saveApiRoute('fixture-token', {
      policy: 'direct',
      third_party_urls: '',
    }),
    (error) => {
      assert.doesNotMatch(error.message, /未能确认/);
      assert.equal(error.message, '权限不足');
      return true;
    },
  );
  /* The class is the catalogue's own, so `useCatalogMutation` holds it: one rule, not two. */
  const f = fixture(() => {
    throw new TypeError('offline');
  });
  const error = await f.api.saveSemanticMode('fixture-token', { semantic_search_mode: 'off' }).catch((e) => e);
  assert.equal(error.constructor.name, 'CatalogOutcomeUnknown');
});
test('G2-019: a view keeps its identity per answer, and a failure is remembered too', () => {
  const SKIP = Symbol('skip');
  const queries = load('components/admin/queries.ts', {
    '@/lib/resource': { SKIP, defineResource: (o) => o, useResource: () => ({}) },
    '@/lib/hooks': { readToken: () => 'fixture-token' },
  });
  let runs = 0;
  const view = queries.derived((source) => {
    runs += 1;
    if (source.bad) throw new Error('bad');
    return { mode: source.mode };
  });
  const first = { mode: 'a' };
  assert.equal(view(first), view(first), 'one answer, one view');
  assert.equal(runs, 1);
  assert.notEqual(view({ mode: 'a' }), view(first), 'a new answer is a new view');
  const broken = { bad: true };
  assert.throws(() => view(broken));
  assert.throws(() => view(broken));
  assert.equal(runs, 3, 'a failure is remembered too');
});

test('an announcement body is Markdown, sent as the editor wrote it', () => {
  const markdown = '## 更新\n\n- **新增** 词库简介\n\n> 引用\n\n```\n<not markup>\n```';
  assert.equal(model.announcementPayload({ version: '1.2', title: '标题', content: markdown }).content, markdown);
  assert.equal(
    model.announcementPayload({ version: '1.2', title: '标题', content: `  ${markdown}\n` }).content,
    markdown,
    'trimmed as every field is',
  );
  assert.equal(model.announcementHtml, undefined, 'the HTML converter is gone');
});

test('Lens accepts only editable fields, enforces key, cache and timeout limits and preserves the read revision', () => {
  const cfg = {
    translate_enabled: true,
    timeout_ms: '40000',
    cache_mib: '256',
    revision: '0',
    api_key: '',
    clear_key: false,
    endpoint: 'https://ignored.invalid',
  };
  const body = model.lensPayload(cfg);
  assert.equal(body.endpoint, undefined);
  assert.equal(body.expected_revision, 0);
  assert.equal(body.cache_mib, 256);
  for (const wrong of [
    { cache_mib: '15' },
    { cache_mib: '2049' },
    { timeout_ms: '4999' },
    { api_key: 'short' },
    { clear_key: true },
    { revision: '' },
  ])
    assert.throws(() => model.lensPayload({ ...cfg, ...wrong }));
});

test('Lens saves only a versioned write and tests the saved service without sending credentials', async () => {
  const { api, calls } = fixture(() => ({ ok: true, elapsed_ms: 42, bytes: 107 }));
  await api.saveLens('fixture-token', {
    translate_enabled: true,
    timeout_ms: '40000',
    cache_mib: '256',
    revision: '0',
    api_key: '',
    clear_key: false,
  });
  await api.probeLens('fixture-token', false);
  await api.probeLens('fixture-token', true);
  assert.deepEqual(plain(calls[0].options.json), {
    translate_enabled: true,
    timeout_ms: 40000,
    cache_mib: 256,
    expected_revision: 0,
    api_key: '',
    clear_key: false,
  });
  assert.deepEqual(
    calls.map((c) => [c.method, c.path]),
    [
      ['PUT', '/admin/translation'],
      ['GET', '/admin/translation/health'],
      ['POST', '/admin/translation/test'],
    ],
  );
  assert.ok(calls.every((c) => c.options.token === 'fixture-token'));
  assert.ok(calls.slice(1).every((c) => !c.options.json));
});
