import type { Gateway } from '../core/api.js';
import { tr } from '../core/i18n.js';
import { UgcFailure } from '../ugc/api.js';
import { SpecError, type WorldBinding } from '../ugc/spec.js';
import {
  getLorebookForReference,
  LOREBOOK_UNAVAILABLE,
  type LorebookReference,
  StatOwner,
} from './api.js';

/**
 * A character file's World, checked against the published World before anything is sent, as the
 * app's picker and stat editor do: the World must be readable for a work
 * (`lorebook/get_for_reference`), and each starting value must name one of its per-character
 * stats and lie in its range.
 */
export async function checkBinding(
  gateway: Gateway,
  world: WorldBinding,
): Promise<LorebookReference> {
  let reference: LorebookReference;
  try {
    reference = await getLorebookForReference(gateway, world.lorebookId);
  } catch (error) {
    if (error instanceof UgcFailure && error.code !== 'NETWORK')
      throw new SpecError([unavailableMessage(world.lorebookId)]);
    throw error;
  }
  const problems: string[] = [];
  for (const item of world.statOverrides) {
    const stat = reference.stats.find((entry) => entry.statKey === item.statKey);
    if (!stat)
      problems.push(
        tr(
          `world.stat_overrides.${item.statKey}：世界观里没有这个数值（yomi world show ${world.lorebookId} 查看 key）`,
          `world.stat_overrides.${item.statKey}: the World has no such stat (see the keys with yomi world show ${world.lorebookId})`,
          `world.stat_overrides.${item.statKey}: el mundo no tiene esa estadística (consulta las claves con yomi world show ${world.lorebookId})`,
          `world.stat_overrides.${item.statKey}: o mundo não tem esse atributo (veja as chaves com yomi world show ${world.lorebookId})`,
        ),
      );
    else if (stat.owner !== StatOwner.perCharacter)
      problems.push(
        tr(
          `world.stat_overrides.${item.statKey}：只有「每个角色各一份」的数值能改初始值`,
          `world.stat_overrides.${item.statKey}: only per-character stats take a starting value`,
          `world.stat_overrides.${item.statKey}: solo las estadísticas por personaje aceptan un valor inicial`,
          `world.stat_overrides.${item.statKey}: só atributos por personagem aceitam valor inicial`,
        ),
      );
    else if (item.initial < stat.min || item.initial > stat.max)
      problems.push(
        tr(
          `world.stat_overrides.${item.statKey} 要在 ${stat.min}–${stat.max} 之间`,
          `world.stat_overrides.${item.statKey} must be from ${stat.min} to ${stat.max}`,
          `world.stat_overrides.${item.statKey} debe estar entre ${stat.min} y ${stat.max}`,
          `world.stat_overrides.${item.statKey} deve estar entre ${stat.min} e ${stat.max}`,
        ),
      );
  }
  if (problems.length) throw new SpecError(problems);
  return reference;
}

export function unavailableMessage(lorebookId: string) {
  return tr(
    `世界观 ${lorebookId} 现在不能绑定：它可能还没发布、是私密的（公开角色只能绑定公开世界观）、已删除或已下架`,
    `World ${lorebookId} can't be bound now: it may be unpublished, private (a public character can only bind a public World), deleted or taken down`,
    `No se puede vincular el mundo ${lorebookId} ahora: puede no estar publicado, ser privado (un personaje público solo puede vincular un mundo público), estar eliminado o retirado`,
    `Não é possível vincular o mundo ${lorebookId} agora: ele pode não estar publicado, ser privado (um personagem público só pode vincular um mundo público), ter sido excluído ou removido`,
  );
}

/** One line for the summary: the World, its size and the character's own values. */
export function describeBinding(world: WorldBinding, reference: LorebookReference): string[] {
  const lines = [
    tr(
      `世界观：${world.lorebookId}（${reference.entryCount} 条设定、${reference.statCount} 个数值）`,
      `World: ${world.lorebookId} (${reference.entryCount} entries, ${reference.statCount} stats)`,
      `Mundo: ${world.lorebookId} (${reference.entryCount} entradas, ${reference.statCount} estadísticas)`,
      `Mundo: ${world.lorebookId} (${reference.entryCount} entradas, ${reference.statCount} atributos)`,
    ),
  ];
  if (world.personas.length)
    lines.push(
      tr(
        `玩家可扮演：${world.personas.map((p) => p.identity + (p.isDefault ? '（默认）' : '')).join('、')}${world.allowOwnPersona ? '，或自己的人设' : ''}`,
        `The player can play: ${world.personas.map((p) => p.identity + (p.isDefault ? ' (default)' : '')).join(', ')}${world.allowOwnPersona ? ', or their own persona' : ''}`,
        `El jugador puede interpretar: ${world.personas.map((p) => p.identity + (p.isDefault ? ' (predeterminado)' : '')).join(', ')}${world.allowOwnPersona ? ', o su propia persona' : ''}`,
        `O jogador pode interpretar: ${world.personas.map((p) => p.identity + (p.isDefault ? ' (padrão)' : '')).join(', ')}${world.allowOwnPersona ? ', ou a própria persona' : ''}`,
      ),
    );
  for (const item of world.statOverrides) {
    const stat = reference.stats.find((entry) => entry.statKey === item.statKey);
    lines.push(
      tr(
        `  ${stat?.name ?? item.statKey} 初始值：${item.initial}`,
        `  ${stat?.name ?? item.statKey} starts at ${item.initial}`,
        `  ${stat?.name ?? item.statKey} empieza en ${item.initial}`,
        `  ${stat?.name ?? item.statKey} começa em ${item.initial}`,
      ),
    );
  }
  return lines;
}

export { LOREBOOK_UNAVAILABLE };
