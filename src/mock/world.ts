import type { Json } from '../core/json.js';
import type { MockGenContext, MockRoutes } from './gen/context.js';

/**
 * Worlds in the mock gateway (`lorebook/*`, `conversation/get_world_stat_progress`), as the ugc
 * and conversation facades answer: the owner's Worlds with versions and limits, the 101/102
 * quota refusals with a `quota_dialog`, the 409 confirm before going private while others' works
 * use it, and a chat's stats that `settle` moves and announces with a business type 8 push.
 */

export type MockWorld = {
  lorebookId: string;
  version: number;
  content: Json;
  ownerId: string;
  /** Other users' public works binding it (the private confirm counts these). */
  affected: number;
};

export type MockWorldState = {
  worlds: Map<string, MockWorld>;
  limits: { tier: string; maxLorebooks: number; maxEntries: number; maxStats: number };
  /** `get_limits` says unlimited while create still counts (a server that counts differently). */
  advertiseUnlimited: boolean;
  /** Saving a work with a World answers 105, as ugc's public World gate does. */
  gateWorks: boolean;
  /** Stats by entity (NPC or preview NPC). */
  progress: Map<string, Json>;
};

export type MockWorldContext = MockGenContext & {
  userId: string;
  /** Pushes a `WorldStatProgressEvent` (business type 8) for a chat. */
  pushWorldStat(cid: string, entityId: string): void;
};

const QUOTA = 1505011011;
const SCALE_EXCEEDED = 1505011021;
const UNAVAILABLE = 1505011041;

export function worldState(): MockWorldState {
  return {
    worlds: new Map(),
    limits: { tier: 'free', maxLorebooks: 2, maxEntries: 30, maxStats: 3 },
    progress: new Map(),
    advertiseUnlimited: false,
    gateWorks: false,
  };
}

export function worldRoutes(context: MockWorldContext, state: MockWorldState): MockRoutes {
  const { ok, fail, nextId } = context;
  const limits = () => ({
    membership_tier: state.limits.tier,
    is_trial: false,
    max_lorebooks: state.limits.maxLorebooks,
    used_lorebooks: [...state.worlds.values()].filter((w) => w.ownerId === context.userId).length,
    max_entries: state.limits.maxEntries,
    max_stats: state.limits.maxStats,
    hard_max_entries: 100,
    hard_max_stats: 8,
  });
  // `LorebookQuotaDialog`, as ugc sends it with 101–103 (copy from the server's config).
  const dialog = (body: string) => ({
    quota_dialog: {
      title: 'Mock quota dialog',
      body,
      button_text: 'Mock button',
      button_schema: 'mock://premium',
    },
    limits: limits(),
  });
  /** Fills missing ids as the server does (`e_`, `s_`, `t_`). */
  const withIds = (content: Json): Json => {
    const entries = (Array.isArray(content.entries) ? content.entries : []).map((item) => ({
      ...(item as Json),
      entry_id: (item as Json).entry_id ?? 'e_' + nextId().slice(-8),
    }));
    const stats = (Array.isArray(content.stats) ? content.stats : []).map((item) => {
      const stat = item as Json;
      return {
        ...stat,
        stat_key: stat.stat_key ?? 's_' + nextId().slice(-8),
        thresholds: (Array.isArray(stat.thresholds) ? stat.thresholds : []).map((t) => ({
          ...(t as Json),
          threshold_id: (t as Json).threshold_id ?? 't_' + nextId().slice(-8),
        })),
      };
    });
    return { ...content, entries, stats };
  };
  const overScale = (content: Json) =>
    (Array.isArray(content.entries) ? content.entries.length : 0) > state.limits.maxEntries ||
    (Array.isArray(content.stats) ? content.stats.length : 0) > state.limits.maxStats;
  const version = (world: MockWorld) => ({
    lorebook_id: BigInt(world.lorebookId),
    version: world.version,
    published_version: world.version,
    review_state: 2,
    content: world.content,
    usage: { character_count: 1, group_count: 0 },
    limits: limits(),
  });
  const brief = (world: MockWorld) => {
    const content = world.content;
    const entries = (content.entries as Json[]) ?? [];
    return {
      lorebook_id: BigInt(world.lorebookId),
      name: content.name,
      description: content.description,
      visibility: content.visibility,
      review_state: world.ownerId === context.userId ? 2 : undefined,
      entry_count: entries.length,
      public_entry_count: entries.filter((e) => e.hidden_from_player !== true).length,
      stat_count: ((content.stats as Json[]) ?? []).length,
      character_count: 1,
      group_count: 0,
      author: { user_id: BigInt(world.ownerId), name: 'mock author' },
      version: world.version,
      published_version: world.version,
    };
  };
  const owned = (id: unknown) => {
    const world = state.worlds.get(String(id));
    return world && world.ownerId === context.userId ? world : null;
  };
  const readable = (id: unknown) => {
    const world = state.worlds.get(String(id));
    if (!world) return null;
    if (world.ownerId !== context.userId && world.content.visibility === 2) return null;
    return world;
  };
  return {
    'lorebook/get_limits': () =>
      ok({ limits: state.advertiseUnlimited ? { ...limits(), max_lorebooks: -1 } : limits() }),
    'lorebook/create': (body) => {
      const content = (body.content ?? {}) as Json;
      if (!body.client_request_id || !content.name || !content.core_setting)
        return fail(400, 'invalid content');
      if (limits().used_lorebooks >= state.limits.maxLorebooks)
        return fail(QUOTA, 'Server is busy', dialog('Mock dialog: World count.'));
      if (overScale(content))
        return fail(SCALE_EXCEEDED, 'Server is busy', dialog('Mock dialog: entries and stats.'));
      const world: MockWorld = {
        lorebookId: nextId(),
        version: 1,
        content: withIds(content),
        ownerId: context.userId,
        affected: 0,
      };
      state.worlds.set(world.lorebookId, world);
      return ok({ lorebook: version(world), limits: limits() });
    },
    'lorebook/update': (body) => {
      const world = owned(body.lorebook_id);
      if (!world) return fail(UNAVAILABLE, 'Server is busy');
      if (Number(body.expected_version) !== world.version) return fail(409, 'version changed');
      const content = (body.content ?? {}) as Json;
      if (overScale(content))
        return fail(SCALE_EXCEEDED, 'Server is busy', dialog('Mock dialog: entries and stats.'));
      world.content = withIds(content);
      world.version += 1;
      return ok({ lorebook: version(world), limits: limits() });
    },
    'lorebook/get_editable': (body) => {
      const world = owned(body.lorebook_id);
      if (!world) return fail(UNAVAILABLE, 'Server is busy');
      return ok({ lorebook: version(world), limits: limits() });
    },
    'lorebook/set_visibility': (body) => {
      const world = owned(body.lorebook_id);
      if (!world) return fail(UNAVAILABLE, 'Server is busy');
      if (Number(body.expected_version) !== world.version) return fail(409, 'version changed');
      if (body.visibility === 2 && world.affected > 0 && body.confirm !== true)
        return fail(409, 'confirm', { affected_count: world.affected });
      world.content = { ...world.content, visibility: body.visibility };
      world.version += 1;
      return ok({ lorebook: version(world), affected_count: world.affected });
    },
    'lorebook/list_mine': () =>
      ok({
        lorebooks: [...state.worlds.values()]
          .filter((world) => world.ownerId === context.userId)
          .map(brief),
        has_more: false,
        limits: limits(),
      }),
    'lorebook/list': (body) => {
      const query = String(body.query ?? '').toLowerCase();
      const all = [...state.worlds.values()].filter((world) =>
        Number(body.source) === 1
          ? world.ownerId === context.userId
          : world.content.visibility !== 2 || world.ownerId === context.userId,
      );
      return ok({
        lorebooks: all
          .filter((world) => !query || String(world.content.name).toLowerCase().includes(query))
          .map((world) => ({
            ...brief(world),
            selectable: !(Number(body.target_visibility) === 1 && world.content.visibility === 2),
            unselectable_reason:
              Number(body.target_visibility) === 1 && world.content.visibility === 2
                ? 'private'
                : undefined,
          })),
        has_more: false,
      });
    },
    'lorebook/get': (body) => {
      const world = readable(body.lorebook_id);
      if (!world) return fail(UNAVAILABLE, 'Server is busy');
      const entries = (world.content.entries as Json[]) ?? [];
      return ok({
        lorebook: {
          brief: brief(world),
          public_entries: entries
            .filter((entry) => entry.hidden_from_player !== true)
            .map((entry) => ({
              entry_id: entry.entry_id,
              title: entry.title,
              content: entry.content,
            })),
          hidden_entry_count: entries.filter((entry) => entry.hidden_from_player === true).length,
        },
      });
    },
    'lorebook/get_for_reference': (body) => {
      const world = readable(body.lorebook_id);
      if (!world) return fail(UNAVAILABLE, 'Server is busy');
      const stats = ((world.content.stats as Json[]) ?? []).map((stat) => ({
        stat_key: stat.stat_key,
        name: stat.name,
        owner: stat.owner,
        min: stat.min,
        max: stat.max,
        initial: stat.initial,
        unit: stat.unit,
        visible_to_player: stat.visible_to_player,
      }));
      return ok({
        lorebook_id: BigInt(world.lorebookId),
        published_version: world.version,
        stats,
        entry_count: ((world.content.entries as Json[]) ?? []).length,
        stat_count: stats.length,
      });
    },
    'conversation/get_world_stat_progress': (body) =>
      ok({ progress: state.progress.get(String(body.entity_id)) }),
  };
}

/**
 * Settles one move of the first visible stat of the World an entity binds, as the conversation
 * facade does after a reply, and pushes the change (business type 8).
 */
export function settleWorldStat(
  context: Pick<MockWorldContext, 'pushWorldStat'>,
  state: MockWorldState,
  cid: string,
  entityId: string,
  lorebookId: string,
  delta: number,
  reason: string,
) {
  const world = state.worlds.get(lorebookId);
  const stat = ((world?.content.stats as Json[]) ?? []).find((s) => s.visible_to_player !== false);
  if (!world || !stat) return;
  const current = state.progress.get(entityId);
  const stats = (current?.stats as Json[] | undefined) ?? [
    {
      stat_key: stat.stat_key,
      name: stat.name,
      value: stat.initial,
      min: stat.min,
      max: stat.max,
      unit: stat.unit,
    },
  ];
  const view = stats[0];
  const from = Number(view.value);
  const to = Math.max(Number(view.min), Math.min(Number(view.max), from + delta));
  const next = { ...view, value: to, last_delta: to - from, last_reason: reason };
  state.progress.set(entityId, {
    cid: BigInt(cid),
    state_version: Number(current?.state_version ?? 0) + 1,
    stats: [next],
    last_changes: [{ stat_key: view.stat_key, from_value: from, to_value: to, reason }],
    known_entries: [],
    lorebook_id: BigInt(lorebookId),
  });
  context.pushWorldStat(cid, entityId);
}
