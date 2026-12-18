import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { main } from '../src/cli.js';
import { deviceMetadata } from '../src/core/device.js';
import type { Json } from '../src/core/json.js';
import { decodeWorldStatChanged } from '../src/im/thrift.js';
import { encodeWorldStatChanged } from '../src/im/thriftWriter.js';
import { type MockServer, startMockServer } from '../src/mock/server.js';
import { authorizeLikeTheBrowser as authorizeWith } from './helpers/authorize.js';
import { memoryIo } from './helpers/io.js';
import { solidPng } from './helpers/png.js';

/**
 * Worlds end to end against the mock gateway: authoring (`yomi world`), binding a character to
 * one in `create` and `preview`, and the stat changes a preview reply settles.
 */

let mock: MockServer;
let dir: string;
const saved: Record<string, string | undefined> = {};
const example = resolve('examples/character.yaml');

function setEnv(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
}

async function run(args: string[], options: Parameters<typeof memoryIo>[0] = {}) {
  process.exitCode = undefined;
  const terminal = memoryIo(options);
  const code = await main(args, terminal.io);
  return { code: code || Number(process.exitCode ?? 0), out: terminal.out, err: terminal.err };
}

const bodies = (path: string) =>
  mock.state.requests.filter((request) => request.path === path).map((r) => r.body as Json);
const last = (path: string) => bodies(path).at(-1) as Json;

const WORLD = `name: Starbrine Harbour
description: A salt-wind port city.
visibility: public
cover: ./world-cover.png
core_setting: The city floats on brine.
entries:
  - title: The Tide Guild
    content: Keepers of the tide tables.
    keywords: [tide guild]
  - title: Old Pier
    content: Nobody fishes there after dark.
    keywords: old pier
    hidden: true
stats:
  - name: Trust
    owner: per_character
    min: 0
    max: 100
    initial: 20
    change_rule: Rises when promises are kept.
    thresholds:
      - op: '>='
        value: 80
        consequence: Shares the secret routes.
`;

function worldFile(text = WORLD) {
  const folder = mkdtempSync(join(tmpdir(), 'yomi-world-file-'));
  writeFileSync(join(folder, 'world-cover.png'), solidPng(360, 720, [20, 60, 90]));
  const path = join(folder, 'world.yaml');
  writeFileSync(path, text);
  return path;
}

function characterFile(world: string, extra = '') {
  const source = readFileSync(example, 'utf8')
    .replace('./cover.png', resolve('examples/cover.png'))
    .replace('./avatar.png', resolve('examples/avatar.png'));
  const folder = mkdtempSync(join(tmpdir(), 'yomi-world-character-'));
  const path = join(folder, 'character.yaml');
  writeFileSync(path, `${source}\n${world}\n${extra}`);
  return path;
}

async function createWorld(text = WORLD) {
  const result = await run(['world', 'create', '-f', worldFile(text)]);
  expect(result.code, result.err + result.out).toBe(0);
  return result.out.match(/已创建世界观 (\d+)/)?.[1] ?? '';
}

beforeAll(async () => {
  mock = await startMockServer();
  dir = mkdtempSync(join(tmpdir(), 'yomi-cli-world-'));
  setEnv({
    YOMI_API_ORIGIN: mock.origin,
    YOMI_WEB_ORIGIN: mock.origin,
    YOMI_CONFIG_DIR: dir,
    YOMI_CREDENTIAL_STORE: 'file',
    YOMI_LANG: 'zh-Hans',
    NO_COLOR: '1',
  });
  const terminal = memoryIo();
  const pending = main(['login', '--no-browser', '--timeout', '20'], terminal.io);
  const [url] = await terminal.waitFor(/http:\/\/127\.0\.0\.1:\d+\/cli\/auth#\S+/);
  await authorizeWith(mock, url);
  expect(await pending).toBe(0);
});

beforeEach(() => {
  mock.world.worlds.clear();
  mock.world.progress.clear();
  Object.assign(mock.world.limits, { tier: 'free', maxLorebooks: 2, maxEntries: 30, maxStats: 3 });
});

afterAll(async () => {
  await mock.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('the World client gate', () => {
  it('says 2030000 like the 2.3.0 app and the web, so the servers let the CLI use Worlds', () => {
    expect(deviceMetadata('idfv', {}).version_code).toBe('2030000');
    expect(deviceMetadata('idfv', {}).os).toBe('3');
  });

  it('reads a World stat push as the app does (scope only)', () => {
    const bytes = encodeWorldStatChanged({ cid: '11', entityId: '7', createdAt: 1 });
    expect(decodeWorldStatChanged(bytes)).toEqual({ cid: '11', entityId: '7' });
    expect(() =>
      decodeWorldStatChanged(encodeWorldStatChanged({ cid: '1', entityId: '7', entityType: 2 })),
    ).toThrow();
  });
});

describe('yomi world', () => {
  it('writes a template that passes its own check', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'yomi-world-init-'));
    const path = join(folder, 'world.yaml');
    expect((await run(['world', 'init', path])).code).toBe(0);
    const checked = await run(['world', 'check', '-f', path]);
    expect(checked.code, checked.err).toBe(0);
    expect(checked.out).toContain('本地检查通过');
  });

  it('refuses a file against the server rules, every problem at once', async () => {
    const result = await run([
      'world',
      'check',
      '-f',
      worldFile(WORLD.replace('min: 0', 'min: 200').replace('name: Trust', 'name: ""')),
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain('stats[0].name 不能为空');
    expect(result.err).toContain('min < max');
  });

  it('creates a World with its cover uploaded, then lists and shows it', async () => {
    const id = await createWorld();
    expect(id).toMatch(/^\d+$/);
    const body = last('lorebook/create');
    const content = body.content as Json;
    expect((content.cover as Json).upload_id).toBeDefined();
    expect(content.visibility).toBe(1);
    expect((content.entries as Json[])[1].hidden_from_player).toBe(true);
    expect((content.entries as Json[])[1].keywords).toEqual(['old pier']);
    expect((content.stats as Json[])[0]).toMatchObject({ owner: 2, initial: 20 });
    const listed = await run(['world', 'list']);
    expect(listed.out).toContain('Starbrine Harbour');
    expect(listed.out).toContain('已建 1/2 个');
    const shown = await run(['world', 'show', id]);
    expect(shown.out).toContain('核心设定');
    expect(shown.out).toContain('The Tide Guild');
    expect(shown.out).toMatch(/Trust .*\[s_\w+\] 每个角色各一份/);
  });

  it('stops before sending when every World slot is taken; only a free user hears about Premium', async () => {
    await createWorld();
    await createWorld(WORLD.replace('Starbrine Harbour', 'Second'));
    const sent = bodies('lorebook/create').length;
    const third = worldFile(WORLD.replace('Starbrine', 'Third'));
    const full = await run(['world', 'create', '-f', third]);
    expect(full.code).toBe(1);
    expect(full.err).toContain('世界观数量已达上限');
    expect(full.out).toContain('开通 Premium 请在 Yomi App 或网页上操作');
    expect(bodies('lorebook/create')).toHaveLength(sent);
    // A server that counts differently answers 101; its quota_dialog is not shown.
    mock.world.advertiseUnlimited = true;
    try {
      const refused = await run(['world', 'create', '-f', third]);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain('世界观数量已达上限');
      expect(refused.out).toContain('开通 Premium 请在 Yomi App 或网页上操作');
      expect(refused.out + refused.err).not.toMatch(/Mock (quota )?dialog|Mock button/);

      // A Premium user at their own limit is not told to get Premium.
      mock.world.limits.tier = 'plus';
      const premium = await run(['world', 'create', '-f', third, '--lang', 'en']);
      expect(premium.code).toBe(1);
      expect(premium.err).toContain('You have made as many Worlds as your plan allows');
      expect(premium.out).toContain('Plan: Premium');
      expect(premium.out + premium.err).not.toContain('Get Premium');
      expect(premium.out + premium.err).not.toMatch(/Mock (quota )?dialog|Mock button/);
    } finally {
      mock.world.advertiseUnlimited = false;
    }
    // The local refusal (get_limits says full) follows the same rule.
    const premiumFull = await run(['world', 'create', '-f', third, '--lang', 'en']);
    expect(premiumFull.err).toContain('You have made as many Worlds as your plan allows.');
    expect(premiumFull.out).not.toContain('Get Premium');
    mock.world.limits.tier = 'free';
    const freeAgain = await run(['world', 'create', '-f', third, '--lang', 'en']);
    expect(freeAgain.out).toContain('Get Premium in the Yomi app or on the web.');
  });

  it('keeps entry and stat ids through export and edit, and confirms going private', async () => {
    const id = await createWorld();
    const exported = await run(['world', 'export', id]);
    expect(exported.out).toMatch(/id: e_\w+/);
    expect(exported.out).toMatch(/key: s_\w+/);
    const path = worldFile(exported.out.replace('visibility: public', 'visibility: private'));
    mock.world.worlds.get(id)!.affected = 2;
    const refused = await run(['world', 'edit', id, '-f', path]);
    // Going private through edit needs no confirm on the server (only set_visibility asks).
    expect(refused.code, refused.err).toBe(0);
    const content = last('lorebook/update').content as Json;
    expect((content.entries as Json[])[0].entry_id).toMatch(/^e_/);
    expect((content.stats as Json[])[0].stat_key).toMatch(/^s_/);
    expect(((content.stats as Json[])[0].thresholds as Json[])[0].threshold_id).toMatch(/^t_/);
    expect((content.cover as Json).upload_id).toBeDefined();
    expect(last('lorebook/update').expected_version).toBe(1);
  });

  it('asks before making a World private that others use', async () => {
    const id = await createWorld();
    mock.world.worlds.get(id)!.affected = 3;
    const declined = await run(['world', 'visibility', id, 'private']);
    expect(declined.code).toBe(1);
    expect(declined.err).toContain('3 个公开作品');
    const confirmed = await run(['world', 'visibility', id, 'private', '--confirm-private']);
    expect(confirmed.code, confirmed.err).toBe(0);
    expect(confirmed.out).toContain('现在是私密的');
    expect(last('lorebook/set_visibility').confirm).toBe(true);
  });

  it('refuses entries and stats over the plan limits before sending', async () => {
    mock.world.limits.maxStats = 0;
    const result = await run(['world', 'create', '-f', worldFile()]);
    expect(result.code).toBe(1);
    expect(result.err).toContain('数值最多 0 个');
    expect(result.out + result.err).not.toContain('Premium 请');
  });
});

describe('a character in a World', () => {
  it('leaves lorebook_id out without a World (0 would mean: keep the current binding)', async () => {
    const result = await run([
      'create',
      '-f',
      characterFile(''),
      '--accept-declaration',
      '--dry-run',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.out).not.toContain('lorebook_id');
    expect(result.out).not.toContain('allow_own_persona');

    const created = await run(['create', '-f', characterFile(''), '--accept-declaration', '--new']);
    expect(created.code, created.err).toBe(0);
    const content = last('npc/create_ugc_character').content as Json;
    expect(content).not.toHaveProperty('lorebook_id');
    expect(content).not.toHaveProperty('stat_overrides');
    expect(content).not.toHaveProperty('personas');
  });

  it('binds a World with roles and starting values, switches it or leaves it out from the command line', async () => {
    const id = await createWorld();
    const key = String((mock.world.worlds.get(id)!.content.stats as Json[])[0].stat_key);
    const bound = characterFile(
      `world:\n  id: ${id}\n  stat_overrides: { ${key}: 60 }\n  allow_own_persona: false\n  personas:\n    - identity: Harbour pilot\n      default: true`,
    );
    const created = await run(['create', '-f', bound, '--accept-declaration']);
    expect(created.code, created.err + created.out).toBe(0);
    expect(created.out).toContain(`世界观：${id}`);
    expect(created.out).toContain('Trust 初始值：60');
    const content = last('npc/create_ugc_character').content as Json;
    expect(String(content.lorebook_id)).toBe(id);
    expect(content.stat_overrides).toEqual([{ stat_key: key, initial: 60 }]);
    expect(content.allow_own_persona).toBe(false);
    expect((content.personas as Json[])[0]).toMatchObject({
      identity: 'Harbour pilot',
      is_default: true,
    });

    const other = await createWorld(WORLD.replace('Starbrine Harbour', 'Other'));
    const switched = await run([
      'create',
      '-f',
      bound,
      '--world',
      other,
      '--accept-declaration',
      '--new',
    ]);
    expect(switched.code, switched.err).toBe(0);
    const moved = last('npc/create_ugc_character').content as Json;
    expect(String(moved.lorebook_id)).toBe(other);
    expect(moved.stat_overrides).toBeUndefined();
    expect((moved.personas as Json[]).length).toBe(1);

    const unbound = await run([
      'create',
      '-f',
      bound,
      '--world',
      'none',
      '--accept-declaration',
      '--dry-run',
    ]);
    expect(unbound.code, unbound.err).toBe(0);
    expect(unbound.out).not.toContain('lorebook_id');
    expect(unbound.out).not.toContain('personas');
  });

  it("shows the server's message for a 105 on save, and does not resend the refused request", async () => {
    const id = await createWorld();
    const bound = characterFile(`world: ${id}`);
    mock.world.gateWorks = true;
    try {
      const refused = await run(['create', '-f', bound, '--accept-declaration']);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain('提交失败（1505011051）');
      expect(refused.out).toContain('Update the app to edit this work');
    } finally {
      mock.world.gateWorks = false;
    }
    const sent = bodies('npc/create_ugc_character');
    const again = await run(['create', '-f', bound, '--accept-declaration']);
    expect(again.code, again.err).toBe(0);
    const resent = bodies('npc/create_ugc_character');
    expect(resent).toHaveLength(sent.length + 1);
    expect(resent.at(-1)!.client_request_id).not.toBe(sent.at(-1)!.client_request_id);
  });

  it('checks starting values against the World before anything is uploaded', async () => {
    const id = await createWorld();
    const result = await run([
      'create',
      '-f',
      characterFile(`world:\n  id: ${id}\n  stat_overrides: { s_nope: 5 }`),
      '--accept-declaration',
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain('世界观里没有这个数值');
  });

  it('says why an unusable World refuses the binding', async () => {
    const result = await run([
      'create',
      '-f',
      characterFile('world: 4242424242'),
      '--accept-declaration',
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain('现在不能绑定');
  });

  it('previews in the World: the banner, then the stat a reply settles', async () => {
    const id = await createWorld();
    const result = await run([
      'preview',
      '-f',
      characterFile(`world: ${id}`),
      '--accept-declaration',
      '-m',
      '你好',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.out).toContain(`世界观：${id}（2 个条目、1 个数值）`);
    expect(result.out).toContain('起始数值：Trust 20');
    expect(result.out).toContain('◆ Trust 20 → 25（她更信任你了一点。）');
    const character = last('ugc/prepare_ugc_preview').character as Json;
    expect(String((character.content as Json).lorebook_id)).toBe(id);
  });
});

describe('World binding safety', () => {
  // The CLI reports version code 2030000, so the servers treat it as a client that understands World
  // bindings. Updating a work replaces its content on the server, so an edit could lose a World's
  // stat overrides and preset personas. The CLI only creates works (create, preview prepare): bound,
  // they send the whole binding; unbound, they leave lorebook_id out (0 means the same: keep the
  // current binding; unbinding is its own API, not called by the CLI). If an update path is ever
  // added, it must read the current binding and send it back unchanged — with a round-trip test —
  // before this guard is relaxed.
  it('never calls an endpoint that edits an existing character or group chat', () => {
    const root = fileURLToPath(new URL('../src', import.meta.url));
    const files = (readdirSync(root, { recursive: true }) as string[]).filter(
      (file) => file.endsWith('.ts') && !file.startsWith('mock'),
    );
    const edits =
      /['`](?:npc|ugc|group_chat)\/[a-z_/]*(?:update|edit|modify|save)[a-z_/]*['`]|['`]group_chat\//;
    const offenders = files.filter((file) => edits.test(readFileSync(join(root, file), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
