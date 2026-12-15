import { randomUUID } from 'node:crypto';

import type { Gateway } from '../core/api.js';
import { i64, idOf, type Json, list, optionalObject } from '../core/json.js';
import { call, UgcFailure } from '../ugc/api.js';

/**
 * Worlds (lorebooks) over the Gateway, as the 2.3.0 app makes the calls: `lorebook/*` on the ugc
 * facade to author and read them, `conversation/*` for a chat's stats. Every field is optional on
 * the wire; what is absent reads as empty, and a World without an ID is no World.
 */

// ugc facade codes 101–105 (status_code 1505011xx1).
export const LOREBOOK_QUOTA_EXCEEDED = '1505011011';
export const LOREBOOK_MEMBER_QUOTA_EXCEEDED = '1505011021';
export const LOREBOOK_MEMBERSHIP_UNAVAILABLE = '1505011031';
export const LOREBOOK_UNAVAILABLE = '1505011041';
export const EDIT_CLIENT_UPGRADE_REQUIRED = '1505011051';

/** `ugc_lorebook_base.LorebookEntryScope` (Location reads as World: the app offers no Location). */
export const EntryScope = { world: 1, location: 2, character: 3 } as const;
/** `ugc_lorebook_base.LorebookStatOwner`. */
export const StatOwner = { player: 1, perCharacter: 2, world: 3 } as const;
/** `ugc_lorebook_base.LorebookThresholdOp`. */
export const ThresholdOp = { lt: 1, lte: 2, gte: 3, gt: 4 } as const;
/** `ugc_lorebook.LorebookListSource`. */
export const ListSource = { public: 0, mine: 1, favorited: 2 } as const;
/** `ugc.Visibility`. */
export const Visibility = { public: 1, private: 2 } as const;

const int = (value: unknown, fallback = 0) => {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
};
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const bool = (value: unknown, fallback = false) =>
  value === undefined || value === null ? fallback : value === true;

export type LorebookEntry = {
  /** Server-assigned and stable; '' for a new entry. */
  entryId: string;
  title: string;
  content: string;
  keywords: string[];
  scope: number;
  /** Character scope: the name on the character card. */
  roleName: string;
  pinned: boolean;
  hiddenFromPlayer: boolean;
};

export type LorebookThreshold = {
  thresholdId: string;
  op: number;
  value: number;
  consequence: string;
};

export type LorebookStat = {
  statKey: string;
  name: string;
  owner: number;
  min: number;
  max: number;
  initial: number;
  unit: string;
  changeRule: string;
  thresholds: LorebookThreshold[];
  visibleToPlayer: boolean;
};

export type ImageRef = { upload_id: string } | { asset_id: string };

/** `LorebookContent`: the whole authored World; create and update replace it. */
export type LorebookContent = {
  name: string;
  description: string;
  cover: ImageRef | null;
  coreSetting: string;
  entries: LorebookEntry[];
  stats: LorebookStat[];
  /** 1 public, 2 private. */
  visibility: number;
  /** A local picture to upload as the cover (2:3) before sending; never sent itself. */
  coverFile?: string;
};

/** `CreationLimits`: every membership-dependent limit, as the server says (never guessed). */
export type CreationLimits = {
  /** `free` | `plus` | `unknown`. */
  membershipTier: string;
  isTrial: boolean;
  /** -1: unlimited. */
  maxLorebooks: number;
  usedLorebooks: number;
  maxEntries: number;
  maxStats: number;
  hardMaxEntries: number;
  hardMaxStats: number;
};

export type QuotaDialog = { title: string; body: string; buttonText: string };

export type LorebookVersion = {
  lorebookId: string;
  version: string;
  publishedVersion: string;
  /** `ugc.ReviewState`: 1 in review, 2 approved, 3 rejected. */
  reviewState: number;
  reasonCode: string;
  content: LorebookContent;
  disposed: boolean;
  coverUrl: string;
  characterCount: number;
  groupCount: number;
  limits: CreationLimits | null;
};

export type LorebookBrief = {
  lorebookId: string;
  name: string;
  description: string;
  visibility: number;
  entryCount: number;
  publicEntryCount: number;
  statCount: number;
  characterCount: number;
  groupCount: number;
  isFavorited: boolean;
  authorName: string;
  reviewState: number;
  /** Picker: the caller's work may bind it; absent reads as true. */
  selectable: boolean;
  unselectableReason: string;
};

export type LorebookPublicView = {
  brief: LorebookBrief;
  publicEntries: { entryId: string; title: string; content: string }[];
  hiddenEntryCount: number;
};

export type ReferenceStat = {
  statKey: string;
  name: string;
  owner: number;
  min: number;
  max: number;
  initial: number;
  unit: string;
  visibleToPlayer: boolean;
};

export type LorebookReference = {
  lorebookId: string;
  publishedVersion: string;
  stats: ReferenceStat[];
  entryCount: number;
  statCount: number;
};

export function parseEntry(value: unknown): LorebookEntry {
  const raw = optionalObject(value);
  const ref = optionalObject(raw.scope_ref);
  const scope = int(raw.scope, EntryScope.world);
  return {
    entryId: str(raw.entry_id),
    title: str(raw.title),
    content: str(raw.content),
    keywords: list(raw.keywords).map(str).filter(Boolean),
    scope: scope === EntryScope.character ? EntryScope.character : EntryScope.world,
    roleName: str(ref.role_name),
    pinned: bool(raw.pinned),
    hiddenFromPlayer: bool(raw.hidden_from_player),
  };
}

export function parseStat(value: unknown): LorebookStat {
  const raw = optionalObject(value);
  return {
    statKey: str(raw.stat_key),
    name: str(raw.name),
    owner: int(raw.owner, StatOwner.player),
    min: int(raw.min, 0),
    max: int(raw.max, 100),
    initial: int(raw.initial, 0),
    unit: str(raw.unit),
    changeRule: str(raw.change_rule),
    thresholds: list(raw.thresholds).map((item) => {
      const threshold = optionalObject(item);
      return {
        thresholdId: str(threshold.threshold_id),
        op: int(threshold.op, ThresholdOp.gte),
        value: int(threshold.value, 0),
        consequence: str(threshold.consequence),
      };
    }),
    visibleToPlayer: bool(raw.visible_to_player, true),
  };
}

function imageRef(value: unknown): ImageRef | null {
  const raw = optionalObject(value);
  const upload = idOf(raw.upload_id);
  const asset = idOf(raw.asset_id);
  if (upload && upload !== '0') return { upload_id: upload };
  if (asset && asset !== '0') return { asset_id: asset };
  return null;
}

export function parseContent(value: unknown): LorebookContent {
  const raw = optionalObject(value);
  return {
    name: str(raw.name),
    description: str(raw.description),
    cover: imageRef(raw.cover),
    coreSetting: str(raw.core_setting),
    entries: list(raw.entries).map(parseEntry),
    stats: list(raw.stats).map(parseStat),
    visibility: int(raw.visibility, 1) === 2 ? 2 : 1,
  };
}

export function parseLimits(value: unknown): CreationLimits | null {
  if (value === undefined || value === null) return null;
  const raw = optionalObject(value);
  return {
    membershipTier: str(raw.membership_tier) || 'unknown',
    isTrial: bool(raw.is_trial),
    maxLorebooks: int(raw.max_lorebooks, -1),
    usedLorebooks: int(raw.used_lorebooks, 0),
    maxEntries: int(raw.max_entries, 100),
    maxStats: int(raw.max_stats, 8),
    hardMaxEntries: int(raw.hard_max_entries, 100),
    hardMaxStats: int(raw.hard_max_stats, 8),
  };
}

/** Every slot taken; unknown and unlimited are never full (as the app). */
export const limitsFull = (limits: CreationLimits | null) =>
  !!limits && limits.maxLorebooks >= 0 && limits.usedLorebooks >= limits.maxLorebooks;

export function parseQuotaDialog(value: unknown): QuotaDialog | null {
  const raw = optionalObject(value);
  if (!str(raw.title) && !str(raw.body)) return null;
  return { title: str(raw.title), body: str(raw.body), buttonText: str(raw.button_text) };
}

export function parseVersion(value: unknown): LorebookVersion | null {
  const raw = optionalObject(value);
  const lorebookId = idOf(raw.lorebook_id);
  if (!lorebookId || lorebookId === '0') return null;
  const usage = optionalObject(raw.usage);
  return {
    lorebookId,
    version: idOf(raw.version) || '0',
    publishedVersion: idOf(raw.published_version) || '0',
    reviewState: int(raw.review_state, 0),
    reasonCode: str(raw.reason_code),
    content: parseContent(raw.content),
    disposed: bool(raw.disposed),
    coverUrl: str(raw.cover_url),
    characterCount: int(usage.character_count, 0),
    groupCount: int(usage.group_count, 0),
    limits: parseLimits(raw.limits),
  };
}

export function parseBrief(value: unknown): LorebookBrief | null {
  const raw = optionalObject(value);
  const lorebookId = idOf(raw.lorebook_id);
  if (!lorebookId || lorebookId === '0' || !str(raw.name)) return null;
  return {
    lorebookId,
    name: str(raw.name),
    description: str(raw.description),
    visibility: int(raw.visibility, 0),
    entryCount: int(raw.entry_count, 0),
    publicEntryCount: int(raw.public_entry_count, 0),
    statCount: int(raw.stat_count, 0),
    characterCount: int(raw.character_count, 0),
    groupCount: int(raw.group_count, 0),
    isFavorited: bool(raw.is_favorited),
    authorName: str(optionalObject(raw.author).name),
    reviewState: int(raw.review_state, 0),
    selectable: bool(raw.selectable, true),
    unselectableReason: str(raw.unselectable_reason),
  };
}

const briefs = (value: unknown) =>
  list(value)
    .map(parseBrief)
    .filter((brief): brief is LorebookBrief => brief !== null);

// Wire bodies

function entryBody(entry: LorebookEntry): Json {
  const body: Json = {
    title: entry.title.trim(),
    content: entry.content.trim(),
    keywords: entry.keywords,
    scope: entry.scope,
    pinned: entry.pinned,
    hidden_from_player: entry.hiddenFromPlayer,
  };
  if (entry.entryId) body.entry_id = entry.entryId;
  if (entry.scope === EntryScope.character) body.scope_ref = { role_name: entry.roleName.trim() };
  return body;
}

function statBody(stat: LorebookStat): Json {
  const body: Json = {
    name: stat.name.trim(),
    owner: stat.owner,
    min: stat.min,
    max: stat.max,
    initial: stat.initial,
    unit: stat.unit.trim(),
    change_rule: stat.changeRule.trim(),
    thresholds: stat.thresholds.map((threshold) => {
      const item: Json = {
        op: threshold.op,
        value: threshold.value,
        consequence: threshold.consequence.trim(),
      };
      if (threshold.thresholdId) item.threshold_id = threshold.thresholdId;
      return item;
    }),
    visible_to_player: stat.visibleToPlayer,
  };
  if (stat.statKey) body.stat_key = stat.statKey;
  return body;
}

export function contentBody(content: LorebookContent): Json {
  const body: Json = {
    name: content.name.trim(),
    description: content.description.trim(),
    core_setting: content.coreSetting.trim(),
    entries: content.entries.map(entryBody),
    stats: content.stats.map(statBody),
    visibility: content.visibility,
  };
  if (content.cover && 'upload_id' in content.cover)
    body.cover = { upload_id: i64(content.cover.upload_id) };
  else if (content.cover) body.cover = { asset_id: i64(content.cover.asset_id) };
  return body;
}

// Refusals

/** What a refusal carried beside its code (`quota_dialog`, `limits`, `affected_count`). */
export function refusalDetail(error: UgcFailure) {
  const body = error.body ?? {};
  return {
    quotaDialog: parseQuotaDialog(body.quota_dialog),
    limits: parseLimits(body.limits),
    affectedCount: int(body.affected_count, 0),
  };
}

// Calls

export async function getLimits(gateway: Gateway): Promise<CreationLimits | null> {
  return parseLimits((await call(gateway, 'lorebook/get_limits', {})).limits);
}

export type Saved = { lorebook: LorebookVersion | null; limits: CreationLimits | null };

export async function createLorebook(
  gateway: Gateway,
  content: LorebookContent,
  clientRequestId: string = randomUUID(),
): Promise<Saved> {
  const result = await call(gateway, 'lorebook/create', {
    client_request_id: clientRequestId,
    content: contentBody(content),
  });
  return { lorebook: parseVersion(result.lorebook), limits: parseLimits(result.limits) };
}

/**
 * Replaces the World. Going private while other users' public works use it: without `confirm`
 * nothing is saved and the refusal (409) carries `affected_count`; send again with `confirm`.
 */
export async function updateLorebook(
  gateway: Gateway,
  lorebookId: string,
  expectedVersion: string,
  content: LorebookContent,
  confirm = false,
  clientRequestId: string = randomUUID(),
): Promise<Saved> {
  const body: Json = {
    client_request_id: clientRequestId,
    lorebook_id: i64(lorebookId),
    expected_version: i64(expectedVersion || '0'),
    content: contentBody(content),
  };
  if (confirm) body.confirm = true;
  const result = await call(gateway, 'lorebook/update', body);
  return { lorebook: parseVersion(result.lorebook), limits: parseLimits(result.limits) };
}

/** The owner's submitted version; refused for anyone else's World. */
export async function getEditableLorebook(
  gateway: Gateway,
  lorebookId: string,
): Promise<LorebookVersion> {
  const result = await call(gateway, 'lorebook/get_editable', { lorebook_id: i64(lorebookId) });
  const version = parseVersion(result.lorebook);
  if (!version) throw new UgcFailure(LOREBOOK_UNAVAILABLE, '', result);
  return version;
}

export async function setLorebookVisibility(
  gateway: Gateway,
  lorebookId: string,
  expectedVersion: string,
  visibility: number,
  confirm = false,
  clientRequestId: string = randomUUID(),
): Promise<Saved> {
  const body: Json = {
    client_request_id: clientRequestId,
    lorebook_id: i64(lorebookId),
    expected_version: i64(expectedVersion || '0'),
    visibility,
  };
  if (confirm) body.confirm = true;
  const result = await call(gateway, 'lorebook/set_visibility', body);
  return { lorebook: parseVersion(result.lorebook), limits: parseLimits(result.limits) };
}

export type BriefsPage = { lorebooks: LorebookBrief[]; nextCursor: string; hasMore: boolean };

/** `lorebook/list_mine`: the owner's Worlds (in review, published, rejected; never drafts). */
export async function listMyLorebooks(
  gateway: Gateway,
  cursor = '',
  limit = 50,
): Promise<BriefsPage & { limits: CreationLimits | null }> {
  const body: Json = { limit };
  if (cursor) body.cursor = cursor;
  const result = await call(gateway, 'lorebook/list_mine', body);
  return {
    lorebooks: briefs(result.lorebooks),
    nextCursor: str(result.next_cursor),
    hasMore: bool(result.has_more),
    limits: parseLimits(result.limits),
  };
}

/** `lorebook/list`: the picker's sources; `targetVisibility` is the work's (a public work can't bind a private World). */
export async function listLorebooks(
  gateway: Gateway,
  source: number,
  query = '',
  targetVisibility: number = Visibility.public,
  cursor = '',
  limit = 50,
): Promise<BriefsPage> {
  const body: Json = { source, limit, target_visibility: targetVisibility };
  if (query.trim()) body.query = query.trim().slice(0, 64);
  if (cursor) body.cursor = cursor;
  const result = await call(gateway, 'lorebook/list', body);
  return {
    lorebooks: briefs(result.lorebooks),
    nextCursor: str(result.next_cursor),
    hasMore: bool(result.has_more),
  };
}

/** `lorebook/get`: the published World without its hidden entries. */
export async function getLorebook(
  gateway: Gateway,
  lorebookId: string,
): Promise<LorebookPublicView> {
  const result = await call(gateway, 'lorebook/get', { lorebook_id: i64(lorebookId) });
  const raw = optionalObject(result.lorebook);
  const brief = parseBrief(raw.brief);
  if (!brief) throw new UgcFailure(LOREBOOK_UNAVAILABLE, '', result);
  return {
    brief,
    publicEntries: list(raw.public_entries).map((item) => {
      const entry = optionalObject(item);
      return { entryId: str(entry.entry_id), title: str(entry.title), content: str(entry.content) };
    }),
    hiddenEntryCount: int(raw.hidden_entry_count, 0),
  };
}

/** `lorebook/get_for_reference`: what a work binding it may read (the stat definitions). */
export async function getLorebookForReference(
  gateway: Gateway,
  lorebookId: string,
): Promise<LorebookReference> {
  const result = await call(gateway, 'lorebook/get_for_reference', {
    lorebook_id: i64(lorebookId),
  });
  return {
    lorebookId: idOf(result.lorebook_id) || lorebookId,
    publishedVersion: idOf(result.published_version) || '0',
    stats: list(result.stats).map((value) => {
      const raw = optionalObject(value);
      return {
        statKey: str(raw.stat_key),
        name: str(raw.name),
        owner: int(raw.owner, StatOwner.player),
        min: int(raw.min, 0),
        max: int(raw.max, 100),
        initial: int(raw.initial, 0),
        unit: str(raw.unit),
        visibleToPlayer: bool(raw.visible_to_player, true),
      };
    }),
    entryCount: int(result.entry_count, 0),
    statCount: int(result.stat_count, 0),
  };
}

// Stats in a chat (`conversation/get_world_stat_progress`)

export type WorldStatView = {
  statKey: string;
  name: string;
  holder: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  lastDelta: number;
  lastReason: string;
};

export type WorldStatChange = {
  statKey: string;
  holder: string;
  from: number;
  to: number;
  reason: string;
};

export type WorldStatProgress = {
  cid: string;
  stateVersion: number;
  stats: WorldStatView[];
  lastChanges: WorldStatChange[];
  knownEntries: string[];
};

export function parseProgress(value: unknown): WorldStatProgress | null {
  if (value === undefined || value === null) return null;
  const raw = optionalObject(value);
  return {
    cid: idOf(raw.cid),
    stateVersion: int(raw.state_version, 0),
    stats: list(raw.stats).map((item) => {
      const stat = optionalObject(item);
      return {
        statKey: str(stat.stat_key),
        name: str(stat.name),
        holder: str(optionalObject(stat.holder).name),
        value: int(stat.value, 0),
        min: int(stat.min, 0),
        max: int(stat.max, 100),
        unit: str(stat.unit),
        lastDelta: int(stat.last_delta, 0),
        lastReason: str(stat.last_reason),
      };
    }),
    lastChanges: list(raw.last_changes).map((item) => {
      const change = optionalObject(item);
      return {
        statKey: str(change.stat_key),
        holder: str(optionalObject(change.holder).name),
        from: int(change.from_value, 0),
        to: int(change.to_value, 0),
        reason: str(change.reason),
      };
    }),
    knownEntries: list(raw.known_entries)
      .map((item) => str(optionalObject(item).title))
      .filter(Boolean),
  };
}

/** The selected conversation's stats with a character (`entity_type` 1); null without any. */
export async function getWorldStatProgress(
  gateway: Gateway,
  npcId: string,
): Promise<WorldStatProgress | null> {
  const result = await call(gateway, 'conversation/get_world_stat_progress', {
    entity_id: i64(npcId),
    entity_type: 1,
  });
  return parseProgress(result.progress);
}
