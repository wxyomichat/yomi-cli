import { readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';

import { stringify as stringifyYaml } from 'yaml';

import { tr } from '../core/i18n.js';
import { parseSpecText, SpecError } from '../ugc/spec.js';
import {
  type CreationLimits,
  EntryScope,
  type ImageRef,
  type LorebookContent,
  type LorebookEntry,
  type LorebookStat,
  StatOwner,
  ThresholdOp,
} from './api.js';

/**
 * A World as a file (YAML or JSON; examples/world.yaml): the app's World editor as text. Entry,
 * stat and threshold IDs (`id`, `key`) are the server's: `yomi world export` writes them, and an
 * edit sends them back so the server keeps each one (a chat's stats follow the stat key). A new
 * entry or stat has none.
 */

/** The server's limits (ugc `lorebook/validate.go`); CJK counts 4 where marked `weighted`. */
export const WORLD_LIMITS = {
  name: 50,
  description: 500,
  coreSetting: 6000,
  entryTitle: 80,
  entryContent: 1000,
  keywords: 10,
  keyword: 40,
  roleName: 30,
  pinnedTotal: 4000,
  statName: 12,
  statUnit: 4,
  changeRule: 200,
  thresholds: 4,
  consequence: 100,
  statBound: 10000,
  entries: 100,
  stats: 8,
} as const;

/** As the server counts `Chars`: a CJK character is 4, anything else 1. */
export function weightedLength(value: string): number {
  let length = 0;
  for (const char of value)
    length += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char)
      ? 4
      : 1;
  return length;
}
const runes = (value: string) => [...value].length;

const OWNER: Record<string, number> = {
  player: StatOwner.player,
  per_character: StatOwner.perCharacter,
  'per-character': StatOwner.perCharacter,
  character: StatOwner.perCharacter,
  world: StatOwner.world,
};
const OWNER_NAME: Record<number, string> = {
  [StatOwner.player]: 'player',
  [StatOwner.perCharacter]: 'per_character',
  [StatOwner.world]: 'world',
};
const OP: Record<string, number> = {
  '<': ThresholdOp.lt,
  lt: ThresholdOp.lt,
  '<=': ThresholdOp.lte,
  lte: ThresholdOp.lte,
  '>=': ThresholdOp.gte,
  gte: ThresholdOp.gte,
  '>': ThresholdOp.gt,
  gt: ThresholdOp.gt,
};
export const OP_SIGN: Record<number, string> = {
  [ThresholdOp.lt]: '<',
  [ThresholdOp.lte]: '<=',
  [ThresholdOp.gte]: '>=',
  [ThresholdOp.gt]: '>',
};

const TOP = new Set([
  'name',
  'description',
  'core_setting',
  'visibility',
  'cover',
  'entries',
  'stats',
]);
const ENTRY = new Set([
  'id',
  'title',
  'content',
  'keywords',
  'scope',
  'role_name',
  'pinned',
  'hidden',
]);
const STAT = new Set([
  'key',
  'name',
  'owner',
  'min',
  'max',
  'initial',
  'unit',
  'change_rule',
  'visible',
  'thresholds',
]);
const THRESHOLD = new Set(['id', 'op', 'value', 'consequence']);

type Raw = Record<string, unknown>;
const isMap = (value: unknown): value is Raw =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function unknownKeys(raw: Raw, allowed: Set<string>, where: string, problems: string[]) {
  for (const key of Object.keys(raw))
    if (!allowed.has(key))
      problems.push(
        tr(
          `${where}不认识的字段 ${key}（拼写错误？）`,
          `${where}unknown field ${key} (a typo?)`,
          `${where}campo desconocido ${key} (¿un error de escritura?)`,
          `${where}campo desconhecido ${key} (erro de digitação?)`,
        ),
      );
}

function textOf(raw: Raw, key: string, where: string, problems: string[]): string {
  const value = raw[key];
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  problems.push(
    tr(
      `${where}${key} 必须是文本`,
      `${where}${key} must be text`,
      `${where}${key} debe ser texto`,
      `${where}${key} deve ser texto`,
    ),
  );
  return '';
}

function intOf(raw: Raw, key: string, fallback: number, where: string, problems: string[]) {
  const value = raw[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  problems.push(
    tr(
      `${where}${key} 必须是整数`,
      `${where}${key} must be a whole number`,
      `${where}${key} debe ser un número entero`,
      `${where}${key} deve ser um número inteiro`,
    ),
  );
  return fallback;
}

function boolOf(raw: Raw, key: string, fallback: boolean, where: string, problems: string[]) {
  const value = raw[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  problems.push(
    tr(
      `${where}${key} 只能是 true 或 false`,
      `${where}${key} must be true or false`,
      `${where}${key} debe ser true o false`,
      `${where}${key} deve ser true ou false`,
    ),
  );
  return fallback;
}

function coverOf(value: unknown, base: string, problems: string[]): ImageRef | string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && !/^https?:\/\//.test(value))
    return isAbsolute(value) ? value : resolve(base, value);
  if (isMap(value)) {
    const upload = value.upload_id === undefined ? '' : String(value.upload_id);
    const asset = value.asset_id === undefined ? '' : String(value.asset_id);
    if (/^[1-9][0-9]{0,18}$/.test(upload) && !asset) return { upload_id: upload };
    if (/^[1-9][0-9]{0,18}$/.test(asset) && !upload) return { asset_id: asset };
  }
  problems.push(
    tr(
      'cover 只能是本地图片路径（2:3），或只含 upload_id / asset_id 之一的对象',
      'cover must be a local image path (2:3), or an object with only one of upload_id / asset_id',
      'cover debe ser una ruta de imagen local (2:3), o un objeto con solo uno de upload_id / asset_id',
      'cover deve ser um caminho de imagem local (2:3), ou um objeto com apenas um de upload_id / asset_id',
    ),
  );
  return null;
}

function entryOf(value: unknown, index: number, problems: string[]): LorebookEntry {
  const where = `entries[${index}]: `;
  const raw = isMap(value) ? value : {};
  if (!isMap(value))
    problems.push(
      tr(
        `${where}必须是键值对象`,
        `${where}must be a map`,
        `${where}debe ser un mapa`,
        `${where}deve ser um mapa`,
      ),
    );
  unknownKeys(raw, ENTRY, where, problems);
  const scopeName = textOf(raw, 'scope', where, problems).trim().toLowerCase() || 'world';
  if (scopeName !== 'world' && scopeName !== 'character')
    problems.push(
      tr(
        `${where}scope 只能是 world 或 character`,
        `${where}scope must be world or character`,
        `${where}scope debe ser world o character`,
        `${where}scope deve ser world ou character`,
      ),
    );
  let keywords: string[] = [];
  if (raw.keywords !== undefined && raw.keywords !== null) {
    if (Array.isArray(raw.keywords))
      keywords = raw.keywords.map((item) => String(item).trim()).filter(Boolean);
    else if (typeof raw.keywords === 'string')
      keywords = raw.keywords
        .split(/[,\uFF0C\u3001]/)
        .map((item) => item.trim())
        .filter(Boolean);
    else
      problems.push(
        tr(
          `${where}keywords 必须是列表`,
          `${where}keywords must be a list`,
          `${where}keywords debe ser una lista`,
          `${where}keywords deve ser uma lista`,
        ),
      );
  }
  return {
    entryId: textOf(raw, 'id', where, problems).trim(),
    title: textOf(raw, 'title', where, problems),
    content: textOf(raw, 'content', where, problems),
    keywords,
    scope: scopeName === 'character' ? EntryScope.character : EntryScope.world,
    roleName: textOf(raw, 'role_name', where, problems),
    pinned: boolOf(raw, 'pinned', false, where, problems),
    hiddenFromPlayer: boolOf(raw, 'hidden', false, where, problems),
  };
}

function statOf(value: unknown, index: number, problems: string[]): LorebookStat {
  const where = `stats[${index}]: `;
  const raw = isMap(value) ? value : {};
  if (!isMap(value))
    problems.push(
      tr(
        `${where}必须是键值对象`,
        `${where}must be a map`,
        `${where}debe ser un mapa`,
        `${where}deve ser um mapa`,
      ),
    );
  unknownKeys(raw, STAT, where, problems);
  const ownerName = textOf(raw, 'owner', where, problems).trim().toLowerCase() || 'player';
  const owner = OWNER[ownerName];
  if (!owner)
    problems.push(
      tr(
        `${where}owner 只能是 player、per_character 或 world`,
        `${where}owner must be player, per_character or world`,
        `${where}owner debe ser player, per_character o world`,
        `${where}owner deve ser player, per_character ou world`,
      ),
    );
  const thresholds = Array.isArray(raw.thresholds) ? raw.thresholds : [];
  if (raw.thresholds !== undefined && raw.thresholds !== null && !Array.isArray(raw.thresholds))
    problems.push(
      tr(
        `${where}thresholds 必须是列表`,
        `${where}thresholds must be a list`,
        `${where}thresholds debe ser una lista`,
        `${where}thresholds deve ser uma lista`,
      ),
    );
  return {
    statKey: textOf(raw, 'key', where, problems).trim(),
    name: textOf(raw, 'name', where, problems),
    owner: owner ?? StatOwner.player,
    min: intOf(raw, 'min', 0, where, problems),
    max: intOf(raw, 'max', 100, where, problems),
    initial: intOf(raw, 'initial', 0, where, problems),
    unit: textOf(raw, 'unit', where, problems),
    changeRule: textOf(raw, 'change_rule', where, problems),
    visibleToPlayer: boolOf(raw, 'visible', true, where, problems),
    thresholds: thresholds.map((item, at) => {
      const place = `${where}thresholds[${at}]: `;
      const threshold = isMap(item) ? item : {};
      unknownKeys(threshold, THRESHOLD, place, problems);
      const opName = textOf(threshold, 'op', place, problems).trim().toLowerCase() || '>=';
      const op = OP[opName];
      if (!op)
        problems.push(
          tr(
            `${place}op 只能是 <、<=、>= 或 >`,
            `${place}op must be <, <=, >= or >`,
            `${place}op debe ser <, <=, >= o >`,
            `${place}op deve ser <, <=, >= ou >`,
          ),
        );
      return {
        thresholdId: textOf(threshold, 'id', place, problems).trim(),
        op: op ?? ThresholdOp.gte,
        value: intOf(threshold, 'value', 0, place, problems),
        consequence: textOf(threshold, 'consequence', place, problems),
      };
    }),
  };
}

export function worldFromObject(data: Raw, source = ''): LorebookContent {
  const problems: string[] = [];
  unknownKeys(data, TOP, '', problems);
  const visibility = textOf(data, 'visibility', '', problems).trim().toLowerCase() || 'public';
  if (visibility !== 'public' && visibility !== 'private')
    problems.push(
      tr(
        'visibility 只能是 public 或 private',
        'visibility must be public or private',
        'visibility debe ser public o private',
        'visibility deve ser public ou private',
      ),
    );
  const listOf = (key: string) => {
    const value = data[key];
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value;
    problems.push(
      tr(
        `${key} 必须是列表`,
        `${key} must be a list`,
        `${key} debe ser una lista`,
        `${key} deve ser uma lista`,
      ),
    );
    return [];
  };
  const cover = coverOf(data.cover, source ? dirname(source) : process.cwd(), problems);
  const content: LorebookContent = {
    name: textOf(data, 'name', '', problems),
    description: textOf(data, 'description', '', problems),
    cover: typeof cover === 'string' ? null : cover,
    coverFile: typeof cover === 'string' ? cover : undefined,
    coreSetting: textOf(data, 'core_setting', '', problems),
    entries: listOf('entries').map((item, index) => entryOf(item, index, problems)),
    stats: listOf('stats').map((item, index) => statOf(item, index, problems)),
    visibility: visibility === 'private' ? 2 : 1,
  };
  if (problems.length) throw new SpecError(problems);
  return content;
}

/** Reads a YAML / JSON World file. */
export function loadWorldFile(path: string): LorebookContent {
  const absolute = resolve(path);
  let raw: string;
  try {
    raw = readFileSync(absolute, 'utf8');
  } catch {
    throw new SpecError([
      tr(
        `读不到世界观文件：${path}`,
        `Cannot read the World file: ${path}`,
        `No se puede leer el archivo del mundo: ${path}`,
        `Não é possível ler o arquivo do mundo: ${path}`,
      ),
    ]);
  }
  let data: unknown;
  try {
    data = parseSpecText(raw, extname(absolute).toLowerCase() === '.json');
  } catch (error) {
    const detail = error instanceof Error ? error.message : '';
    throw new SpecError([
      tr(
        `世界观文件格式错误：${detail}`,
        `The World file could not be parsed: ${detail}`,
        `No se pudo analizar el archivo del mundo: ${detail}`,
        `Não foi possível analisar o arquivo do mundo: ${detail}`,
      ),
    ]);
  }
  if (!isMap(data))
    throw new SpecError([
      tr(
        '世界观文件的顶层必须是键值对象',
        'The top level of the World file must be a key-value map',
        'El nivel superior del archivo del mundo debe ser un mapa de clave-valor',
        'O nível superior do arquivo do mundo deve ser um mapa de chave-valor',
      ),
    ]);
  return worldFromObject(data, absolute);
}

/**
 * The server's checks that need no network, every problem at once; with `limits`, the
 * membership's entry and stat counts too (the server refuses those with 102).
 */
export function validateWorld(content: LorebookContent, limits: CreationLimits | null = null) {
  const problems: string[] = [];
  const field = (label: string, value: string, max: number, count: (v: string) => number) => {
    if (!value.trim())
      problems.push(
        tr(
          `${label} 不能为空`,
          `${label} can't be empty`,
          `${label} no puede quedar en blanco`,
          `${label} não pode ficar em branco`,
        ),
      );
    else if (count(value) > max)
      problems.push(
        tr(
          `${label} 最多 ${max}（现在 ${count(value)}）`,
          `${label} can be at most ${max} (now ${count(value)})`,
          `${label} puede tener como máximo ${max} (ahora ${count(value)})`,
          `${label} pode ter no máximo ${max} (agora ${count(value)})`,
        ),
      );
  };
  const optional = (label: string, value: string, max: number, count: (v: string) => number) => {
    if (value.trim()) field(label, value, max, count);
  };
  field('name', content.name, WORLD_LIMITS.name, runes);
  field('description', content.description, WORLD_LIMITS.description, runes);
  field('core_setting', content.coreSetting, WORLD_LIMITS.coreSetting, weightedLength);
  const maxEntries = Math.min(limits?.maxEntries ?? WORLD_LIMITS.entries, WORLD_LIMITS.entries);
  const maxStats = Math.min(limits?.maxStats ?? WORLD_LIMITS.stats, WORLD_LIMITS.stats);
  if (content.entries.length > maxEntries)
    problems.push(
      tr(
        `条目最多 ${maxEntries} 条（现在 ${content.entries.length}）`,
        `At most ${maxEntries} entries (now ${content.entries.length})`,
        `Como máximo ${maxEntries} entradas (ahora ${content.entries.length})`,
        `No máximo ${maxEntries} entradas (agora ${content.entries.length})`,
      ),
    );
  if (content.stats.length > maxStats)
    problems.push(
      tr(
        `数值最多 ${maxStats} 个（现在 ${content.stats.length}）`,
        `At most ${maxStats} stats (now ${content.stats.length})`,
        `Como máximo ${maxStats} estadísticas (ahora ${content.stats.length})`,
        `No máximo ${maxStats} atributos (agora ${content.stats.length})`,
      ),
    );
  const ids = new Set<string>();
  let pinned = 0;
  content.entries.forEach((entry, index) => {
    const where = `entries[${index}]`;
    if (entry.entryId) {
      if (ids.has(entry.entryId))
        problems.push(
          tr(
            `${where}.id 重复`,
            `${where}.id is repeated`,
            `${where}.id está repetido`,
            `${where}.id está repetido`,
          ),
        );
      ids.add(entry.entryId);
    }
    field(`${where}.title`, entry.title, WORLD_LIMITS.entryTitle, weightedLength);
    field(`${where}.content`, entry.content, WORLD_LIMITS.entryContent, weightedLength);
    if (entry.pinned) pinned += weightedLength(entry.content);
    if (entry.keywords.length > WORLD_LIMITS.keywords)
      problems.push(
        tr(
          `${where}.keywords 最多 ${WORLD_LIMITS.keywords} 个`,
          `${where}.keywords: at most ${WORLD_LIMITS.keywords}`,
          `${where}.keywords: como máximo ${WORLD_LIMITS.keywords}`,
          `${where}.keywords: no máximo ${WORLD_LIMITS.keywords}`,
        ),
      );
    for (const keyword of entry.keywords)
      if (runes(keyword) > WORLD_LIMITS.keyword)
        problems.push(
          tr(
            `${where} 关键词「${keyword}」太长（最多 ${WORLD_LIMITS.keyword}）`,
            `${where} keyword "${keyword}" is too long (at most ${WORLD_LIMITS.keyword})`,
            `${where} la palabra clave "${keyword}" es demasiado larga (como máximo ${WORLD_LIMITS.keyword})`,
            `${where} a palavra-chave "${keyword}" é longa demais (no máximo ${WORLD_LIMITS.keyword})`,
          ),
        );
    if (entry.scope === EntryScope.character)
      field(`${where}.role_name`, entry.roleName, WORLD_LIMITS.roleName, runes);
  });
  if (pinned > WORLD_LIMITS.pinnedTotal)
    problems.push(
      tr(
        `常驻条目合计最多 ${WORLD_LIMITS.pinnedTotal}（现在 ${pinned}）`,
        `Pinned entries can total at most ${WORLD_LIMITS.pinnedTotal} (now ${pinned})`,
        `Las entradas fijadas pueden sumar como máximo ${WORLD_LIMITS.pinnedTotal} (ahora ${pinned})`,
        `As entradas fixadas podem somar no máximo ${WORLD_LIMITS.pinnedTotal} (agora ${pinned})`,
      ),
    );
  const keys = new Set<string>();
  content.stats.forEach((stat, index) => {
    const where = `stats[${index}]`;
    if (stat.statKey) {
      if (keys.has(stat.statKey))
        problems.push(
          tr(
            `${where}.key 重复`,
            `${where}.key is repeated`,
            `${where}.key está repetido`,
            `${where}.key está repetido`,
          ),
        );
      keys.add(stat.statKey);
    }
    field(`${where}.name`, stat.name, WORLD_LIMITS.statName, runes);
    optional(`${where}.unit`, stat.unit, WORLD_LIMITS.statUnit, runes);
    field(`${where}.change_rule`, stat.changeRule, WORLD_LIMITS.changeRule, runes);
    const bound = WORLD_LIMITS.statBound;
    if (stat.min < -bound || stat.max > bound || stat.min >= stat.max)
      problems.push(
        tr(
          `${where} 需要 ${-bound} ≤ min < max ≤ ${bound}`,
          `${where} needs ${-bound} ≤ min < max ≤ ${bound}`,
          `${where} necesita ${-bound} ≤ min < max ≤ ${bound}`,
          `${where} precisa de ${-bound} ≤ min < max ≤ ${bound}`,
        ),
      );
    else if (stat.initial < stat.min || stat.initial > stat.max)
      problems.push(
        tr(
          `${where}.initial 要在 min 和 max 之间`,
          `${where}.initial must be between min and max`,
          `${where}.initial debe estar entre min y max`,
          `${where}.initial deve estar entre min e max`,
        ),
      );
    if (stat.thresholds.length > WORLD_LIMITS.thresholds)
      problems.push(
        tr(
          `${where}.thresholds 最多 ${WORLD_LIMITS.thresholds} 个`,
          `${where}.thresholds: at most ${WORLD_LIMITS.thresholds}`,
          `${where}.thresholds: como máximo ${WORLD_LIMITS.thresholds}`,
          `${where}.thresholds: no máximo ${WORLD_LIMITS.thresholds}`,
        ),
      );
    stat.thresholds.forEach((threshold, at) => {
      field(
        `${where}.thresholds[${at}].consequence`,
        threshold.consequence,
        WORLD_LIMITS.consequence,
        runes,
      );
      if (threshold.value < stat.min || threshold.value > stat.max)
        problems.push(
          tr(
            `${where}.thresholds[${at}].value 要在 min 和 max 之间`,
            `${where}.thresholds[${at}].value must be between min and max`,
            `${where}.thresholds[${at}].value debe estar entre min y max`,
            `${where}.thresholds[${at}].value deve estar entre min e max`,
          ),
        );
    });
  });
  return problems;
}

/** The editable World as a file, IDs included, for an edit round trip (`yomi world export`). */
export function worldToYaml(content: LorebookContent): string {
  const data: Raw = {
    name: content.name,
    description: content.description,
    visibility: content.visibility === 2 ? 'private' : 'public',
  };
  if (content.cover) data.cover = content.cover;
  data.core_setting = content.coreSetting;
  data.entries = content.entries.map((entry) => {
    const item: Raw = {};
    if (entry.entryId) item.id = entry.entryId;
    item.title = entry.title;
    item.content = entry.content;
    item.keywords = entry.keywords;
    if (entry.scope === EntryScope.character) {
      item.scope = 'character';
      item.role_name = entry.roleName;
    }
    if (entry.pinned) item.pinned = true;
    if (entry.hiddenFromPlayer) item.hidden = true;
    return item;
  });
  data.stats = content.stats.map((stat) => {
    const item: Raw = {};
    if (stat.statKey) item.key = stat.statKey;
    item.name = stat.name;
    item.owner = OWNER_NAME[stat.owner] ?? 'player';
    item.min = stat.min;
    item.max = stat.max;
    item.initial = stat.initial;
    if (stat.unit) item.unit = stat.unit;
    item.change_rule = stat.changeRule;
    if (!stat.visibleToPlayer) item.visible = false;
    if (stat.thresholds.length)
      item.thresholds = stat.thresholds.map((threshold) => {
        const line: Raw = {};
        if (threshold.thresholdId) line.id = threshold.thresholdId;
        line.op = OP_SIGN[threshold.op] ?? '>=';
        line.value = threshold.value;
        line.consequence = threshold.consequence;
        return line;
      });
    return item;
  });
  return stringifyYaml(data, { lineWidth: 0 });
}
