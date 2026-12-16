import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

import { UsageError } from '../core/env.js';
import { tr } from '../core/i18n.js';
import { confirm, type Io, paint, say, warn } from '../core/ui.js';
import { UgcFailure } from '../ugc/api.js';
import { SpecError } from '../ugc/spec.js';
import {
  type CreationLimits,
  createLorebook,
  EDIT_CLIENT_UPGRADE_REQUIRED,
  EntryScope,
  getEditableLorebook,
  getLimits,
  getLorebook,
  limitsFull,
  ListSource,
  listLorebooks,
  listMyLorebooks,
  LOREBOOK_MEMBER_QUOTA_EXCEEDED,
  LOREBOOK_MEMBERSHIP_UNAVAILABLE,
  LOREBOOK_QUOTA_EXCEEDED,
  LOREBOOK_UNAVAILABLE,
  type LorebookBrief,
  type LorebookContent,
  type LorebookVersion,
  refusalDetail,
  setLorebookVisibility,
  StatOwner,
  updateLorebook,
} from '../world/api.js';
import { loadWorldFile, OP_SIGN, validateWorld, worldToYaml } from '../world/file.js';
import { loadImage } from '../ugc/imageFile.js';
import { prepareImage } from '../ugc/upload.js';
import { type Context, localState, requireSignIn } from './context.js';
import { confirmProduction } from './declaration.js';

/**
 * `yomi world`: the app's World pages in a terminal. Worlds are written as files (`yomi world
 * init` / `export`), checked offline against the server's rules and the membership's limits, and
 * created or replaced whole, as the app's World editor saves them.
 */

export type WorldOptions = {
  file: string;
  out: string;
  source: 'mine' | 'public' | 'favorited';
  query: string;
  json: boolean;
  dryRun: boolean;
  force: boolean;
  confirmPrivate: boolean;
  confirmProd: boolean;
};

const reviewLabel = (state: number) =>
  state === 1
    ? tr('审核中', 'in review', 'en revisión', 'em revisão')
    : state === 2
      ? tr('已通过', 'approved', 'aprobado', 'aprovado')
      : state === 3
        ? tr('未通过', 'not approved', 'no aprobado', 'não aprovado')
        : '';

const visibilityLabel = (visibility: number) =>
  visibility === 2
    ? tr('私密', 'private', 'privado', 'privado')
    : tr('公开', 'public', 'público', 'público');

const ownerLabel = (owner: number) =>
  owner === StatOwner.perCharacter
    ? tr('每个角色各一份', 'per character', 'por personaje', 'por personagem')
    : owner === StatOwner.world
      ? tr('世界', 'world', 'mundo', 'mundo')
      : tr('玩家', 'player', 'jugador', 'jogador');

function limitsLine(limits: CreationLimits) {
  const tier =
    limits.membershipTier === 'plus'
      ? 'Premium'
      : limits.membershipTier === 'free'
        ? tr('免费', 'Free', 'Gratis', 'Grátis')
        : tr('未知', 'unknown', 'desconocido', 'desconhecido');
  const count =
    limits.maxLorebooks < 0
      ? tr(
          `已建 ${limits.usedLorebooks} 个（不限）`,
          `${limits.usedLorebooks} made (no limit)`,
          `${limits.usedLorebooks} creados (sin límite)`,
          `${limits.usedLorebooks} criados (sem limite)`,
        )
      : tr(
          `已建 ${limits.usedLorebooks}/${limits.maxLorebooks} 个`,
          `${limits.usedLorebooks} of ${limits.maxLorebooks} made`,
          `${limits.usedLorebooks} de ${limits.maxLorebooks} creados`,
          `${limits.usedLorebooks} de ${limits.maxLorebooks} criados`,
        );
  return tr(
    `方案：${tier}${limits.isTrial ? '（试用）' : ''}　世界观：${count}　每个最多 ${limits.maxEntries} 个条目、${limits.maxStats} 个数值`,
    `Plan: ${tier}${limits.isTrial ? ' (trial)' : ''}  Worlds: ${count}  Each: up to ${limits.maxEntries} entries, ${limits.maxStats} stats`,
    `Plan: ${tier}${limits.isTrial ? ' (prueba)' : ''}  Mundos: ${count}  Cada uno: hasta ${limits.maxEntries} entradas, ${limits.maxStats} estadísticas`,
    `Plano: ${tier}${limits.isTrial ? ' (teste)' : ''}  Mundos: ${count}  Cada um: até ${limits.maxEntries} entradas, ${limits.maxStats} atributos`,
  );
}

function briefLine(io: Io, brief: LorebookBrief) {
  const facts = [
    visibilityLabel(brief.visibility),
    reviewLabel(brief.reviewState),
    tr(
      `${brief.entryCount} 个条目`,
      `${brief.entryCount} entries`,
      `${brief.entryCount} entradas`,
      `${brief.entryCount} entradas`,
    ),
    tr(
      `${brief.statCount} 个数值`,
      `${brief.statCount} stats`,
      `${brief.statCount} estadísticas`,
      `${brief.statCount} atributos`,
    ),
    tr(
      `${brief.characterCount + brief.groupCount} 个作品在用`,
      `used by ${brief.characterCount + brief.groupCount} works`,
      `usado por ${brief.characterCount + brief.groupCount} obras`,
      `usado por ${brief.characterCount + brief.groupCount} obras`,
    ),
  ].filter(Boolean);
  if (!brief.selectable)
    facts.push(
      tr(
        `不可绑定（${brief.unselectableReason || '—'}）`,
        `can't be bound (${brief.unselectableReason || '—'})`,
        `no se puede vincular (${brief.unselectableReason || '—'})`,
        `não pode ser vinculado (${brief.unselectableReason || '—'})`,
      ),
    );
  say(
    io,
    `${paint(io, 'bold', brief.lorebookId)}  ${brief.name}  ${paint(io, 'dim', facts.join(' · '))}`,
  );
}

/** The Premium hint, for a free user who has made as many Worlds as the free plan allows. */
function getPremium() {
  return tr(
    '开通 Premium 请在 Yomi App 或网页上操作。',
    'Get Premium in the Yomi app or on the web.',
    'Obtén Premium en la app de Yomi o en la web.',
    'Assine o Premium no app Yomi ou na web.',
  );
}

/**
 * Says what a World refusal means, in the CLI's own words: the server's `quota_dialog` is not
 * shown (it is being retired, and its copy predates the Premium name). The Premium hint goes only
 * to a free user over the World count; `known` is what `get_limits` said before the call.
 */
export function explainWorldFailure(
  io: Io,
  error: UgcFailure,
  known: CreationLimits | null = null,
): boolean {
  const detail = refusalDetail(error);
  const lines: Record<string, string> = {
    [LOREBOOK_QUOTA_EXCEEDED]: tr(
      '世界观数量已达上限',
      'You have made as many Worlds as your plan allows',
      'Ya creaste tantos mundos como permite tu plan',
      'Você já criou tantos mundos quanto seu plano permite',
    ),
    [LOREBOOK_MEMBER_QUOTA_EXCEEDED]: tr(
      '条目或数值个数超过上限',
      'More entries or stats than your plan allows',
      'Más entradas o estadísticas de las que permite tu plan',
      'Mais entradas ou atributos do que seu plano permite',
    ),
    [LOREBOOK_MEMBERSHIP_UNAVAILABLE]: tr(
      '暂时查不到 Premium 状态，请稍后再试',
      "Your Premium status can't be checked right now; try again later",
      'No se puede comprobar tu estado de Premium ahora; inténtalo más tarde',
      'Não é possível verificar seu status Premium agora; tente mais tarde',
    ),
    [LOREBOOK_UNAVAILABLE]: tr(
      '这个世界观不存在、不是你的，或已不可用',
      "This World doesn't exist, isn't yours, or is no longer available",
      'Este mundo no existe, no es tuyo o ya no está disponible',
      'Este mundo não existe, não é seu ou não está mais disponível',
    ),
    [EDIT_CLIENT_UPGRADE_REQUIRED]: tr(
      '服务端认为这个客户端太旧，不能编辑带世界观的作品；请升级 yomi',
      'The server takes this client for one too old to edit works with a World; update yomi',
      'El servidor considera este cliente demasiado antiguo para editar obras con un mundo; actualiza yomi',
      'O servidor considera este cliente antigo demais para editar obras com um mundo; atualize o yomi',
    ),
    '409': tr(
      '世界观已在别处被修改，请重新导出后再改',
      'The World changed elsewhere; export it again and redo your edit',
      'El mundo cambió en otro lugar; vuelve a exportarlo y repite tu edición',
      'O mundo foi alterado em outro lugar; exporte-o de novo e refaça a edição',
    ),
  };
  const line = lines[error.code];
  if (!line) return false;
  process.exitCode = 1;
  warn(io, line);
  if (detail.limits) say(io, paint(io, 'dim', limitsLine(detail.limits)));
  const tier = (detail.limits ?? known)?.membershipTier;
  if (error.code === LOREBOOK_QUOTA_EXCEEDED && tier === 'free')
    say(io, paint(io, 'dim', getPremium()));
  return true;
}

function requireId(id: string) {
  if (!/^[1-9][0-9]{0,18}$/.test(id))
    throw new UsageError(
      tr(
        `需要世界观 ID（yomi world list 查看），收到：${id || '（空）'}`,
        `A World ID is needed (see yomi world list); got: ${id || '(nothing)'}`,
        `Se necesita un ID de mundo (consulta yomi world list); recibido: ${id || '(nada)'}`,
        `É preciso um ID de mundo (veja yomi world list); recebido: ${id || '(nada)'}`,
      ),
    );
  return id;
}

function requireFile(options: WorldOptions) {
  if (!options.file)
    throw new UsageError(
      tr(
        '需要世界观文件：-f world.yaml（yomi world init 生成模板）',
        'A World file is needed: -f world.yaml (yomi world init writes a template)',
        'Se necesita un archivo del mundo: -f world.yaml (yomi world init escribe una plantilla)',
        'É preciso um arquivo do mundo: -f world.yaml (yomi world init grava um template)',
      ),
    );
  return loadWorldFile(options.file);
}

/** A cover given as a file: checked (2:3) and uploaded for review, as the app's World editor. */
async function resolveCover(context: Context, content: LorebookContent) {
  if (!content.coverFile) return;
  const label = tr('世界观封面', 'World cover', 'portada del mundo', 'capa do mundo');
  const image = loadImage(content.coverFile, 'worldCover');
  say(
    context.io,
    paint(
      context.io,
      'dim',
      tr(
        `上传并审核${label}（${image.width}×${image.height}）…`,
        `Uploading the ${label} (${image.width}×${image.height}) for review…`,
        `Subiendo la ${label} (${image.width}×${image.height}) para su revisión…`,
        `Enviando a ${label} (${image.width}×${image.height}) para revisão…`,
      ),
    ),
  );
  const receipt = await prepareImage(
    context.gateway,
    localState(context),
    image,
    'cover',
    label,
    context.fetch,
  );
  content.cover = { upload_id: receipt.uploadId };
}

function checked(content: LorebookContent, limits: CreationLimits | null) {
  const problems = validateWorld(content, limits);
  if (problems.length) throw new SpecError(problems);
}

function printWorld(io: Io, version: LorebookVersion) {
  const content = version.content;
  say(io, paint(io, 'bold', `${content.name}  (${version.lorebookId})`));
  say(
    io,
    paint(
      io,
      'dim',
      [
        visibilityLabel(content.visibility),
        reviewLabel(version.reviewState),
        tr(
          `版本 ${version.version}`,
          `version ${version.version}`,
          `versión ${version.version}`,
          `versão ${version.version}`,
        ),
        tr(
          `${version.characterCount} 个角色、${version.groupCount} 个群聊在用`,
          `used by ${version.characterCount} characters, ${version.groupCount} group chats`,
          `usado por ${version.characterCount} personajes, ${version.groupCount} chats grupales`,
          `usado por ${version.characterCount} personagens, ${version.groupCount} chats em grupo`,
        ),
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  );
  if (version.disposed)
    warn(
      io,
      tr(
        '这个世界观已被下架',
        'This World was taken down',
        'Este mundo fue retirado',
        'Este mundo foi removido',
      ),
    );
  if (version.reviewState === 3 && version.reasonCode)
    say(
      io,
      tr(
        `未通过原因：${version.reasonCode}`,
        `Not approved: ${version.reasonCode}`,
        `No aprobado: ${version.reasonCode}`,
        `Não aprovado: ${version.reasonCode}`,
      ),
    );
  say(io, content.description);
  say(io);
  say(
    io,
    paint(io, 'bold', tr('核心设定', 'Core setting', 'Ambientación central', 'Cenário central')),
  );
  say(io, content.coreSetting);
  say(io);
  say(
    io,
    paint(
      io,
      'bold',
      tr(
        `条目（${content.entries.length}）`,
        `Entries (${content.entries.length})`,
        `Entradas (${content.entries.length})`,
        `Entradas (${content.entries.length})`,
      ),
    ),
  );
  for (const entry of content.entries) {
    const marks = [
      entry.pinned ? tr('常驻', 'pinned', 'fijada', 'fixada') : '',
      entry.hiddenFromPlayer
        ? tr('对玩家隐藏', 'hidden from players', 'oculta a los jugadores', 'oculta dos jogadores')
        : '',
      entry.scope === EntryScope.character
        ? tr(
            `角色：${entry.roleName}`,
            `character: ${entry.roleName}`,
            `personaje: ${entry.roleName}`,
            `personagem: ${entry.roleName}`,
          )
        : '',
      entry.keywords.length ? entry.keywords.join(', ') : '',
    ].filter(Boolean);
    say(io, `- ${entry.title}  ${paint(io, 'dim', `[${entry.entryId}] ${marks.join(' · ')}`)}`);
  }
  say(io);
  say(
    io,
    paint(
      io,
      'bold',
      tr(
        `数值（${content.stats.length}）`,
        `Stats (${content.stats.length})`,
        `Estadísticas (${content.stats.length})`,
        `Atributos (${content.stats.length})`,
      ),
    ),
  );
  for (const stat of content.stats) {
    say(
      io,
      `- ${stat.name}  ${paint(io, 'dim', `[${stat.statKey}] ${ownerLabel(stat.owner)} · ${stat.min}–${stat.max}${stat.unit} · ${tr('初始', 'starts at', 'empieza en', 'começa em')} ${stat.initial}${stat.visibleToPlayer ? '' : ' · ' + tr('玩家不可见', 'hidden', 'oculta', 'oculto')}`)}`,
    );
    for (const threshold of stat.thresholds)
      say(
        io,
        paint(
          io,
          'dim',
          `    ${OP_SIGN[threshold.op] ?? '>='} ${threshold.value}: ${threshold.consequence}`,
        ),
      );
  }
  if (version.limits) {
    say(io);
    say(io, paint(io, 'dim', limitsLine(version.limits)));
  }
}

async function list(context: Context, options: WorldOptions) {
  const { io, gateway } = context;
  if (options.source === 'mine' && !options.query) {
    const page = await listMyLorebooks(gateway);
    if (options.json) return say(io, JSON.stringify(page, null, 2));
    if (page.limits) say(io, paint(io, 'dim', limitsLine(page.limits)));
    if (!page.lorebooks.length)
      return say(
        io,
        tr(
          '还没有世界观。yomi world init 生成模板，再 yomi world create -f。',
          'No Worlds yet. yomi world init writes a template; then yomi world create -f.',
          'Aún no hay mundos. yomi world init escribe una plantilla; luego yomi world create -f.',
          'Ainda não há mundos. yomi world init grava um template; depois yomi world create -f.',
        ),
      );
    page.lorebooks.forEach((brief) => briefLine(io, brief));
    return;
  }
  const source = ListSource[options.source];
  const page = await listLorebooks(gateway, source, options.query);
  if (options.json) return say(io, JSON.stringify(page, null, 2));
  if (!page.lorebooks.length)
    return say(
      io,
      tr(
        '没有找到世界观。',
        'No Worlds found.',
        'No se encontraron mundos.',
        'Nenhum mundo encontrado.',
      ),
    );
  page.lorebooks.forEach((brief) => briefLine(io, brief));
}

async function show(context: Context, id: string, options: WorldOptions) {
  const { io, gateway } = context;
  // The owner sees the whole submitted version; anyone else the published World's public part.
  try {
    const version = await getEditableLorebook(gateway, id);
    if (options.json) return say(io, JSON.stringify(version, null, 2));
    return printWorld(io, version);
  } catch (error) {
    if (!(error instanceof UgcFailure) || error.code === 'NETWORK') throw error;
  }
  const view = await getLorebook(gateway, id);
  if (options.json) return say(io, JSON.stringify(view, null, 2));
  const brief = view.brief;
  say(io, paint(io, 'bold', `${brief.name}  (${brief.lorebookId})`));
  if (brief.authorName) say(io, paint(io, 'dim', `@${brief.authorName}`));
  say(io, brief.description);
  say(io);
  for (const entry of view.publicEntries) {
    say(io, paint(io, 'bold', `- ${entry.title}`));
    say(io, `  ${entry.content.replace(/\n/g, '\n  ')}`);
  }
  if (view.hiddenEntryCount)
    say(
      io,
      paint(
        io,
        'dim',
        tr(
          `另有 ${view.hiddenEntryCount} 个隐藏条目`,
          `${view.hiddenEntryCount} more entries are hidden`,
          `${view.hiddenEntryCount} entradas más están ocultas`,
          `${view.hiddenEntryCount} entradas a mais estão ocultas`,
        ),
      ),
    );
  say(
    io,
    paint(
      io,
      'dim',
      tr(
        `${brief.statCount} 个数值、${brief.characterCount + brief.groupCount} 个作品在用`,
        `${brief.statCount} stats, used by ${brief.characterCount + brief.groupCount} works`,
        `${brief.statCount} estadísticas, usado por ${brief.characterCount + brief.groupCount} obras`,
        `${brief.statCount} atributos, usado por ${brief.characterCount + brief.groupCount} obras`,
      ),
    ),
  );
}

/** The same file content is the same request: a retry after a lost answer creates nothing twice. */
const requestIdFor = (scope: string, content: LorebookContent) =>
  `cli_world_${createHash('sha256')
    .update(scope + JSON.stringify(content))
    .digest('hex')
    .slice(0, 32)}`;

async function create(context: Context, options: WorldOptions) {
  const { io, gateway } = context;
  const content = requireFile(options);
  checked(content, null);
  if (!content.cover && !content.coverFile)
    throw new SpecError([
      tr(
        '缺少封面 cover（2:3 图片，App 用 720×1080）',
        'Missing cover (a 2:3 image; the app uses 720×1080)',
        'Falta la portada cover (una imagen 2:3; la app usa 720×1080)',
        'Falta a capa cover (uma imagem 2:3; o app usa 720×1080)',
      ),
    ]);
  if (content.coverFile) loadImage(content.coverFile, 'worldCover');
  if (options.dryRun) {
    say(
      io,
      paint(
        io,
        'green',
        tr(
          `✓ ${content.name}：本地检查通过（--dry-run，未提交）`,
          `✓ ${content.name}: local checks passed (--dry-run; nothing submitted)`,
          `✓ ${content.name}: comprobaciones locales superadas (--dry-run; no se envió nada)`,
          `✓ ${content.name}: verificações locais aprovadas (--dry-run; nada enviado)`,
        ),
      ),
    );
    return;
  }
  requireSignIn(context);
  const limits = await getLimits(gateway);
  if (limits) {
    say(io, paint(io, 'dim', limitsLine(limits)));
    if (limitsFull(limits)) {
      process.exitCode = 1;
      warn(
        io,
        tr(
          '世界观数量已达上限，不能再建。',
          'You have made as many Worlds as your plan allows.',
          'Ya creaste tantos mundos como permite tu plan.',
          'Você já criou tantos mundos quanto seu plano permite.',
        ),
      );
      if (limits.membershipTier === 'free') say(io, paint(io, 'dim', getPremium()));
      return;
    }
    checked(content, limits);
  }
  if (
    !(await confirmProduction(
      context,
      tr('创建一个世界观', 'create a World', 'crear un mundo', 'criar um mundo'),
      options.confirmProd,
    ))
  ) {
    process.exitCode = 1;
    return;
  }
  await resolveCover(context, content);
  try {
    const saved = await createLorebook(gateway, content, requestIdFor('create', content));
    const version = saved.lorebook;
    say(
      io,
      paint(
        io,
        'green',
        tr(
          `✓ 已创建世界观 ${version?.lorebookId ?? ''}`,
          `✓ Created World ${version?.lorebookId ?? ''}`,
          `✓ Mundo creado: ${version?.lorebookId ?? ''}`,
          `✓ Mundo criado: ${version?.lorebookId ?? ''}`,
        ),
      ),
    );
    if (version) {
      say(
        io,
        tr(
          `状态：${reviewLabel(version.reviewState) || '—'}`,
          `Status: ${reviewLabel(version.reviewState) || '—'}`,
          `Estado: ${reviewLabel(version.reviewState) || '—'}`,
          `Status: ${reviewLabel(version.reviewState) || '—'}`,
        ),
      );
      say(
        io,
        paint(
          io,
          'dim',
          tr(
            `审核通过后才能被角色绑定。在角色文件里写 world: ${version.lorebookId} 即可绑定。`,
            `Characters can bind it once it passes review: put world: ${version.lorebookId} in a character file.`,
            `Los personajes pueden vincularlo cuando pase la revisión: pon world: ${version.lorebookId} en un archivo de personaje.`,
            `Personagens podem vinculá-lo quando passar na revisão: coloque world: ${version.lorebookId} num arquivo de personagem.`,
          ),
        ),
      );
    }
  } catch (error) {
    if (error instanceof UgcFailure && explainWorldFailure(io, error, limits)) return;
    throw error;
  }
}

async function exportWorld(context: Context, id: string, options: WorldOptions) {
  const { io, gateway } = context;
  const version = await getEditableLorebook(gateway, id);
  const text =
    `# World ${version.lorebookId}, version ${version.version}: yomi world edit ${version.lorebookId} -f <this file>\n` +
    `# Keep each id / key: the server keeps the entry, and chats keep the stat's value.\n` +
    worldToYaml(version.content);
  if (!options.out) return void io.stdout.write(text);
  if (existsSync(options.out) && !options.force)
    throw new UsageError(
      tr(
        `${options.out} 已存在；加 --force 覆盖`,
        `${options.out} already exists; add --force to overwrite it`,
        `${options.out} ya existe; agrega --force para sobrescribirlo`,
        `${options.out} já existe; adicione --force para sobrescrevê-lo`,
      ),
    );
  writeFileSync(options.out, text);
  say(
    io,
    tr(
      `已写入 ${options.out}`,
      `Wrote ${options.out}`,
      `Se escribió ${options.out}`,
      `${options.out} foi gravado`,
    ),
  );
}

/** Going private while others' public works use it: the server asks for a confirm with the count. */
async function confirmPrivate(context: Context, affected: number, flag: boolean) {
  const { io } = context;
  warn(
    io,
    tr(
      `改成私密后，其他人正在使用它的 ${affected} 个公开作品会失去这个世界观。`,
      `Made private, it stops working for ${affected} public works of other people that use it.`,
      `Al hacerlo privado, deja de funcionar en ${affected} obras públicas de otras personas que lo usan.`,
      `Tornado privado, ele deixa de funcionar em ${affected} obras públicas de outras pessoas que o usam.`,
    ),
  );
  if (flag) return true;
  if (!io.interactive) {
    warn(
      io,
      tr(
        '非交互运行时请加 --confirm-private。',
        'When running non-interactively, add --confirm-private.',
        'Al ejecutar sin interacción, agrega --confirm-private.',
        'Ao executar de forma não interativa, adicione --confirm-private.',
      ),
    );
    return false;
  }
  return confirm(
    io,
    tr(
      '仍然改成私密？(y/N) ',
      'Make it private anyway? (y/N) ',
      '¿Hacerlo privado de todos modos? (y/N) ',
      'Tornar privado mesmo assim? (y/N) ',
    ),
  );
}

async function edit(context: Context, id: string, options: WorldOptions) {
  const { io, gateway } = context;
  const content = requireFile(options);
  checked(content, null);
  const current = await getEditableLorebook(gateway, id);
  checked(content, current.limits);
  // The cover is set in the app; an edit without one keeps it.
  if (!content.cover && current.content.cover) content.cover = current.content.cover;
  const dropped = current.content.stats.filter(
    (stat) => stat.statKey && !content.stats.some((item) => item.statKey === stat.statKey),
  );
  if (dropped.length)
    warn(
      io,
      tr(
        `这次会删掉数值：${dropped.map((s) => s.name).join('、')}（聊天里它们的当前值也会不见）`,
        `This removes the stats ${dropped.map((s) => s.name).join(', ')} (and their current values in chats)`,
        `Esto elimina las estadísticas ${dropped.map((s) => s.name).join(', ')} (y sus valores actuales en los chats)`,
        `Isto remove os atributos ${dropped.map((s) => s.name).join(', ')} (e seus valores atuais nos chats)`,
      ),
    );
  if (options.dryRun) {
    say(
      io,
      paint(
        io,
        'green',
        tr(
          `✓ ${content.name}：检查通过（--dry-run，未提交）`,
          `✓ ${content.name}: checks passed (--dry-run; nothing submitted)`,
          `✓ ${content.name}: comprobaciones superadas (--dry-run; no se envió nada)`,
          `✓ ${content.name}: verificações aprovadas (--dry-run; nada enviado)`,
        ),
      ),
    );
    return;
  }
  if (
    !(await confirmProduction(
      context,
      tr('修改一个世界观', 'change a World', 'cambiar un mundo', 'alterar um mundo'),
      options.confirmProd,
    ))
  ) {
    process.exitCode = 1;
    return;
  }
  await resolveCover(context, content);
  const requestId = requestIdFor(`update:${id}:${current.version}`, content);
  let confirmed = false;
  for (;;) {
    try {
      const saved = await updateLorebook(
        gateway,
        id,
        current.version,
        content,
        confirmed,
        requestId,
      );
      const version = saved.lorebook;
      say(
        io,
        paint(
          io,
          'green',
          tr(
            `✓ 已更新世界观 ${id}`,
            `✓ Updated World ${id}`,
            `✓ Mundo actualizado: ${id}`,
            `✓ Mundo atualizado: ${id}`,
          ),
        ),
      );
      if (version)
        say(
          io,
          tr(
            `版本 ${version.version}，状态：${reviewLabel(version.reviewState) || '—'}`,
            `Version ${version.version}, status: ${reviewLabel(version.reviewState) || '—'}`,
            `Versión ${version.version}, estado: ${reviewLabel(version.reviewState) || '—'}`,
            `Versão ${version.version}, status: ${reviewLabel(version.reviewState) || '—'}`,
          ),
        );
      return;
    } catch (error) {
      if (!(error instanceof UgcFailure)) throw error;
      const affected = refusalDetail(error).affectedCount;
      if (error.code === '409' && affected > 0 && !confirmed) {
        if (!(await confirmPrivate(context, affected, options.confirmPrivate))) {
          process.exitCode = 1;
          return;
        }
        confirmed = true;
        continue;
      }
      if (explainWorldFailure(io, error)) return;
      throw error;
    }
  }
}

async function visibility(context: Context, id: string, value: string, options: WorldOptions) {
  const { io, gateway } = context;
  const wanted = value === 'private' ? 2 : value === 'public' ? 1 : 0;
  if (!wanted)
    throw new UsageError(
      tr(
        '可见性只能是 public 或 private',
        'Visibility must be public or private',
        'La visibilidad debe ser public o private',
        'A visibilidade deve ser public ou private',
      ),
    );
  const current = await getEditableLorebook(gateway, id);
  if (current.content.visibility === wanted)
    return say(
      io,
      tr(
        `已经是${visibilityLabel(wanted)}的了。`,
        `It is already ${visibilityLabel(wanted)}.`,
        `Ya es ${visibilityLabel(wanted)}.`,
        `Já é ${visibilityLabel(wanted)}.`,
      ),
    );
  if (
    !(await confirmProduction(
      context,
      tr(
        '修改世界观的可见性',
        "change a World's visibility",
        'cambiar la visibilidad de un mundo',
        'alterar a visibilidade de um mundo',
      ),
      options.confirmProd,
    ))
  ) {
    process.exitCode = 1;
    return;
  }
  const requestId = requestIdFor(`visibility:${id}:${current.version}:${wanted}`, current.content);
  let confirmed = false;
  for (;;) {
    try {
      await setLorebookVisibility(gateway, id, current.version, wanted, confirmed, requestId);
      say(
        io,
        paint(
          io,
          'green',
          tr(
            `✓ 世界观 ${id} 现在是${visibilityLabel(wanted)}的`,
            `✓ World ${id} is now ${visibilityLabel(wanted)}`,
            `✓ El mundo ${id} ahora es ${visibilityLabel(wanted)}`,
            `✓ O mundo ${id} agora é ${visibilityLabel(wanted)}`,
          ),
        ),
      );
      return;
    } catch (error) {
      if (!(error instanceof UgcFailure)) throw error;
      const affected = refusalDetail(error).affectedCount;
      if (error.code === '409' && affected > 0 && !confirmed) {
        if (!(await confirmPrivate(context, affected, options.confirmPrivate))) {
          process.exitCode = 1;
          return;
        }
        confirmed = true;
        continue;
      }
      if (explainWorldFailure(io, error)) return;
      throw error;
    }
  }
}

async function limits(context: Context, options: WorldOptions) {
  const value = await getLimits(context.gateway);
  if (options.json) return say(context.io, JSON.stringify(value, null, 2));
  say(
    context.io,
    value
      ? limitsLine(value)
      : tr(
          '服务端没有返回额度',
          'The server sent no limits',
          'El servidor no envió límites',
          'O servidor não enviou limites',
        ),
  );
}

const TEMPLATE = `# A World: yomi world check -f world.yaml, then yomi world create -f world.yaml
# Characters bind it with  world: <ID>  in their file. Field rules are the app's World editor.
name: Starbrine Harbour                 # required, ≤ 50
cover: ./world-cover.png                # required at create: a 2:3 image (720×1080 in the app)
description: |                          # required, ≤ 500
  A salt-wind port city where the tide decides who rules.
visibility: public                      # public | private (a public character binds public Worlds only)
core_setting: |                         # required, ≤ 6000 (CJK counts 4): what is always true
  The city floats on brine. Guilds bid for the tide tables every dawn.
entries:                                # ≤ 100 (your plan may allow fewer: yomi world limits)
  - title: The Tide Guild               # required, ≤ 80
    content: |                          # required, ≤ 1000
      Keepers of the tide tables. Their word is law at the docks.
    keywords: [tide guild, tide tables] # recalled when a chat mentions one; ≤ 10
    # scope: character                  # world (default) | character, with role_name
    # role_name: Nova
    # pinned: true                      # always in the prompt (pinned total ≤ 4000)
    # hidden: true                      # the model knows it; players don't see it
stats:                                  # ≤ 8 (your plan may allow fewer)
  - name: Trust                         # required, ≤ 12
    owner: per_character                # player | per_character | world
    min: 0
    max: 100
    initial: 20
    change_rule: Rises when the player keeps promises; falls on lies.   # required, ≤ 200
    thresholds:                         # ≤ 4
      - op: '>='
        value: 80
        consequence: She shares the guild's secret routes.
`;

function initWorld(context: Context, path: string, force: boolean) {
  if (existsSync(path) && !force)
    throw new UsageError(
      tr(
        `${path} 已存在；加 --force 覆盖`,
        `${path} already exists; add --force to overwrite it`,
        `${path} ya existe; agrega --force para sobrescribirlo`,
        `${path} já existe; adicione --force para sobrescrevê-lo`,
      ),
    );
  writeFileSync(path, TEMPLATE);
  say(
    context.io,
    tr(
      `已写入 ${path}。填好后运行 yomi world check -f ${path}`,
      `Wrote ${path}. Once it's filled in, run yomi world check -f ${path}`,
      `Se escribió ${path}. Cuando lo completes, ejecuta yomi world check -f ${path}`,
      `${path} foi gravado. Depois de preenchê-lo, execute yomi world check -f ${path}`,
    ),
  );
}

function check(context: Context, options: WorldOptions) {
  const content = requireFile(options);
  checked(content, null);
  say(
    context.io,
    paint(
      context.io,
      'green',
      tr(
        `✓ ${content.name}：本地检查通过（数量上限在 create 时向服务端确认）`,
        `✓ ${content.name}: local checks passed (your plan's limits are confirmed with the server at create)`,
        `✓ ${content.name}: comprobaciones locales superadas (los límites de tu plan se confirman con el servidor en create)`,
        `✓ ${content.name}: verificações locais aprovadas (os limites do seu plano são confirmados com o servidor em create)`,
      ),
    ),
  );
}

export async function world(
  context: Context,
  action: string,
  args: string[],
  options: WorldOptions,
) {
  switch (action) {
    case 'init':
      return initWorld(context, args[0] ?? 'world.yaml', options.force);
    case 'check':
      return check(context, options);
    case 'create':
      return create(context, options);
  }
  requireSignIn(context);
  switch (action) {
    case 'list':
    case '':
      return list(context, options);
    case 'limits':
      return limits(context, options);
    case 'show':
      return show(context, requireId(args[0] ?? ''), options);
    case 'export':
      return exportWorld(context, requireId(args[0] ?? ''), options);
    case 'edit':
      return edit(context, requireId(args[0] ?? ''), options);
    case 'visibility':
      return visibility(context, requireId(args[0] ?? ''), args[1] ?? '', options);
    default:
      throw new UsageError(
        tr(
          `不认识的 world 子命令：${action}（yomi world --help）`,
          `Unknown world subcommand: ${action} (yomi world --help)`,
          `Subcomando de world desconocido: ${action} (yomi world --help)`,
          `Subcomando de world desconhecido: ${action} (yomi world --help)`,
        ),
      );
  }
}
